import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { matchesHost, parseEgress, tunnel } from "../src/server/egress.mjs";

test("egress host matching covers subdomains only", () => {
  const hosts = ["roblox.com", "px-cloud.net"];
  assert.ok(matchesHost("www.roblox.com", hosts));
  assert.ok(matchesHost("roblox.com", hosts));
  assert.ok(matchesHost("collector-PXbf8PROpW.px-cloud.net", hosts));
  assert.ok(!matchesHost("notroblox.com", hosts));
  assert.ok(!matchesHost("roblox.com.evil.net", hosts));
});

test("parseEgress reads the proxy URL and default hosts", () => {
  assert.equal(parseEgress({ SHADOW_EGRESS_PROXY: "off" }), null);
  assert.equal(parseEgress({}), null);
  const c = parseEgress({ SHADOW_EGRESS_PROXY: "socks5://u%40x:p@1.2.3.4:9050" });
  assert.equal(c.kind, "socks5");
  assert.equal(c.user, "u@x");
  assert.equal(c.port, 9050);
  assert.ok(c.hosts.includes("roblox.com"));
  assert.deepEqual(parseEgress({ SHADOW_EGRESS_PROXY: "http://h:3128", SHADOW_EGRESS_HOSTS: "*.a.com, b.com" }).hosts, ["a.com", "b.com"]);
});

// A target that echoes, and minimal SOCKS5 / HTTP CONNECT proxies in front of it.
function echoServer() {
  const s = net.createServer((c) => c.pipe(c));
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}
function socksServer(expectUser) {
  const s = net.createServer((c) => {
    let stage = 0, buf = Buffer.alloc(0);
    c.on("data", function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 3) {
        buf = buf.subarray(2 + buf[1]);
        c.write(Buffer.from([5, expectUser ? 2 : 0]));
        stage = expectUser ? 1 : 2;
      }
      if (stage === 1 && buf.length >= 2) {
        const ul = buf[1], user = buf.subarray(2, 2 + ul).toString(), pl = buf[2 + ul], pass = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        c.write(Buffer.from([1, user === "u" && pass === "p" ? 0 : 1]));
        stage = 2;
      }
      if (stage === 2 && buf.length >= 7) {
        const len = buf[4], host = buf.subarray(5, 5 + len).toString(), port = buf.readUInt16BE(5 + len);
        buf = buf.subarray(7 + len);
        stage = 3;
        c.removeListener("data", onData);
        assert.equal(host, "localhost");
        const up = net.connect(port, "127.0.0.1", () => {
          c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (buf.length) up.write(buf);
          c.pipe(up).pipe(c);
        });
      }
    });
  });
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}
function connectServer() {
  const s = net.createServer((c) => {
    c.once("data", (d) => {
      const m = /^CONNECT localhost:(\d+)/.exec(d.toString());
      const up = net.connect(Number(m[1]), "127.0.0.1", () => {
        c.write("HTTP/1.1 200 Connection established\r\n\r\n");
        c.pipe(up).pipe(c);
      });
    });
  });
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}
async function roundTrip(cfg, port) {
  const sock = await tunnel(cfg, "localhost", port);
  const reply = new Promise((r) => sock.once("data", (d) => r(d.toString())));
  sock.write("hello");
  const text = await reply;
  sock.destroy();
  return text;
}

test("tunnels through SOCKS5 (with and without auth) and HTTP CONNECT", async () => {
  const echo = await echoServer();
  const port = echo.address().port;
  const socks = await socksServer(false);
  const socksAuth = await socksServer(true);
  const http = await connectServer();
  try {
    assert.equal(await roundTrip({ kind: "socks5", host: "127.0.0.1", port: socks.address().port, user: "", pass: "" }, port), "hello");
    assert.equal(await roundTrip({ kind: "socks5", host: "127.0.0.1", port: socksAuth.address().port, user: "u", pass: "p" }, port), "hello");
    assert.equal(await roundTrip({ kind: "http", host: "127.0.0.1", port: http.address().port, user: "", pass: "" }, port), "hello");
    await assert.rejects(roundTrip({ kind: "socks5", host: "127.0.0.1", port: socksAuth.address().port, user: "u", pass: "bad" }, port), /credentials/);
  } finally {
    for (const s of [echo, socks, socksAuth, http]) s.close();
  }
});

test("installEgress patches the NodeTCPSocket wisp-js's server uses", async () => {
  const { server } = await import("@mercuryworkshop/wisp-js/server");
  assert.ok(server.routeRequest);
  const { installEgress } = await import("../src/server/egress.mjs");
  const echo = await echoServer();
  const socks = await socksServer(false);
  try {
    await installEgress({ SHADOW_EGRESS_PROXY: `socks5://127.0.0.1:${socks.address().port}`, SHADOW_EGRESS_HOSTS: "localhost" }, {});
    const { NodeTCPSocket } = await import(new URL("../server/net.mjs", import.meta.resolve("@mercuryworkshop/wisp-js/server")).href);
    const s = new NodeTCPSocket("localhost", echo.address().port);
    await s.connect("127.0.0.1");
    await s.send(Buffer.from("via-socks"));
    assert.equal(Buffer.from(await s.recv()).toString(), "via-socks");
    await s.close();
  } finally {
    echo.close();
    socks.close();
  }
});

test("falls back to a direct connection while the proxy is unreachable", async () => {
  const echo = await echoServer();
  const { installEgress } = await import("../src/server/egress.mjs");
  try {
    // Port 1 on loopback: nothing listens there.
    await installEgress({ SHADOW_EGRESS_PROXY: "socks5://127.0.0.1:1", SHADOW_EGRESS_HOSTS: "localhost" }, {});
    const { NodeTCPSocket } = await import(new URL("../server/net.mjs", import.meta.resolve("@mercuryworkshop/wisp-js/server")).href);
    const s = new NodeTCPSocket("localhost", echo.address().port);
    await s.connect("127.0.0.1");
    await s.send(Buffer.from("direct"));
    assert.equal(Buffer.from(await s.recv()).toString(), "direct");
    await s.close();
  } finally {
    echo.close();
  }
});

test("chains through a first-hop proxy (SHADOW_EGRESS_VIA)", async () => {
  const echo = await echoServer();
  const home = await socksServer(true); // the home box's SOCKS server
  const ts = await forwardingSocks(); // stands in for tailscaled's SOCKS5: connects anywhere
  try {
    const cfg = parseEgress({
      SHADOW_EGRESS_PROXY: `socks5://u:p@127.0.0.1:${home.address().port}`,
      SHADOW_EGRESS_VIA: `socks5://127.0.0.1:${ts.address().port}`,
    });
    assert.equal(await roundTrip(cfg, echo.address().port), "hello");
    // Home box down: unreachable (so Shadow goes direct), not a hard failure.
    home.close();
    await assert.rejects(tunnel(cfg, "localhost", echo.address().port), (e) => e.unreachable === true);
  } finally {
    echo.close();
    ts.close();
  }
});

// SOCKS5 without auth that connects to whatever IPv4/host:port it's asked (like tailscaled's).
function forwardingSocks() {
  const s = net.createServer((c) => {
    let stage = 0, buf = Buffer.alloc(0);
    c.on("data", function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 3) {
        buf = buf.subarray(2 + buf[1]);
        c.write(Buffer.from([5, 0]));
        stage = 1;
      }
      if (stage === 1 && buf.length >= 10) {
        let host, port, len;
        if (buf[3] === 1) { host = [...buf.subarray(4, 8)].join("."); port = buf.readUInt16BE(8); len = 10; }
        else { const l = buf[4]; host = buf.subarray(5, 5 + l).toString(); port = buf.readUInt16BE(5 + l); len = 7 + l; }
        buf = buf.subarray(len);
        stage = 2;
        c.removeListener("data", onData);
        const up = net.connect(port, host === "localhost" ? "127.0.0.1" : host);
        up.on("connect", () => {
          c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          c.pipe(up).pipe(c);
        });
        up.on("error", () => c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])));
      }
    });
  });
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}

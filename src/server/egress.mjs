// Egress routing: send the proxied traffic for some hosts out through an upstream proxy (e.g. a
// residential or mobile exit) instead of this server's own IP. Bot checks such as HUMAN's on
// Roblox's sign-in score the IP a request comes from, and a datacenter IP fails them.
//
//   SHADOW_EGRESS_PROXY  socks5://user:pass@host:port  or  http://user:pass@host:port (CONNECT).
//                        scripts/egress/shadow-egress.sh writes it (and _VIA) to .env. Unset or
//                        "off": no egress routing. While the proxy isn't reachable at all,
//                        connections go out directly (logged), so a missing exit isn't an outage.
//   SHADOW_EGRESS_VIA    optional first hop to reach that proxy, e.g. socks5://127.0.0.1:1055
//                        (userspace tailscaled) when the proxy is on a Tailscale IP.
//   SHADOW_EGRESS_HOSTS  comma-separated domains (subdomains included). Default: Roblox and HUMAN.
//
// Only wisp TCP streams are routed (that's every page request through Epoxy/libcurl). The upstream
// proxy resolves the hostname itself, so DNS comes from the same network as the connection.
import net from "node:net";
import tls from "node:tls";

// Roblox's sites and APIs plus HUMAN's hosts. Not the rbxcdn.com image/JS CDNs: they aren't scored,
// and they're most of the bytes (residential exits bill by the GB). apis.rbxcdn.com serves captcha config.
export const DEFAULT_EGRESS_HOSTS = [
  "roblox.com", "apis.rbxcdn.com",
  "px-cloud.net", "px-cdn.net", "perimeterx.net", "pxchk.net", "px-client.net", "humansecurity.com",
];

export const DEFAULT_EGRESS_PROXY = "";

export function parseEgress(env = process.env) {
  const raw = (env.SHADOW_EGRESS_PROXY ?? DEFAULT_EGRESS_PROXY).trim();
  if (!raw || raw === "off") return null;
  const url = new URL(raw);
  const kind = url.protocol.replace(/:$/, "");
  if (!["socks5", "socks5h", "http", "https"].includes(kind)) throw new Error(`SHADOW_EGRESS_PROXY: unsupported scheme ${kind}`);
  const via = (env.SHADOW_EGRESS_VIA || "").trim();
  const hosts = (env.SHADOW_EGRESS_HOSTS || DEFAULT_EGRESS_HOSTS.join(","))
    .split(",").map((h) => h.trim().toLowerCase().replace(/^\*?\./, "")).filter(Boolean);
  return {
    kind: kind.startsWith("socks") ? "socks5" : kind,
    host: url.hostname,
    port: Number(url.port) || (kind.startsWith("socks") ? 1080 : kind === "https" ? 443 : 8080),
    user: decodeURIComponent(url.username),
    pass: decodeURIComponent(url.password),
    hosts,
    via: via && via !== "off" ? parseEgress({ SHADOW_EGRESS_PROXY: via, SHADOW_EGRESS_HOSTS: "x" }) : null,
  };
}

export const matchesHost = (hostname, hosts) => {
  const h = String(hostname).toLowerCase().replace(/\.$/, "");
  return hosts.some((d) => h === d || h.endsWith("." + d));
};

/**
 * Opens a TCP tunnel to host:port through the upstream proxy. Resolves with the connected socket.
 * With cfg.via, the proxy itself is reached through another proxy first (e.g. a SOCKS server on a
 * home machine's Tailscale IP, reached through userspace tailscaled's SOCKS5 server).
 */
export async function tunnel(cfg, host, port, { timeout = 15000 } = {}) {
  if (!cfg.via) return handshake(cfg, host, port, { timeout });
  let first;
  try {
    first = await handshake(cfg.via, cfg.host, cfg.port, { timeout });
  } catch (error) {
    // Either hop missing (tailscaled down, home box offline): the exit is unreachable.
    error.unreachable = true;
    throw error;
  }
  return handshake(cfg, host, port, { timeout, socket: first });
}

function handshake(cfg, host, port, { timeout, socket: existing }) {
  return new Promise((resolve, reject) => {
    const socket = existing ?? (cfg.kind === "https" ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : net.connect({ host: cfg.host, port: cfg.port }));
    socket.setNoDelay?.(true);
    let buf = Buffer.alloc(0);
    let stage = 0;
    let reached = false;
    const fail = (err) => {
      clearTimeout(timer);
      socket.destroy();
      const error = err instanceof Error ? err : new Error(err);
      // Couldn't reach the proxy itself (vs. the proxy refusing or failing the target).
      error.unreachable = !reached;
      reject(error);
    };
    const timer = setTimeout(() => fail("egress proxy timed out"), timeout);
    const done = (rest) => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", fail);
      if (rest.length) socket.unshift(rest);
      resolve(socket);
    };
    socket.on("error", fail);
    socket.once("close", () => stage >= 0 && fail("egress proxy closed the connection"));

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (cfg.kind === "socks5") return socksStep();
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1) return buf.length > 16384 && fail("egress proxy sent an oversized reply");
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(buf.subarray(0, end).toString("latin1"))?.[1];
      if (status !== "200") return fail(`egress proxy CONNECT failed (${status ?? "bad reply"})`);
      stage = -1;
      done(buf.subarray(end + 4));
    };
    const socksStep = () => {
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5) return fail("egress proxy is not SOCKS5");
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 2) {
          const u = Buffer.from(cfg.user), p = Buffer.from(cfg.pass);
          socket.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          stage = 1;
        } else if (method === 0) {
          sendConnect();
          stage = 2;
        } else return fail("egress proxy refused every auth method");
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return fail("egress proxy rejected the credentials");
        buf = buf.subarray(2);
        sendConnect();
        stage = 2;
      }
      if (stage === 2) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return fail(`egress proxy CONNECT failed (SOCKS reply ${buf[1]})`);
        const atyp = buf[3];
        const len = atyp === 1 ? 10 : atyp === 4 ? 22 : atyp === 3 ? 7 + buf[4] : -1;
        if (len < 0) return fail("egress proxy sent a bad SOCKS reply");
        if (buf.length < len) return;
        stage = -1;
        done(buf.subarray(len));
      }
    };
    const sendConnect = () => {
      const name = Buffer.from(host);
      const portBuf = Buffer.from([port >> 8, port & 255]);
      socket.write(net.isIPv4(host)
        ? Buffer.concat([Buffer.from([5, 1, 0, 1]), Buffer.from(host.split(".").map(Number)), portBuf])
        : Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, portBuf]));
    };
    socket.on("data", onData);
    const start = () => {
      if (cfg.kind === "socks5") socket.write(cfg.user ? Buffer.from([5, 2, 0, 2]) : Buffer.from([5, 1, 0]));
      else {
        const auth = cfg.user ? `Proxy-Authorization: Basic ${Buffer.from(`${cfg.user}:${cfg.pass}`).toString("base64")}\r\n` : "";
        socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`);
      }
    };
    if (existing) {
      reached = true;
      start();
    } else
      socket.once(cfg.kind === "https" ? "secureConnect" : "connect", () => {
        reached = true;
        start();
      });
  });
}

/**
 * Routes wisp's TCP streams for the configured hosts through the upstream proxy, by wrapping
 * wisp-js's NodeTCPSocket.connect (the same module instance the server uses).
 */
export async function installEgress(env = process.env, log = console) {
  const cfg = parseEgress(env);
  if (!cfg) return null;
  // The server entry is src/entrypoints/server.mjs; its sockets live in src/server/net.mjs.
  const { NodeTCPSocket } = await import(new URL("../server/net.mjs", import.meta.resolve("@mercuryworkshop/wisp-js/server")).href);
  const original = NodeTCPSocket.prototype.connect;
  let lastDirect = 0;
  NodeTCPSocket.prototype.connect = async function (ipOverride = null) {
    if (!matchesHost(this.hostname, cfg.hosts)) return original.call(this, ipOverride);
    let socket;
    try {
      socket = await tunnel(cfg, this.hostname, this.port, { timeout: 8000 });
    } catch (error) {
      if (!error.unreachable) throw error;
      if (Date.now() - lastDirect > 60_000) {
        lastDirect = Date.now();
        log.warn?.(`[egress] ${cfg.host}:${cfg.port} unreachable (${error.message}); ${this.hostname} goes out directly`);
      }
      return original.call(this, ipOverride);
    }
    this.socket = socket;
    this.connected = true;
    socket.on("data", (data) => this.data_queue.put(data));
    socket.on("close", () => {
      this.data_queue.close();
      this.socket = null;
    });
    socket.on("error", (error) => log.warn?.(`[egress] stream to ${this.hostname} ended with error - ${error}`));
    socket.on("end", () => {
      if (!this.socket) return;
      this.socket.destroy();
      this.socket = null;
    });
  };
  log.log?.(`[egress] ${cfg.hosts.length} domains go out through ${cfg.kind}://${cfg.host}:${cfg.port}${cfg.via ? ` (via ${cfg.via.host}:${cfg.via.port})` : ""}`);
  return cfg;
}


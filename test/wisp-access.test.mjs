import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { wispAccess } from "../src/server/wisp-access.mjs";

const secret = "s".repeat(32);
const pass = { cookieName: "page", check: req =>
  req.get("User-Agent") === "test" && req.ip === "192.0.2.1" && req.hostname === "test.example" &&
  req.headers.cookie.split("; ").includes("page=verified") };

test("requires shared signing key and active page verification", async () => {
  await assert.rejects(wispAccess({ file: ":memory:", secret }), /verification/);
  await assert.rejects(wispAccess({ file: ":memory:", pass, secret: "short" }), /verification/);
});

test("admission requires a current grant, live host, same origin and valid page cookie", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "wisp-access-"));
  const file = join(dir, "hosts.sqlite");
  let time = Date.now();
  const guard = await wispAccess({ file, secret, pass, now: () => time });
  const db = new DatabaseSync(file);
  t.after(() => { guard.close(); db.close(); rmSync(dir, { recursive: true }); });
  const req = { ip: "192.0.2.1", headers: { host: "test.example", origin: "https://test.example",
    "user-agent": "test", cookie: "page=verified" } };
  let grant;
  const res = {
    set() {}, sendStatus(code) { return code; }, json(body) { return body.csrfToken; },
    cookie(name, value, opts) {
      assert.ok(opts.httpOnly && opts.secure && opts.sameSite === "strict");
      grant = name + "=" + value;
    },
  };
  assert.equal(guard.csrf(req, res), 403);
  db.exec("INSERT INTO wisp_hosts(hostname) VALUES('test.example')");
  assert.equal(guard.allows(req, req.ip), false);
  assert.equal(guard.grant(req, res), 403);
  req.headers["x-csrf-token"] = guard.csrf(req, res);
  time += 61000;
  assert.equal(guard.grant(req, res), 403);
  req.headers["x-csrf-token"] = guard.csrf(req, res);
  assert.equal(guard.grant(req, res), 204);
  delete req.headers["x-csrf-token"];
  req.headers.cookie += "; " + grant;
  assert.equal(guard.allows(req, req.ip), true);
  assert.equal(guard.allows(req, "192.0.2.2"), false);
  for (const changed of [{ origin: "https://unrelated.example" }, { origin: undefined },
    { "sec-fetch-site": "cross-site" }, { host: "another.example" }, { cookie: grant },
    { cookie: req.headers.cookie + "x" }, { "user-agent": "other" }, { cookie: req.headers.cookie + "; " + grant }]) {
    assert.equal(guard.allows({ headers: { ...req.headers, ...changed } }, req.ip), false);
  }
  db.exec("UPDATE wisp_hosts SET enabled = 0");
  assert.equal(guard.allows(req, req.ip), false);
  db.exec("UPDATE wisp_hosts SET enabled = 1");
  time += 600000;
  assert.equal(guard.allows(req, req.ip), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import express from "express";
import { request } from "node:http";
import { appleDeveloperToken, cleanOrigin, musicRouter, readState, signState } from "../src/server/music.mjs";

test("cleanOrigin keeps https origins and local http only", () => {
  assert.equal(cleanOrigin("https://phantom.lol/some/path?x=1"), "https://phantom.lol");
  assert.equal(cleanOrigin("https://a.example:8443"), "https://a.example:8443");
  assert.equal(cleanOrigin("http://localhost:9090"), "http://localhost:9090");
  assert.equal(cleanOrigin("http://evil.example"), null);
  assert.equal(cleanOrigin("javascript:alert(1)"), null);
  assert.equal(cleanOrigin(""), null);
});

test("state is signed, tamper-proof and expires", () => {
  const secret = "s3cret";
  const now = 1_000_000;
  const state = signState(secret, { r: "https://mirror.example" }, now);
  assert.equal(readState(secret, state, now + 1000).r, "https://mirror.example");
  assert.equal(readState("other", state, now + 1000), null);
  const [body, mac] = state.split(".");
  const forged = Buffer.from(JSON.stringify({ r: "https://evil.example", e: now + 99999 })).toString("base64url");
  assert.equal(readState(secret, `${forged}.${mac}`, now), null);
  assert.equal(readState(secret, `${body}.${mac}`, now + 11 * 60_000), null);
  assert.equal(readState(secret, "garbage", now), null);
});

test("Apple developer token is a valid ES256 JWT", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const token = appleDeveloperToken({ teamId: "TEAM123", keyId: "KEY456", privateKey, now: 1_700_000_000_000 });
  const [h, p, sig] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "ES256", kid: "KEY456" });
  const payload = JSON.parse(Buffer.from(p, "base64url"));
  assert.equal(payload.iss, "TEAM123");
  assert.equal(payload.exp - payload.iat, 7 * 86400);
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
});

/** GET with a chosen Host header (fetch won't send one). Resolves { status, location }. */
const getAs = (url, host) =>
  new Promise((resolve, reject) => {
    request(url, { headers: { Host: host } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, location: res.headers.location });
    })
      .on("error", reject)
      .end();
  });

async function serve(router) {
  const app = express().use("/v1/api/music", router);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}/v1/api/music`, close: () => server.close() };
}

test("config reports what's set up", async () => {
  const { base, close } = await serve(musicRouter({ env: { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec" }, invidious: true }));
  try {
    const c = await (await fetch(base + "/config")).json();
    assert.equal(c.spotify.clientId, "cid");
    assert.equal(c.apple, false);
    assert.equal(c.youtube, true);
    assert.equal(c.audius, true);
  } finally {
    close();
  }
});

test("Spotify sign-in: mirrors bounce to the auth origin, only Shadow mirrors may receive tokens", async () => {
  const env = { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec", SHADOW_MUSIC_AUTH_ORIGIN: "https://auth.example" };
  let exchanged = null;
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://accounts.spotify.com/api/token");
    exchanged = Object.fromEntries(new URLSearchParams(init.body.toString()));
    return Response.json({ access_token: "AT", refresh_token: "RT", expires_in: 3600 });
  };
  const allowReturn = (o) => o === "https://mirror.example";
  const { base, close } = await serve(musicRouter({ env, allowReturn, fetchImpl }));
  try {
    // From a mirror host: redirected to the auth origin's own login route.
    let r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://mirror.example")}`, "mirror.example");
    assert.equal(r.status, 302);
    assert.equal(r.location, "https://auth.example/v1/api/music/spotify/login?return=https%3A%2F%2Fmirror.example");

    // On the auth origin: off to Spotify with the registered redirect URI.
    r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://mirror.example")}`, "auth.example");
    assert.equal(r.status, 302);
    const auth = new URL(r.location);
    assert.equal(auth.origin, "https://accounts.spotify.com");
    assert.equal(auth.searchParams.get("redirect_uri"), "https://auth.example/v1/api/music/spotify/callback");
    const state = auth.searchParams.get("state");

    // A site that isn't Shadow's is refused.
    r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://evil.example")}`, "auth.example");
    assert.equal(r.status, 400);

    // Callback: tokens go to the mirror's done page, in the fragment.
    r = await getAs(`${base}/spotify/callback?code=C0DE&state=${encodeURIComponent(state)}`, "auth.example");
    assert.equal(r.status, 302);
    const done = new URL(r.location);
    assert.equal(done.origin + done.pathname, "https://mirror.example/v1/api/music/done");
    const frag = new URLSearchParams(done.hash.slice(1));
    const tokens = JSON.parse(Buffer.from(frag.get("t"), "base64url"));
    assert.equal(tokens.access_token, "AT");
    assert.equal(tokens.refresh_token, "RT");
    assert.equal(exchanged.code, "C0DE");
    assert.equal(exchanged.redirect_uri, "https://auth.example/v1/api/music/spotify/callback");

    // A forged state is rejected.
    r = await getAs(`${base}/spotify/callback?code=x&state=abc.def`, "auth.example");
    assert.equal(r.status, 400);
  } finally {
    close();
  }
});

test("Spotify refresh keeps the old refresh token when Spotify doesn't send a new one", async () => {
  const env = { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec" };
  const fetchImpl = async () => Response.json({ access_token: "AT2", expires_in: 3600 });
  const { base, close } = await serve(musicRouter({ env, fetchImpl }));
  try {
    const r = await fetch(base + "/spotify/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: "RT" }) });
    const data = await r.json();
    assert.equal(data.access_token, "AT2");
    assert.equal(data.refresh_token, "RT");
  } finally {
    close();
  }
});

test("Audius search is normalized and streams pass Range through", async () => {
  const fetchImpl = async (url, init) => {
    if (url.includes("/tracks/search")) {
      assert.match(url, /query=lofi/);
      assert.match(url, /app_name=shadow/);
      return Response.json({ data: [{ id: "abc", title: "Lofi", duration: 120, user: { name: "Someone" }, artwork: { "480x480": "https://x/a.jpg" } }] });
    }
    assert.match(url, /\/tracks\/abc\/stream/);
    assert.equal(init.headers.Range, "bytes=0-3");
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { "content-type": "audio/mpeg", "content-range": "bytes 0-3/100" } });
  };
  const { base, close } = await serve(musicRouter({ env: {}, fetchImpl }));
  try {
    const s = await (await fetch(base + "/audius/search?q=lofi")).json();
    assert.deepEqual(s.tracks, [{ id: "abc", title: "Lofi", artist: "Someone", duration: 120, art: "https://x/a.jpg" }]);
    const r = await fetch(base + "/audius/stream/abc", { headers: { Range: "bytes=0-3" } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), "bytes 0-3/100");
    assert.equal((await r.arrayBuffer()).byteLength, 4);
  } finally {
    close();
  }
});

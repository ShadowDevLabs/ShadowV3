import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import express from "express";
import { dusqRouter } from "../src/server/dusq.mjs";

test(
  "mirrors share accounts, isolate grants and verify Discord perks",
  { skip: typeof crypto.argon2 !== "function" },
  async (t) => {
    const { accounts } = await import("../src/server/accounts/index.mjs");
    const dir = mkdtempSync(join(tmpdir(), "shadow-account-"));
    const main = "https://accounts.example.org";
    const mirror = "https://one.example.org";
    const other = "https://two.example.net";
    const local = mirror + ":8443";
    const roles = ["123"];
    let boosted = false;
    const approvedHosts = new Set([
      new URL(mirror).hostname,
      new URL(other).hostname,
      "byod.example.com",
    ]);
    let registryUp = true;
    const service = accounts(
      {
        SHADOW_ACCOUNT_ORIGIN: main,
        SHADOW_ACCOUNT_MIRRORS: mirror + "," + other,
        SHADOW_ACCOUNT_DB: join(dir, "accounts.sqlite"),
        SHADOW_ADMIN_DISCORD_IDS: "123456789123456789",
        DISCORD_CLIENT_ID: "id",
        DISCORD_CLIENT_SECRET: "secret",
        DISCORD_BOT_TOKEN: "bot",
        DISCORD_GUILD_ID: "guild",
        DISCORD_PREMIUM_ROLE_IDS: "123",
      },
      async (url) => {
        if (url.endsWith("/oauth2/token"))
          return Response.json({ access_token: "token" });
        if (url.endsWith("/users/@me"))
          return Response.json({ id: "123456789123456789" });
        if (url.endsWith("/roles"))
          return Response.json([{ id: "123", name: "Premium", position: 1 }]);
        assert.match(url, /guilds\/guild\/members\/123456789123456789$/);
        return Response.json({
          roles,
          premium_since: boosted ? "2026-01-01" : null,
        });
      },
      async (url, options) => {
        assert.equal(url.origin + url.pathname, "http://localhost:5555/check");
        assert.equal(options.redirect, "error");
        return new Response("", {
          status: registryUp
            ? approvedHosts.has(url.searchParams.get("domain"))
              ? 200
              : 403
            : 503,
        });
      },
    );
    const app = express();
    app.use(service.middleware);
    const legacy = join(dir, "survey.jsonl");
    writeFileSync(legacy, JSON.stringify({ id: "legacy001", at: "2020-01-01", use: "no" }) + "\n");
    app.use("/v1/api/dusq", dusqRouter({ file: legacy, survey: service.survey, adminKey: "test-admin" }));
    app.use((_req, res) => res.sendStatus(204));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    t.after(() => {
      server.close();
      service.close();
      rmSync(dir, { force: true, recursive: true });
    });
    function hit(site, path, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port: server.address().port,
            path,
            method: body ? "POST" : "GET",
            headers: {
              host: new URL(site).host,
              origin: site,
              "content-type": "application/json",
              ...headers,
            },
          },
          (res) => {
            let text = "";
            res.on("data", (d) => (text += d));
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: res.headers["content-type"]?.includes("application/json")
                  ? JSON.parse(text)
                  : text,
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    }
    const api = "/v1/api/account";
    const user = {
      name: "test_member",
      password: "eight888",
    };
    assert.equal((await hit(main, "/sw.js")).status, 403);
    assert.equal(
      (await hit(local, "/register", user, { origin: mirror })).status,
      403,
    );
    assert.equal(
      (await hit(main, "/register", { ...user, password: "seven77" })).status,
      400,
    );
    const registration = await hit(main, "/register", user);
    assert.equal(registration.status, 200);
    const centralCookie = registration.headers["set-cookie"][0];
    assert.match(centralCookie, /HttpOnly/);
    assert.match(centralCookie, /SameSite=None/);
    const restored = { cookie: centralCookie.split(";")[0] };
    assert.equal((await hit(main, "/status", {}, restored)).status, 200);
    assert.equal((await hit(local, "/status", {}, restored)).status, 401);
    assert.equal((await hit(main, "/status", {}, { ...restored, origin: mirror })).status, 403);
    assert.equal(
      (await hit(local, "/login", { ...user, password: "wrong" })).status,
      401,
    );
    const signed = await hit(local, "/login", user);
    const auth = { authorization: "Bearer " + signed.body.session };
    assert.equal((await hit(main, "/status", {}, auth)).status, 401);
    const start = await hit(mirror, api + "/start");
    const dest = new URL(local);
    dest.searchParams.set("mirror", mirror);
    const proofResponse = await hit(mirror, api + "/challenge", {});
    assert.equal(
      (await hit(mirror, api + "/challenge", {}, { origin: other })).status,
      403,
    );
    dest.searchParams.set("challenge", proofResponse.body.challenge);
    assert.ok(!start.body.includes("<a "));
    const byod = "https://byod.example.com";
    assert.equal((await hit(byod, api + "/enabled")).body.enabled, true);
    assert.equal((await hit(byod + ":8443", "/")).status, 200);
    assert.equal((await hit("https://unknown.example:8443", "/")).status, 403);
    assert.equal(
      (
        await hit(main, "/available", undefined, {
          origin: byod,
          referer: byod + "/settings/",
        })
      ).headers["access-control-allow-origin"],
      byod,
    );
    assert.equal(
      (
        await hit(main, "/available", undefined, {
          origin: byod,
          referer: "https://wrong.example/",
        })
      ).status,
      403,
    );
    for (const bad of [
      "https://unknown.example",
      "null",
      "http://byod.example.com",
      "https://byod.example.com:1234",
      "https://byod.example.com.evil.test",
    ]) {
      const res = await hit(main, "/available", undefined, { origin: bad });
      assert.equal(res.status, 403);
      assert.equal(res.headers["access-control-allow-origin"], undefined);
    }
    assert.equal(
      (await hit(main, "/?mirror=" + encodeURIComponent(byod))).headers[
        "content-security-policy"
      ].includes("frame-ancestors " + byod),
      true,
    );
    assert.equal(
      (await hit(main, "/?mirror=https://unknown.example")).status,
      403,
    );
    assert.equal(
      (await hit(main, "/login", user, { origin: byod })).status,
      403,
    );
    registryUp = false;
    assert.equal((await hit(mirror, api + "/enabled")).body.enabled, false);
    assert.equal((await hit(mirror, api + "/start")).status, 403);
    registryUp = true;
    const proof = proofResponse.headers["set-cookie"][0].split(";")[0];
    const grant = await hit(
      local,
      "/grant",
      Object.fromEntries(dest.searchParams),
      auth,
    );
    const finish = new URL(grant.body.url);
    assert.equal(
      (
        await hit(other, finish.pathname + finish.search, undefined, {
          cookie: proof,
        })
      ).status,
      400,
    );
    assert.equal(
      (await hit(mirror, finish.pathname + finish.search)).status,
      400,
    );
    const accepted = await hit(
      mirror,
      finish.pathname + finish.search,
      undefined,
      { cookie: proof },
    );
    assert.equal(accepted.status, 303);
    assert.equal(
      (
        await hit(mirror, finish.pathname + finish.search, undefined, {
          cookie: proof,
        })
      ).status,
      400,
    );
    const session = accepted.headers["set-cookie"]
      .find((c) => c.startsWith("__Host-shadow-member"))
      .split(";")[0];
    const survey = "/v1/api/dusq";
    const cookie = { cookie: session };
    assert.equal((await hit(mirror, survey + "/status")).status, 401);
    assert.equal((await hit(mirror, survey, { use: "yes" })).status, 401);
    assert.equal((await hit(other, survey + "/status", undefined, cookie)).status, 401);
    const { accountId } = (await hit(mirror, survey + "/status", undefined, cookie)).body;
    assert.ok(Number.isInteger(accountId));
    const answer = { accountId, use: "yes", games: ["Minecraft"], gamesPlayed: 90, accountName: "forged" };
    assert.equal((await hit(mirror, survey, { ...answer, accountId: accountId + 1 }, cookie)).status, 409);
    assert.equal((await hit(mirror, survey, answer, { ...cookie, "sec-fetch-site": "cross-site" })).status, 403);
    const play = (game, seconds) => hit(mirror, api + "/games/played", { game, label: game, seconds }, cookie);
    // Playlists (accounts/music.mjs): the member's own, and only from this mirror's own pages.
    const song = { provider: "youtube", id: "PvM79DJ2PmM", title: "Song", artist: "Artist" };
    assert.equal((await hit(mirror, api + "/music/playlists", { name: "Mix", add: [song] })).status, 401);
    assert.equal((await hit(mirror, api + "/music/playlists", { name: "Mix" }, { ...cookie, "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await hit(mirror, api + "/music/playlists", { name: "Mix", add: [song] }, cookie)).status, 200);
    const { playlists } = (await hit(mirror, api + "/music/", undefined, cookie)).body;
    assert.deepEqual(playlists.map((p) => [p.name, p.count]), [["Liked Songs", 0], ["Mix", 1]]);
    assert.equal((await hit(mirror, api + "/music/playlists/999", undefined, cookie)).status, 404);
    for (const game of ["One", "Two"]) {
      assert.equal((await play(game, 0)).status, 204);
      assert.equal((await play(game, 90)).status, 204);
    }
    assert.equal((await hit(mirror, survey, { ...answer, partial: true }, cookie)).status, 204);
    const afterPartial = (await hit(mirror, survey + "/status", undefined, cookie)).body;
    assert.deepEqual([afterPartial.complete, afterPartial.asked], [false, true]);
    // A partial answer to an older survey version is asked again; the next answer replaces it.
    {
      const { DatabaseSync } = await import("node:sqlite");
      const raw = new DatabaseSync(join(dir, "accounts.sqlite"));
      raw.prepare("UPDATE dusq_answers SET record=json_remove(record, '$.v') WHERE uid=?").run(accountId);
      raw.close();
      assert.equal((await hit(mirror, survey + "/status", undefined, cookie)).body.asked, false);
    }
    assert.equal((await hit(mirror, survey, answer, cookie)).status, 204);
    assert.equal((await hit(mirror, survey + "/status", undefined, cookie)).body.complete, true);
    await play("Three", 60);
    assert.equal((await hit(mirror, survey, { ...answer, use: "no", partial: true }, cookie)).status, 204);
    assert.equal((await hit(mirror, survey + "/admin?format=json")).status, 403);
    const admin = { "x-dusq-key": "test-admin" };
    const rows = (await hit(mirror, survey + "/admin?format=json", undefined, admin)).body;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].accountName, user.name);
    assert.equal(rows[0].accountId, accountId);
    assert.equal(rows[0].gamesPlayed, 2);
    assert.equal(rows[0].totalPlays, 2);
    assert.equal(rows[0].use, "yes");
    assert.equal(rows[0].hoursPlayed, 0.05);
    assert.deepEqual(rows[0].playHistory.map((g) => g.hours), [0.025, 0.025]);
    assert.equal(rows[1].accountId, undefined);
    assert.match((await hit(mirror, survey + "/admin?format=csv", undefined, admin)).body, /test_member,2,2,0.05/);
    assert.match((await hit(mirror, survey + "/admin", undefined, admin)).body, /Legacy anonymous/);
    // Role perks are edited from the mirror's admin dashboard with the member cookie.
    const perks = api + "/admin/perks";
    const ads = async (site = mirror) =>
      (await hit(site, api + "/ads", undefined, { cookie: session })).body
        .showAds;
    assert.equal(await ads(), true);
    async function link() {
      const begin = await hit(local, "/discord/start", {}, auth);
      const url = new URL(begin.body.url);
      assert.equal(
        url.searchParams.get("redirect_uri"),
        local + "/discord/callback",
      );
      const finish = { state: url.searchParams.get("state"), code: "code" };
      assert.equal(
        (
          await hit(local, "/discord/finish", finish, {
            authorization: "Bearer " + registration.body.session,
          })
        ).status,
        401,
      );
      const result = await hit(local, "/discord/finish", finish, auth);
      assert.equal(result.status, 200);
      assert.equal(
        (await hit(local, "/discord/finish", finish, auth)).status,
        400,
      );
      return result.body;
    }
    assert.equal((await hit(mirror, perks, undefined, { cookie: session })).status, 403);
    assert.equal((await hit(mirror, "/ask", {})).status, 204);
    assert.equal((await link()).premium, true);
    const listing = await hit(mirror, perks, undefined, { cookie: session });
    assert.deepEqual(listing.body.roles, [
      { id: "123", name: "Premium", color: null },
    ]);
    for (const [feature, path] of [
      ["ai", "/ask"],
      ["roblox", "/v1/api/native-join"],
      ["video", "/in/"],
    ]) {
      const rule = { feature, groups: ["123"], revision: 0 };
      assert.equal(
        (
          await hit(mirror, perks, { ...rule, groups: ["unknown"] },
            { cookie: session },
          )
        ).status,
        400,
      );
      assert.equal((await hit(mirror, perks, rule, { cookie: session })).status, 200);
      assert.equal((await hit(mirror, perks, rule, { cookie: session })).status, 409);
      assert.equal((await hit(mirror, path, {})).status, 403);
      assert.equal(
        (await hit(mirror, path, {}, { cookie: session })).status,
        204,
      );
      assert.equal(
        (await hit("https://unlisted.example", path, {})).status,
        403,
      );
    }
    assert.equal(await service.allowed(null, "roblox"), false);
    assert.equal((await hit(mirror, "/pages/ai.html")).status, 403);
    for (const path of ["/roblox.html", "/pages/roblox.html"]) assert.equal((await hit(mirror, path)).status, 403);
    for (const path of ["/?player=roblox", "/?url=shadow://roblox"])
      assert.equal((await hit(mirror, path)).status, 204, "the shell around it is public");
    assert.equal(
      (
        await hit(mirror, "/v1/api/account/access/roblox", undefined, {
          cookie: session,
        })
      ).status,
      204,
    );
    assert.equal(
      (
        await hit(mirror, perks, { feature: "noAds", groups: [], revision: 0 },
          { cookie: session },
        )
      ).status,
      200,
    );
    assert.equal(await ads(), true);
    assert.equal(
      (
        await hit(mirror, perks, { feature: "noAds", groups: ["boost", "123"], revision: 1 },
          { cookie: session },
        )
      ).status,
      200,
    );
    assert.equal(await ads(), false);
    assert.equal(await ads(other), true);
    await hit(local, "/discord/unlink", {}, auth);
    assert.equal(await ads(), true);
    assert.equal(
      (
        await hit(mirror, perks, { feature: "ai", groups: ["public"], revision: 1 },
          { cookie: session },
        )
      ).status,
      403,
    );
    assert.equal(
      (await hit(mirror, "/ask", {}, { cookie: session })).status,
      403,
    );
    roles.length = 0;
    boosted = true;
    assert.equal((await link()).booster, true);
    assert.equal(await ads(), false);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "accounts.sqlite"));
    boosted = false;
    db.exec("UPDATE users SET checked=0");
    assert.equal(await ads(), true);
    roles.push("123");
    db.exec("UPDATE users SET checked=0");
    assert.equal(await ads(), false);
    db.close();
    await hit(local, "/logout", {}, auth);
    assert.equal(await ads(), true);
  },
);

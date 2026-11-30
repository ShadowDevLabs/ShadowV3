import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import express from "express";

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
    const service = accounts(
      {
        SHADOW_ACCOUNT_ORIGIN: main,
        SHADOW_ACCOUNT_MIRRORS: mirror + "," + other,
        SHADOW_ACCOUNT_DB: join(dir, "accounts.sqlite"),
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
        assert.match(url, /guilds\/guild\/members\/123456789123456789$/);
        return Response.json({
          roles,
          premium_since: boosted ? "2026-01-01" : null,
        });
      },
    );
    const app = express();
    app.use(service.middleware);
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
      password: "a long and unique passphrase",
    };
    assert.equal((await hit(main, "/sw.js")).status, 403);
    assert.equal(
      (await hit(local, "/register", user, { origin: mirror })).status,
      403,
    );
    assert.equal(
      (await hit(main, "/register", { ...user, password: "short" })).status,
      400,
    );
    const registration = await hit(main, "/register", user);
    assert.equal(registration.status, 200);
    assert.equal(
      (await hit(local, "/login", { ...user, password: "wrong" })).status,
      401,
    );
    const signed = await hit(local, "/login", user);
    const auth = { authorization: "Bearer " + signed.body.session };
    assert.equal((await hit(main, "/status", {}, auth)).status, 401);
    const start = await hit(mirror, api + "/start?local=1");
    const dest = new URL(start.headers.location);
    assert.equal(dest.origin, local);
    const proof = start.headers["set-cookie"][0].split(";")[0];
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
    assert.equal((await link()).premium, true);
    assert.equal(await ads(), false);
    assert.equal(await ads(other), true);
    await hit(local, "/discord/unlink", {}, auth);
    assert.equal(await ads(), true);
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

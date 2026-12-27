
# Shadow Browser V3
**ShadowV3** is a fast and feature-rich tab proxy designed with performance and user experience at its core. Finding proxies with smooth, functional tabs can be challenging, but we make it effortless. **THE BEST TABBED PROXY.**

---

# What's new in 3.4 (`slop` branch)
- 🚀 **Scramjet v2** replaces Ultraviolet as the proxy engine (`@mercuryworkshop/scramjet` 2.0.67-alpha.2 + `scramjet-controller` 0.0.14). bare-mux is gone; Epoxy and Libcurl talk to Wisp directly.
- 🧩 **Chrome extensions. A storefront UI lives at `shadow://store` (browse a curated catalog or paste any Chrome Web Store link/ID).** Install a `.crx`/`.zip` or paste a Chrome Web Store link at `shadow://extensions`. Content scripts, background pages/service workers, toolbar popups with badges, context menus, notifications, keyboard commands and most `chrome.*` APIs work, via [Sapphire](https://github.com/x8rr/sapphire).
- 📌 Pinned tabs, drag-to-reorder (without reloading the page), duplicate, close others / to the right, middle-click to close, and a right-click tab menu.
- ↩️ Reopen closed tabs.
- 💤 Restored sessions load lazily: only the active tab loads, the rest load when you click them. Sessions saved by older versions are converted automatically.
- ⌨️ Keyboard shortcuts that work from inside pages too (see below).
- 🔗 `/?url=<address>` opens Shadow straight to a page.
- 🖼️ Real site favicons, live tab titles, per-tab loading spinner, and an omnibox that follows in-page navigation without polling.
- 🛠️ Devtools (Eruda) is served locally instead of from a CDN.

- 🚨 **Panic key** (Settings → General): pick a key that instantly sends the whole window to a safe site. It works from inside proxied pages too and is ignored while you're typing.

- 🗂️ **Workspaces**: save the open tabs as a named set and bring it back later (menu → Workspaces, or the palette).
- 🪟 **Split view** (two tabs side by side, draggable divider), **private tabs** (nothing saved to history, the session or "reopen closed tab" — cookies are still shared with normal tabs), and **vertical tabs**.
- ⬇️ **Downloads manager**: attachments, non-displayable files, `<a download>` links, "save link/image/video" and screenshots are captured with progress, listed at `shadow://downloads`, and can be opened in a tab or saved again.
- 📖 **Reader mode**, **Translate page** (through Google Translate), **screenshot / clip tool**, picture-in-picture and "download this video" (menu → Page tools).
- ⭐ A real **bookmarks bar** with a star in the address bar, a customizable **speed dial** on the new-tab page, a **right-click menu** on proxied pages (Shift+right-click for the browser's own), and a **history page** with search, grouping and per-entry delete.
- 🎚️ **Per-site settings** (the tune button in the address bar): zoom, JavaScript on/off, dark mode and user agent, remembered per domain.
- 🎨 **Theme customizer** (accent color, wallpaper, custom CSS) and **dark mode for every site**.
- ☁️ **Cloud sync** of settings, bookmarks, shortcuts, workspaces and open tabs, end-to-end encrypted with a sync code (see below).
- 🧩 **Tab groups**: right-click a tab → *Add to new group*. Groups have a name and a colour, collapse when you click their chip, and are saved with the session. Drop a tab between two of a group's tabs (or on its chip) to add it.
- ↩️ **Per-tab Back/Forward**: every tab keeps its own history, so Back never changes a different tab. Right-click Back or Forward for the list of pages.
- 🔊 **Tab sound indicator and mute**: a speaker appears on tabs that are playing audio; click it (or `Alt+M`) to mute the tab. Works on websites; games from the built-in library are best effort.
- 🕘 **Recently closed tabs** under menu → History.
- ⚡ Scramjet now **boots lazily** on the first proxied page, the address bar **prewarms** connections, and the service worker **precaches** the shell.
- 🎵 **Music** (`shadow://music`): sign in with Spotify or Apple Music and play your own playlists, or use the free sources (YouTube via Invidious, Audius) with no account. Keeps playing across tabs; mini player in the toolbar.
- 📲 **Installable PWA**: the shell and Shadow's own pages still open with no connection.

### Keyboard shortcuts
| Keys | Action |
|---|---|
| `Alt+Shift+N` | New private tab |
| `Alt+M` | Mute / unmute tab |
| `Alt+S` | Split view on / off |
| `Alt+V` / `Alt+B` | Vertical tabs / bookmarks bar |
| `Alt+J` | Downloads |
| `Alt+Shift+R` / `Alt+Shift+S` | Reader mode / screenshot |
| `Alt+T` / `Alt+W` | New tab / close tab |
| `Alt+Shift+T` | Reopen closed tab |
| `Alt+L` | Focus the address bar |
| `Alt+R` | Reload |
| `Alt+←` / `Alt+→` | Back / forward |
| `Alt+1`…`Alt+8`, `Alt+9` | Switch to tab N / last tab |
| `Alt+[` / `Alt+]` | Previous / next tab |
| `Alt+D` / `Alt+P` | Duplicate / pin tab |
| `Alt+K` | Command palette (tabs, actions, quick open) |
| `Alt+F` | Find in page |
| `Alt+Enter` | Immersive (hide chrome) |
| `Alt +` / `Alt −` / `Alt 0` | Zoom in / out / reset |

## Cloud sync
Settings → Sync creates a sync code on one device; entering it on another links them. The browser derives an account id, an auth token and an AES-GCM key from the code — only the first two reach the server, which stores one encrypted blob per account (`src/server/sync.js`, endpoints under `/v1/api/sync/`). Records are JSON files in `SYNC_DIR` (default `./data/sync`), so it needs a writable disk: on read-only hosts (Vercel) the endpoints answer 503 and the rest of Shadow is unaffected. With several app servers behind the same domains, point `SYNC_DIR` at shared storage. Other knobs: `SYNC_DISABLED=1`, `SYNC_MAX_ACCOUNTS` (default 20000), `SYNC_MAX_BYTES` (default 65536).

## Per-site compatibility patches
`public/assets/js/site-patches.js` applies fixups to proxied pages by hostname, so a site that needs a nudge (a bit of CSS, a small script) can be handled without touching the proxy engine. CSS-only fixes live in `public/assets/data/site-patches.json` and load live — add `{ "match": "example.com", "css": "...", "note": "why" }` and reload, no rebuild. `match` accepts `example.com` (domain + subdomains), `*.example.com` (subdomains only), or `~text` (hostname contains text). Script fixes go in the `JS_PATCHES` array in `site-patches.js`. It ships with no site fixes — real ones have to be written against live sites — but the framework is wired and runs whatever you add.

## DOM obfuscation

`npm start` gives every id and class it can safely rename a random name, serves every CSS/JS file minified from a random path, disguises the shell's title, meta tags and favicon as another site (`SHADOW_CLOAK`), and gives each deploy its own proxy URL prefix and codec. `SHADOW_UI_SEED` keeps all of that the same across restarts (mirrors behind one load balancer must share it). `SHADOW_OBFUSCATE=off` turns it all off for debugging. [Configuration and verification](OBFUSCATION.md)

## Post-quantum TLS

Every site loaded through Shadow is fetched over a TLS connection the browser makes itself (epoxy-tls), tunneled through the wisp relay. Shadow ships a rebuilt epoxy (`vendor/epoxy/`) that prefers the hybrid post-quantum key exchange X25519MLKEM768, the same one Chrome, Firefox and Safari use, so traffic recorded today can't be decrypted later by a quantum computer. Sites without it fall back to X25519 in the same round trip. Two pieces stay classical: hosts that drop to the libcurl transport after an HTTP/2 failure (mbedTLS has no ML-KEM), and the outer browser-to-Caddy connection on Caddy older than 2.10 (2.10+ negotiates X25519MLKEM768 by default; check with `caddy version`). Details and build steps are in `vendor/epoxy/SOURCE.txt`.

## Music (`shadow://music`)
A player that lives in the shell, so it keeps going while you switch tabs (toolbar note button = mini player; menu → Music for the full page). Sources:

- **Free, no account**: YouTube audio through Shadow's own Invidious (when `/in/` is healthy) and the open [Audius](https://audius.co) catalog, proxied through `/v1/api/music/audius/*` so filters that block audius.co don't matter. Nothing to configure.
- **Spotify**: users sign in and play their playlists and Liked Songs. Set `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` and register exactly one redirect URI in the Spotify app: `<SHADOW_MUSIC_AUTH_ORIGIN>/v1/api/music/spotify/callback` (the auth origin defaults to `SHADOW_ACCOUNT_ORIGIN`). Every mirror sends its sign-in through that origin; the tokens come back to the mirror the user started on (only `SHADOW_DOMAINS` / approved account mirrors are accepted). Spotify's own limits apply: playing in a browser needs Premium, and an app in Development Mode only works for the handful of accounts on its allowlist until Spotify grants Extended Quota. Tracks that can't play (no Premium, Spotify blocked on the network, no DRM) are matched to the same song on the free source automatically.
- **Apple Music**: set `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and the MusicKit key as `APPLE_MUSIC_PRIVATE_KEY` (PEM, `\n` escapes fine) or `APPLE_MUSIC_PRIVATE_KEY_FILE`. No redirect URI: MusicKit runs its own sign-in window, so it works on every mirror. Non-subscribers get previews.

Other knobs: `SHADOW_MUSIC_SECRET` (signs the sign-in state; derived from the Spotify secret otherwise, and must match across servers), `SHADOW_AUDIUS=off`, `AUDIUS_API_BASE`, `AUDIUS_APP_NAME`. Spotify's player and MusicKit load from Spotify's and Apple's own servers (sdk.scdn.co, js-cdn.music.apple.com), so a network that blocks those can still use the free sources.

## Invidious at /in/

Starting Shadow starts [Invidious](https://invidious.io) (with invidious-companion and Postgres) through Docker Compose, bound to localhost, and serves it at `/in/` on every domain Shadow answers for, so Caddy's on-demand TLS covers it too. Invidious can't run under a path itself, so Shadow rewrites its URLs on the way through. The Compose project and its generated secrets live in `data/invidious/`. Needs Docker with the compose plugin; `SHADOW_INVIDIOUS_URL` uses an Invidious that's already running instead, and `SHADOW_INVIDIOUS=off` turns it off. Details in `src/server/invidious.mjs`.

## Accounts and Discord ad removal

### 1. Prepare the host

Use Node 24.7+ and npm. Run these in the existing Shadow checkout. For a fresh install, clone with `git clone --branch slop https://github.com/ShadowDevLabs/ShadowV3.git` first and enter the directory.

```sh
git switch slop
git pull --ff-only
node --version
npm ci
npm run build
```

All hostnames must reach the same Shadow deployment. The default database is `data/accounts/shadow.sqlite` under the working directory. Give the Shadow service user a private writable persistent directory. Workers on one host share this SQLite database. Use SQLite's online backup or stop all workers before copying the database and its WAL files.

### 2. Create the Discord app and choose admins

1. Open [Discord Developer Portal → Applications](https://discord.com/developers/applications), create or select an application, and copy its **Application ID**. Under **OAuth2**, copy its **Client Secret**. Under **Bot**, generate or retrieve the **bot token**.
2. In **Installation**, enable **Guild Install**, add the **bot** scope, then open the install link and choose the Shadow server (`1187434330033758329`). Shadow reads role names and checks individual members. It does not need permission to assign roles. Discord role assignments stay in Discord.
3. Under **OAuth2 → Redirects** add the central callback, e.g. `https://accounts.example.org/discord/callback`. In-tab Discord linking uses this one callback for all verified mirrors, including fallback login. If you also use standalone login on a fallback origin, register its exact `https://mirror.example.org:8443/discord/callback` too.
4. In Discord **User Settings → Advanced**, enable **Developer Mode**. Right-click each person who should manage Shadow feature permissions and choose **Copy User ID**. These user IDs go into the server-side admin allowlist. Access to the admin panel requires a Shadow account linked to one of those Discord identities.

### 3. Configure Shadow

Add these values to the repo's existing `.env` (or your process manager's environment). Replace example domains and placeholders. Keep secrets on the server. Restrict a local env file with `chmod 600 .env`.

```dotenv
SHADOW_ACCOUNT_ORIGIN=https://accounts.example.org
# Optional, only for mirrors with a nonstandard primary HTTPS port
# SHADOW_ACCOUNT_MIRRORS=https://mirror-one.example.org:9443
SHADOW_ACCOUNT_PORT=8443
SHADOW_ACCOUNT_DB=./data/accounts/shadow.sqlite
DISCORD_GUILD_ID=1187434330033758329
DISCORD_CLIENT_ID=your_application_id
DISCORD_CLIENT_SECRET=your_oauth_client_secret
DISCORD_BOT_TOKEN=your_bot_token
SHADOW_ADMIN_DISCORD_IDS=your_discord_user_id,second_admin_user_id
WAVEAI_KEYS=wave-key-one, wave-key-two
CSRF_SECRET=your_persistent_random_secret
# Optional: key for POST /v1/api/cdn-hosts (CDN mirror allow list)
SHADOW_CDN_KEY=your_random_api_key
```

At startup the account service loads optional registration middleware from a sibling `shadow-ops/signup/index.mjs` checkout or `/usr/local/lib/shadow-ops/signup/index.mjs`. Set `SHADOW_SIGNUP_MODULE` to select another installed copy. Deploy the private checkout on each account server to enable signup checks. Without an installed copy Shadow logs a warning and uses its existing registration limits.

Generate the CSRF secret once with `openssl rand -hex 32` and copy the result into the environment. All workers should use the same secret. A running installation with `DISCORD_PREMIUM_ROLE_IDS` imports those IDs into the initial **No ads** rule. Subsequent edits are made in the admin panel. Changes to the environment require restarting the service.

### 4. Route HTTPS through Caddy

Point DNS for all three example hostnames at your VPS. Keep the existing mirror site blocks on port 443. Add the login hostname and fallback ports to the Caddyfile. The upstream below uses Shadow's default port 8080.

```caddyfile
accounts.example.org, mirror-one.example.org:8443, mirror-two.example.net:8443 {
    reverse_proxy 127.0.0.1:8080
}
```

For a fresh Caddy install, also add `mirror-one.example.org, mirror-two.example.net { ... }` with the same reverse proxy on the default HTTPS port. Preserve the incoming Host header including the port. Allow TCP 443 and 8443 through the VPS firewall and any CDN. Both the primary login origin and mirror fallback origins must be fresh origins that have never served the proxy service worker.

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Restart the existing Shadow service through its process manager, or run `npm start` from the checkout for a new installation. Check both login paths:

```sh
curl -fsS https://accounts.example.org/available
curl -fsS https://mirror-one.example.org:8443/available
```

Each should print `shadow-accounts`. Run your existing TLS registry in the same network namespace as Shadow at `http://localhost:5555/check?domain=HOSTNAME`. The account server queries it for the exact hostname. Return 2xx with an empty body, OK, true, allowed, 1, or JSON `{"allowed":true}` for approved domains. Return 403 or 404 for others. A timeout, redirect, malformed response, or server error denies access. No wildcard parent-domain matches are used. An explicit mirror origin only configures port mapping and still requires registry approval.

For rotating BYOD hostnames, point both HTTPS listeners (443 and 8443) at Shadow and use Caddy on-demand TLS with the same registry as its ask endpoint. If you already have the catch-all 443 listener and global ask configuration, add a corresponding catch-all fallback listener:
```caddyfile
https://:8443 {
    tls {
        on_demand
    }
    reverse_proxy 127.0.0.1:8080
}
```
Use this in place of listing each fallback hostname on 8443. Keep the central login hostname on 443. Reachability probes use a credential-free CORS GET. Credential submission and account management stay within the selected account origin. Allow only mirrors whose DNS and TLS routing you trust.

### CDN mirrors (Bunny pull zones)

A mirror whose DNS points at a CDN never passes the TLS registry, so accounts would refuse it. Save its hostname in the accounts database instead (hostnames or URLs, up to 500 per request):

```sh
curl -X POST https://any-mirror.example.org/v1/api/cdn-hosts \
  -H "Authorization: Bearer $SHADOW_CDN_KEY" -H "Content-Type: application/json" \
  -d '{"hosts": ["mirror.b-cdn.net", "https://learn.example.org"], "note": "pull zone 1"}'
```

The reply lists `added`, `existing` and `invalid`. `GET` lists saved hosts and `DELETE` with the same body removes them. Saved hosts are approved for accounts and member permissions on every mirror immediately, and get no `:8443` fallback, since that port reaches the CDN, not this server. Without `SHADOW_CDN_KEY` the endpoint answers 503.

### 5. Set role permissions

Open **Shadow Settings → Shadow account**, create or sign in to your account, and choose **Link Discord**. Authorize with the Discord identity you put in the admin allowlist. Expand **Admin · Role permissions → Load server roles**. Select a feature, check the groups that can use it, then choose **Save permission**. Hover over a role to see its ID when names repeat.

| Permission | Initial access | What it controls |
| --- | --- | --- |
| No ads | Active server boosters and imported premium roles | Shadow's partner ad script |
| Roblox player | Everyone | Shadow's Roblox launcher, player page, native join and Roblox relay sessions |
| Shadow AI | Everyone | The AI page and the server endpoint that calls WaveAI |
| Invidious video | Everyone | Shadow's built-in video service under `/in/` |
| Desktops | Shadow Premium and imported premium roles | Linking and using your own PCs at `shadow://desktops` |
| Home relay | Everyone with an account | Browsing through your own computer at `shadow://relay` |

To make AI premium-only, select **Shadow AI**, clear **Everyone (including guests)**, check your Premium role, and save. To also allow boosters, check **Active server boosters**. Any checked group grants access. Clearing every group disables the feature for everyone, including admins. An admin can always reopen the panel to change the rule. Roblox permissions apply to Shadow's integrated player and relay. General web browsing is a separate feature.

Rules apply to subsequent requests across mirrors immediately. Discord membership changes are refreshed on use after five minutes. A failed check denies role-based benefits and retries on use after 30 seconds. For restricted Roblox sessions the relay uses the authenticated mirror WebSocket. An already-open game can finish its session.

### 6. Verify the rollout

Use a private window to check a guest against a restricted feature (for example `curl -i https://mirror-one.example.org/ai.html` should return 403 after restricting AI). Sign in as a member with the selected role, wait for the account page to confirm the mirror sign-in, then reopen the feature. Repeat on a second mirror. The account and permissions are shared, and each mirror gets its own host-only session. To test fallback, block the central login origin in browser DevTools and reopen Accounts. The tab automatically tries the mirror login port. The account entry is hidden when registration in the local domain registry cannot be confirmed. A regular linked user should see their benefits and no admin controls.

Passwords use Argon2id with a random 128-bit salt per account, 64 MiB of memory and three passes. Account management runs on a separate browser origin. Discord user tokens are never persisted.

## Desktops (`shadow://desktops`)

Premium members link their own PCs and use them in a Shadow tab. This is an optional private add-on: its page, server part and PC installer come from the `shadowdesk` repo. Without that repo, Desktops is off and hidden.

Clone `shadowdesk` next to this checkout (or to `/usr/local/lib/shadowdesk`, or set `SHADOWDESK_DIR`). `npm install` then installs it into `src/server/desk/`, and so does `npm run desk`. Pull it and run that again to update. Its `shadow/README.md` covers the server and the settings.

## Home relay (`shadow://relay`)

Signed-in members can browse through their own computer: they open a small app on it once, and from then on their tabs leave from that computer's internet connection, on every mirror. No port forwarding; the app dials out.

```
tab -> Caddy -> broker -> the member's own FinalWisp -> broker -> their computer -> site
```

FinalWisp takes one `--upstream` per process, so the broker (`home-relay/broker`) starts one for each home computer in use and stops it two minutes after its last tab. The shared FinalWisp on port 6001 isn't involved or changed.

### Set it up

Accounts have to be on (above). In the Shadow checkout:

```sh
echo "SHADOW_HOME_KEY=$(openssl rand -hex 32)" >> .env
docker compose -f compose.home-relay.yaml up -d --build
```

Then restart Shadow. The build also makes the Windows, macOS and Linux apps, with `SHADOW_ACCOUNT_ORIGIN` built in, so build again if that changes. Without `SHADOW_HOME_KEY` the feature is off and hidden.

Tunnels work through Shadow as is. With the `@home_tunnel` and `/home/link` routes from the caddyfiles repo they go from Caddy straight to the broker instead, which also keeps them up while Shadow restarts.

| Variable | Default | |
| --- | --- | --- |
| `SHADOW_HOME_KEY` | off | Shared by Shadow and the broker, 32+ characters |
| `SHADOW_HOME_BROKER` | `http://127.0.0.1:6002` | Where Shadow finds the broker |
| `SHADOW_HOME_APP` | `http://127.0.0.1:7778` | Where the broker finds Shadow |
| `SHADOW_HOME_MAX` | 500 | Home computers in use at once (one FinalWisp each, about 4 MB idle) |
| `SHADOW_HOME_MEMORY` | `4g` | Memory limit for the broker and all of them together |

Everyone with an account can use it at first; the **Home relay** permission in the admin panel limits it to roles.

### What it does and doesn't do

- Only the member's own tabs can use their computer. Each tunnel is checked against the mirror's member cookie, and each FinalWisp has its own password for the way out.
- The app only connects to the public internet. It refuses private addresses, the networks the computer is on and the home's own public address, checked as each socket connects, plus port 25.
- Names are resolved at home too, so DNS and traffic leave from the same place.
- When the computer is offline, tabs go back to Shadow's server and say so. Members who turn on **Only browse through home** get no fallback.
- Wisp traffic only. What Shadow's server fetches itself (site icons, search suggestions, Invidious, the WebTransport game relay) still leaves from the server, and so does the timezone the fingerprint shield reports.
- The apps aren't code signed, so Windows shows a SmartScreen warning the first time.

`cd home-relay && go test ./...` tests the Go side; set `FINALWISP=/path/to/finalwisp` to include a real FinalWisp.

## Moving the games to a new server

The game library (`/books/files/`, ~200 GB) moves over gradually instead of in one copy:

1. **Server A** (has the games): `sudo bash scripts/game-assets/server-a.sh`. It finds the games folder (the one holding `k12learning/`, or `ROOT=/path`) and serves it on port 8090.
2. **Server B** (runs Shadow), from the Shadow folder: `sudo bash scripts/game-assets/server-b.sh <server A IP>`, then restart Shadow.

Server B serves the games it already has from `public/books/files`; anything missing is streamed from server A and saved as it's played, and a background crawl (`scripts/game-assets-mirror.mjs`) pulls the rest. Progress: `curl -s 127.0.0.1:8090/__mirror/status` on server B. Once the crawl is done, server A can go.

## UDP for games

The WebTransport relay (games, desktop-joined Roblox) also listens for HTTP/3 on UDP, on the same port number as the site, so game packets aren't held up behind TCP. Open that UDP port in the firewall; pages fall back to the WebSocket when it's blocked. Settings in `src/server/h3-relay.mjs`.

## Building
`npm install` builds `public/dist/` automatically (and `npm start` rebuilds it if it's missing). To rebuild by hand: `npm run build`.

`scripts/build.mjs` applies one in-memory patch to Sapphire while bundling so it understands Shadow's XOR URL codec — the comment at the top of that file explains what and why. `node_modules` is never modified.

For local development against sites on your own machine or LAN, start with `WISP_ALLOW_PRIVATE=1 npm run dev`. Leave it unset in production.

## Licensing note
Scramjet v2, scramjet-controller and the Epoxy/Libcurl transports are **AGPL-3.0**. Shadow itself is GPL-3.0; the two combine, but the AGPL's network-use clause applies to a hosted deployment, so publish the source of what you run.

## Deployment
<a href="https://render.com/deploy?repo=https://github.com/ShadowDevLabs/ShadowV3">
  <img src="https://raw.githubusercontent.com/BinBashBanana/deploy-buttons/main/buttons/official/render.svg" alt="Deploy on Render">
</a>
<a href="https://app.cyclic.sh/api/app/deploy/ShadowDevLabs/ShadowV3">
  <img src="https://raw.githubusercontent.com/BinBashBanana/deploy-buttons/main/buttons/official/cyclic.svg" alt="Deploy on Cyclic">
</a>
<a href="https://vercel.com/new/clone?repositoryurl=https://github.com/ShadowDevLabs/ShadowV3">
  <img src="https://raw.githubusercontent.com/BinBashBanana/deploy-buttons/main/buttons/official/vercel.svg" alt="Deploy with Vercel">
</a>
<a href="https://app.koyeb.com/deploy?type=git&repository=github.com/ShadowDevLabs/Shadowv3">
  <img src="https://github.com/BinBashBanana/deploy-buttons/blob/main/buttons/official/koyeb.svg" alt="Deploy to Koyeb">
</a>

# Credits
- [NC](https://github.com/NCCoder2) ｜Developer
- [NotPeak](https://github.com/NottPeak)｜Developer
- [Scramjet](https://github.com/MercuryWorkshop/scramjet)｜Proxy
- [Sapphire](https://github.com/x8rr/sapphire)｜Extension runtime

# [Join the Discord](https://discord.gg/goshadow)


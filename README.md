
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
- 🎵 **Music** (`shadow://music`): search and play YouTube and SoundCloud with no account, keep playlists and Liked Songs in your Shadow account, and get suggestions from what you play, plus the charts. Spotify and Apple Music can be connected. Keeps playing across tabs; mini player in the toolbar.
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
| `Alt+I` | Performance stats (FPS and more) |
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
A player that lives in the shell, so it keeps going while you switch tabs (toolbar note button = mini player; menu → Music for the full page).

Search is one merged list: official releases from YouTube Music (and Spotify, once its keys are set) come first, with artists and albums; SoundCloud uploads are listed separately below. Artists, albums and playlists have their own pages.

Playlists, Liked Songs and play history belong to the Shadow account (`src/server/accounts/music.mjs`), so they are the same on every mirror and device. Suggestions are radios of the songs a member plays most. Charts are Apple's public ones. Signed-out visitors can search, play and see the charts.

Sources (`src/server/music-sources.mjs`):

- **YouTube**: run `npm run ytdlp` once on the server. It installs [yt-dlp](https://github.com/yt-dlp/yt-dlp) in `data/bin` (or set `YTDLP_PATH`), then restart Shadow. Run it again when YouTube songs stop playing: YouTube changes often. Without it, YouTube songs play through Shadow's Invidious when `/in/` is healthy, and YouTube is hidden otherwise.
- **SoundCloud**: nothing to configure. Label songs that SoundCloud encrypts, and tracks over 30 minutes, aren't listed.
- **Spotify**: everyone can search its catalogue, and users who sign in get their playlists and Liked Songs. Set `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` and register exactly one redirect URI in the Spotify app: `<SHADOW_MUSIC_AUTH_ORIGIN>/v1/api/music/spotify/callback` (the auth origin defaults to `SHADOW_ACCOUNT_ORIGIN`). Every mirror sends its sign-in through that origin; the tokens come back to the mirror the user started on (only `SHADOW_DOMAINS` / approved account mirrors are accepted). Spotify's own limits apply: the app's owner needs Premium, playing in a browser needs Premium, and only the owner and five accounts added under User Management can sign in until Spotify approves the app for its Business tier (registered businesses only). Searching works for everyone. Tracks that can't play (no Premium, Spotify blocked on the network, no DRM) are matched to the same song on the free source automatically.
- **Apple Music**: set `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and the MusicKit key as `APPLE_MUSIC_PRIVATE_KEY` (PEM, `\n` escapes fine) or `APPLE_MUSIC_PRIVATE_KEY_FILE`. No redirect URI: MusicKit runs its own sign-in window, so it works on every mirror. Non-subscribers get previews.

Other knobs: `SHADOW_MUSIC_SECRET` (signs the sign-in state; derived from the Spotify secret otherwise, and must match across servers). Spotify's player and MusicKit load from Spotify's and Apple's own servers (sdk.scdn.co, js-cdn.music.apple.com), so a network that blocks those can still use the free sources.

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
| Roblox player | Everyone | Shadow's Roblox launcher (`shadow://roblox`) and the fallback relay for games not made for web |
| Shadow AI | Everyone | The AI page and the server endpoint that calls WaveAI |
| Invidious video | Everyone | Shadow's built-in video service under `/in/` |
| Desktops | Shadow Premium and imported premium roles | Linking and using your own PCs at `shadow://desktops` |

To make AI premium-only, select **Shadow AI**, clear **Everyone (including guests)**, check your Premium role, and save. To also allow boosters, check **Active server boosters**. Any checked group grants access. Clearing every group disables the feature for everyone, including admins. An admin can always reopen the panel to change the rule. Roblox permissions apply to Shadow's integrated player and relay. General web browsing is a separate feature.

Rules apply to subsequent requests across mirrors immediately. Discord membership changes are refreshed on use after five minutes. A failed check denies role-based benefits and retries on use after 30 seconds. For restricted Roblox sessions the relay uses the authenticated mirror WebSocket. An already-open game can finish its session.

### 6. Verify the rollout

Use a private window to check a guest against a restricted feature (for example `curl -i https://mirror-one.example.org/ai.html` should return 403 after restricting AI). Sign in as a member with the selected role, wait for the account page to confirm the mirror sign-in, then reopen the feature. Repeat on a second mirror. The account and permissions are shared, and each mirror gets its own host-only session. To test fallback, block the central login origin in browser DevTools and reopen Accounts. The tab automatically tries the mirror login port. The account entry is hidden when registration in the local domain registry cannot be confirmed. A regular linked user should see their benefits and no admin controls.

Passwords use Argon2id with a random 128-bit salt per account, 64 MiB of memory and three passes. Account management runs on a separate browser origin. Discord user tokens are never persisted.

### Selling Premium

`shadow://premium` shows what Premium has, and every locked feature opens it with that feature first: `shadow://relay` goes straight there, as do the buttons in Desktops, Shadow AI and the ad blocker message. Each perk's picture is made of real things (the sites it opens, the AI models it adds) on a shade of the theme's accent: `public/assets/js/premium-art.js`. It lists only what the rules above give the Premium role and not everyone, and what this server has switched on, so if **No ads** isn't on it, that rule doesn't include Premium. Wording and payment links: `src/server/accounts/premium.mjs`.

When a site turns Shadow's server away, a card slides in offering Home Relay (`public/assets/js/refused.js`). It shows for the add-on's list of sites known to do this, for a 429, and for pages that say they blocked you; a bare 403 or a failed connection doesn't count. At most once per site per visit and three a day, and not for three days after "Not now". Members who aren't browsing from home get a link to Home Relay instead of the pitch. The check runs in the browser and nothing about the sites is stored or sent.

Shadow AI asks above the message box, once an answer is in: at 3 messages left, when they're used up (with the reset time), and when someone picks a model or attaches a file their plan doesn't have.

Whoever doesn't have all of it also sees a line on the home page's account card, a pill on the new tab page, "Get Premium" in the menu, and a reminder on the new tab page at most every three days (never on their first day; two weeks after "Not now"). Both show the perk they last ran into, if that was in the last two weeks (kept on the device). Members see none of that.

To see what works, `premium_seen`, `premium_go`, `premium_later`, `premium_closed`, `premium_page` and `premium_pay` events go to the site's Google Analytics, with the perk and where it was shown, never a site, game or message.

| Variable | Default | |
| --- | --- | --- |
| `SHADOW_PREMIUM_URL` | `https://discord.gg/goshadow` | Where the main button goes, e.g. the Discord shop page |
| `SHADOW_PREMIUM_PRICE` | none | Shown as written, e.g. `$4.99 a month` |

## Desktops (`shadow://desktops`)

Premium members link their own PCs and use them in a Shadow tab. This is an optional private add-on: its page, server part and PC installer come from the `shadowdesk` repo. Without that repo, Desktops is off and hidden.

Clone `shadowdesk` next to this checkout (or to `/usr/local/lib/shadowdesk`, or set `SHADOWDESK_DIR`). `npm install` then installs it into `src/server/desk/`, and so does `npm run desk`. Pull it and run that again to update. Its `shadow/README.md` covers the server and the settings.

## Moving the games to a new server

The game library (`/books/files/`, ~200 GB) moves over gradually instead of in one copy:

1. **Server A** (has the games): `sudo bash scripts/game-assets/server-a.sh`. It finds the games folder (the one holding `k12learning/`, or `ROOT=/path`) and serves it on port 8090.
2. **Server B** (runs Shadow), from the Shadow folder: `sudo bash scripts/game-assets/server-b.sh <server A IP>`, then restart Shadow.

Server B serves the games it already has from `public/books/files`; anything missing is streamed from server A and saved as it's played, and a background crawl (`scripts/game-assets-mirror.mjs`) pulls the rest. Progress: `curl -s 127.0.0.1:8090/__mirror/status` on server B. Once the crawl is done, server A can go.

## Roblox

Roblox (roblox.com and its subdomains) goes through STomp instead of Scramjet: see `src/server/stomp.mjs` and `SHADOW_STOMP*` in `OBFUSCATION.md`. Everything goes to the same Wisp server as other sites' traffic; a game's WebTransport has a connection of its own to it (see Performance). There is no separate UDP port.

`shadow://roblox` lists games, searches them, and plays them in Roblox's own web player (`play.roblox.com`). Signing in happens on roblox.com's login page in a Shadow tab; the session stays in that browser. **Play** on a roblox.com game page opens the same player. The player needs a browser with `Document-Isolation-Policy` (Chrome or Edge 137+).

The launcher's pictures, the player's engine (25 MB) and large game files come straight from Roblox's CDN (`rbxcdn.com`) into the browser's cache, and through Shadow only where a host is blocked (`public/assets/js/direct-cdn.js`). Once someone is signed in, the launcher downloads it ahead of the first **Play**.

### Performance

- **Compiled code that lasts.** Chrome compiles WebAssembly roughly at first and properly while it runs. It keeps the good code for the next visit only if the file came from an address, and Roblox's loader hands it over in a way that loses it: every launch started over. Shadow has the same, unmodified engine compiled by a small worker instead (`src/server/roblox-engine.mjs`, `public/assets/js/stomp-guest.js`), so from the second launch it starts with the good code.
- **Main loop.** The engine means to run it up to 1,000 times a second, but its waits round down to none: 10,000 times, a whole core. Shadow puts the waits back, which leaves that core to the engine's own threads.
- **No frame limit.** Roblox's web player aims for 60 FPS on any display, and after two late frames holds the next second to 30, 20 or 15. Shadow starts the next frame as soon as the last one is done, whatever the display's refresh rate (`public/assets/js/game-perf.js`). It only waits while the graphics card still has two frames to do, and while the tab is hidden.
- **A connection and a thread of its own.** A game's live connection gets its own WebSocket to the Wisp server (`src/client/game-line.js`) and its own worker (`src/client/stomp-h3.js`), instead of a place in the ones every download uses, so other players keep moving while the map and skins load. What the game server sent goes into the engine before each frame.
- **Resolution.** Three modes: Quality (always full), Balanced (full on most screens) and Performance. The automatic adjustment lowers it in small steps, only while the graphics card is what's slow (`public/assets/js/roblox-player.js`). Shadows, lighting, textures and effects are the engine's own business; Shadow never turns them down.
- **roblox.com in its own process.** Browsing pages (charts, games, profiles and so on) can't freeze Shadow's interface. This needs Chrome or Edge 137+, and is off while extensions are installed or dark mode for every site is on, since both work inside the page. Login, account and payment pages are left as they were (`public/assets/js/roblox-isolate.js`).
- **Stats.** `Alt+I` shows FPS, 1% low, frame time, CPU and GPU time, draw calls, memory and what holds the game back (`public/assets/js/perf.js`). What the browser won't tell says "Not available", and estimates are marked.
- **Hardware simulator and tests.** Under Advanced in the same panel: run games as on slower hardware, and "Run test" compares this computer with that one in the open game or a fixed test scene (`public/assets/js/perf-lab.js`, `bench-scene.js`, `src/client/slow-network.js`). Processor, memory limit and loading speed are real limits; the graphics card's is an estimate, made with extra work. It's off again when Shadow reloads.

Shadow can't reach into the player or those pages, so its shortcuts, zoom, find and frame counting run there as injected code that reports back (`public/assets/js/stomp-guest.js`).

### Games not made for web

Settings has an at-your-own-risk switch, **Roblox games not made for web** (off by default, also on the launcher page). With it on, a join Roblox refuses for web is sent again as the desktop app's, and the game's WebTransport then goes over Wisp like any other (`src/client/roblox-join.js`). The server needs nothing extra and sees only encrypted traffic.

There is an optional fallback for when that connection fails: a Python process on the server that connects the way the desktop app does (`src/server/native-relay.mjs`, `vendor/rubikshead/`). The server handles that traffic decrypted, but never gets the account's cookies. It's used only if Python 3 with `aioquic` is installed (`pip install aioquic uvloop`; uvloop is optional):

| Variable | Default | What it does |
| --- | --- | --- |
| `PYTHON` | `python3` | The Python that has `aioquic` |
| `SHADOW_NATIVE_JOIN` | on | `off` turns the fallback off |
| `SHADOW_NATIVE_MAX` | `40` | Sessions at once; each is one Python process |
| `SHADOW_NATIVE_DEBUG` | off | `1` shows the bridge's log, which names game servers |

## Building
`npm install` builds `public/dist/` automatically (and `npm start` rebuilds it if it's missing). To rebuild by hand: `npm run build`.

`scripts/build.mjs` applies one in-memory patch to Sapphire while bundling so it understands Shadow's XOR URL codec — the comment at the top of that file explains what and why. `node_modules` is never modified.

`npm run dev` has dummy accounts on localhost, also when `.env` sets `SHADOW_ACCOUNT_ORIGIN` (`SHADOW_DEV_ACCOUNTS=off` uses the real account service instead): any username and password signs in, and **Link** / **Unlink** Discord on the account page turns Premium on and off. `/?premium` and `/?free` do both in one step. See `src/server/dev-accounts.mjs`.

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


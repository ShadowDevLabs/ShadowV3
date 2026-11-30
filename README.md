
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

## Invidious at /in/

Starting Shadow starts [Invidious](https://invidious.io) (with invidious-companion and Postgres) through Docker Compose, bound to localhost, and serves it at `/in/` on every domain Shadow answers for, so Caddy's on-demand TLS covers it too. Invidious can't run under a path itself, so Shadow rewrites its URLs on the way through. The Compose project and its generated secrets live in `data/invidious/`. Needs Docker with the compose plugin; `SHADOW_INVIDIOUS_URL` uses an Invidious that's already running instead, and `SHADOW_INVIDIOUS=off` turns it off. Details in `src/server/invidious.mjs`.

## Accounts and Discord ad removal

Accounts use a shared SQLite database on the Shadow host. Use Node 24.7+ for this feature. All mirror hostnames and login endpoints must route to the same deployment and persistent local volume. Each mirror gets its own 30-day, host-only HTTPS session. The account page can revoke sessions on every mirror. Guests and regular accounts load the partner script. A linked account skips it when Discord confirms an active server boost or one of the configured premium roles. The server rechecks membership on use after five minutes. Discord outages deny expired benefits and retry on use after 30 seconds.

Example server environment (replace the example hostnames and IDs):

```dotenv
SHADOW_ACCOUNT_ORIGIN=https://accounts.example.org
SHADOW_ACCOUNT_MIRRORS=https://mirror-one.example.org,https://mirror-two.example.net
SHADOW_ACCOUNT_PORT=8443
SHADOW_ACCOUNT_DB=/var/lib/shadow/accounts/shadow.sqlite
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
DISCORD_BOT_TOKEN=
DISCORD_GUILD_ID=
DISCORD_PREMIUM_ROLE_IDS=111111111111111111,222222222222222222
```

1. Give the Shadow service user a private, writable database directory. Keep it on persistent storage. Use SQLite's online backup API or stop all workers before copying the database and its WAL files.
2. Add the login hostname and each mirror's fallback HTTPS port to Caddy. Preserve the incoming Host header including the port. For example, with Shadow on port 8080:

   ```caddyfile
   accounts.example.org, mirror-one.example.org:8443, mirror-two.example.net:8443 {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   Keep the existing mirror sites on 443. Open TCP 8443 (or your configured port) through the firewall and any CDN. Use a fresh dedicated login origin and fallback origins that have never served the proxy service worker. Keep HTTPS end to end up to your trusted reverse proxy.
3. Install the application’s bot in the configured Discord server. It needs access to look up guild members. Set the app ID, client secret, bot token, guild ID, and any premium role IDs in the server environment. Boost status comes from the guild member’s boost timestamp. Only the identify scope is requested from users.
4. Register the exact OAuth redirect for the primary origin and each fallback origin in the Discord Developer Portal, for example `https://accounts.example.org/discord/callback` and `https://mirror-one.example.org:8443/discord/callback`. Restart Shadow after changing configuration. Existing links keep working across all mirrors even when OAuth was completed on another mirror.
5. Open **Settings → Manage Shadow account**. The browser checks the dedicated login domain and automatically selects the current mirror's login port if the check fails. **Use mirror login** opens it directly. Enter credentials or create an account, link Discord, then choose **Continue** to sign in to the original mirror.

Passwords use Argon2id with a random 128-bit salt per account, 64 MiB of memory and three passes. Account management uses a separate browser origin. The proxy mirror receives only an ad-entitlement session through a short-lived, single-use exchange. Discord user access and refresh tokens are never persisted.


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


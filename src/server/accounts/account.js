const el = (id) => document.getElementById(id);
// Some browsers disable web storage inside cross-site frames.
let tabState;
try {
  tabState = window.sessionStorage;
  tabState.getItem("session");
} catch {
  const memory = new Map();
  tabState = {
    getItem: (key) => memory.get(key),
    setItem: (key, value) => memory.set(key, value),
    removeItem: (key) => memory.delete(key),
  };
}
const params = new URLSearchParams(location.search);
const callback = location.pathname === "/discord/callback";
if (!callback) {
  if (params.has("mirror"))
    tabState.setItem("return", JSON.stringify(Object.fromEntries(params)));
  else tabState.removeItem("return");
}
if (callback || params.get("tab") !== "1") history.replaceState(null, "", "/");
const target = JSON.parse(tabState.getItem("return") || "null");
const embedded = target?.tab === "1" && window.parent !== window;
// A mirror's hidden auto sign-in frame (account-connect.js): connect if signed in, else say so.
const silent = embedded && target?.silent === "1";

// The mirror's theme: its name (a class in themes.css) and its colours, which also cover custom
// themes. Remembered here so a direct visit keeps the last one.
function applyTheme(t) {
  if (!t || typeof t !== "object") return;
  const root = document.documentElement;
  if (typeof t.name === "string" && /^[a-z0-9-]{1,40}$/i.test(t.name)) root.className = t.name === "default" ? "" : t.name;
  for (const [key, value] of Object.entries(t.vars || {}))
    if (/^--[a-z-]{1,30}$/.test(key) && typeof value === "string" && value.length < 300 && !/url\s*\(|expression|[;{}<>\\@]/i.test(value))
      root.style.setProperty(key, value);
  try {
    localStorage.setItem("shadow-theme", JSON.stringify(t));
  } catch {}
}
try {
  applyTheme(JSON.parse(target?.theme || localStorage.getItem("shadow-theme") || "null"));
} catch {}
const send = (type, extra = {}) =>
  window.parent.postMessage({ type, ...extra }, target.mirror);
let connecting = false;
async function connectMirror() {
  if (!embedded || connecting) return;
  connecting = true;
  try {
    send("mirror-challenge");
  } catch (err) {
    connecting = false;
    el("message").textContent = err.message;
  }
}
if (embedded) {
  send("account-ready");
  window.addEventListener("message", (e) => {
    if (e.source !== parent || e.origin !== target.mirror) return;
    if (e.data?.type === "challenge-ready")
      run(async () => {
        const { url } = await post("/grant", {
          mirror: target.mirror,
          challenge: e.data.challenge,
        });
        send("mirror-grant", { url });
      });
    if (e.data?.type === "mirror-connected")
      el("mirror").textContent =
        "Signed in on " + new URL(target.mirror).hostname;
    if (e.data?.type === "theme") applyTheme(e.data.theme);
    if (e.data?.type === "account-error")
      el("message").textContent = e.data.message;
    if (e.data?.type === "discord-result")
      run(async () => {
        if (e.data.result.error) throw Error("Discord linking was canceled.");
        display(await post("/discord/finish", e.data.result));
        changed();
      });
  });
}
let register = false;
async function post(path, data = {}, allowGuest = false) {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (tabState.getItem("session") || ""),
    },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      signedOut();
      if (allowGuest) return null;
    }
    throw Object.assign(Error(result.error || "Request failed."), {
      status: response.status,
    });
  }
  return result;
}
// Tell the Shadow tab (choose.js) that perks may have changed, so ads etc. update without a reload.
const changed = () => embedded && send("account-changed");

const perkNames = {
  noAds: "Ad-free",
  roblox: "Roblox",
  ai: "Shadow AI",
  aiBoost: "AI Booster plan",
  aiPlus: "AI Plus plan",
  aiPremium: "AI Premium plan",
  video: "Invidious",
};
let lastPerks = "";
let userName = "";
function display(status) {
  // Another page of this site sent them here to sign in: back there once it's done.
  const next = params.get("next");
  if (!embedded && next && /^\/?[a-z]+(\/[\w-]+)*$/.test(next)) return location.replace("/" + next.replace(/^\//, ""));
  el("resumeSession").hidden = true;
  if (status.name) userName = status.name;
  el("title").textContent = userName ? "Hey, " + userName : "My Account";
  el("subtitle").textContent = status.admin
    ? "Shadow administrator"
    : status.linked
      ? "Perks follow your Discord roles."
      : "Link Discord to unlock your role perks.";
  el("avatar").replaceChildren(
    userName
      ? userName[0]
      : Object.assign(new Image(), { src: "/brand.png", alt: "" }),
  );
  el("credentials").hidden = true;
  el("member").hidden = false;
  const perks = Object.keys(perkNames).filter((key) => status.permissions[key]);
  const missing = status.upgrade ? status.missing : [];
  const key = perks.join() + "|" + missing.join();
  if (key !== lastPerks) {
    // Only re-render (and re-animate) when something actually changed.
    if (lastPerks) changed();
    lastPerks = key;
    el("benefit").replaceChildren(
      ...(perks.length ? perks.map((p) => make("li", null, perkNames[p])) : [make("li", null, "Standard access")]),
    );
    // What Shadow Premium would add.
    el("missing").replaceChildren(...missing.map((text) => make("li", null, text)));
    el("without").hidden = !missing.length;
  }
  el("upgrade").onclick = () => (embedded ? send("open-premium") : location.assign(status.upgrade));
  showGames(status);
  el("discord-status").textContent = status.linked
    ? "Connected · roles sync automatically"
    : status.discordEnabled
      ? "Connect to sync your server roles"
      : "Linking is unavailable";
  document.querySelector(".discord").classList.toggle("linked", status.linked);
  if (embedded) connectMirror();
  // The popup opened by the gate: signed in here, so one click (a top-level interaction) and back.
  if (activating) showGate("activated");
  // The dashboard lives on the mirror (shadow://admin), so it needs the Shadow window around this page.
  el("openAdmin").hidden = !status.admin || !embedded;
  el("link").hidden = status.linked || !status.discordEnabled;
  el("unlink").hidden = !status.linked;
  el("continue").hidden = embedded || !target;
  if (target)
    el("continue").textContent = "Continue to " + new URL(target.mirror).host;
}
function signedOut(message = "") {
  el("resumeSession").hidden = true;
  tabState.removeItem("session");
  connecting = false;
  lastPerks = userName = "";
  register = false;
  el("mirror").textContent = "";
  el("title").textContent = "Welcome back";
  el("subtitle").textContent =
    "Sign in to sync your perks across every mirror.";
  el("avatar").replaceChildren(
    Object.assign(new Image(), { src: "/brand.png", alt: "" }),
  );
  el("submit").textContent = "Sign in";
  el("mode").textContent = "Create an account";
  el("password").autocomplete = "current-password";
  el("member").hidden = true;
  el("credentials").hidden = false;
  el("message").textContent = message;
}
async function run(action) {
  el("message").textContent = "";
  try {
    await action();
  } catch (err) {
    el("message").textContent = err.message;
  }
}
// Roles can change in Discord (or in the admin panel) while this page is open: keep perks current.
async function refresh() {
  // The session can live in the central cookie alone, so don't require one in tab storage.
  if (document.hidden || el("member").hidden) return;
  try {
    display(await post("/status"));
  } catch {}
}
setInterval(refresh, 60_000);
document.addEventListener("visibilitychange", refresh);

const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const playtime = (seconds) => {
  const m = Math.round(seconds / 60);
  return m < 60 ? m + " min" : (m / 60).toFixed(m < 600 ? 1 : 0).replace(/\.0$/, "") + " hr";
};
/** Most-played games and favourites, from what the games library and game tabs report. */
function showGames(status) {
  const top = status.topGames || [];
  const favorites = status.favorites || [];
  el("games").hidden = !top.length && !favorites.length;
  if (el("games").hidden) return;
  const best = top[0];
  // How long each was played, as a bar next to the top one.
  const bar = (g) => {
    const node = make("span", "bar");
    node.style.setProperty("--share", Math.max(3, (g.seconds / (best.seconds || 1)) * 100) + "%");
    return node;
  };
  const words = make("div", "top-words");
  if (best) words.append(make("span", "top-label", "Most played"), make("strong", null, best.label || best.game));
  el("topGame").replaceChildren(
    ...(best ? [words, make("span", "top-stat", playtime(best.seconds) + " · " + best.plays + (best.plays === 1 ? " play" : " plays")), bar(best)] : []),
  );
  el("gameList").replaceChildren(
    ...top.slice(1).map((g) => {
      const li = make("li");
      li.append(make("span", "game-name", g.label || g.game), make("span", "top-stat", playtime(g.seconds)), bar(g));
      return li;
    }),
  );
  const totals = status.gameTotals || {};
  el("gameStats").replaceChildren(
    ...[
      [playtime(totals.seconds || 0), "played"],
      [totals.games || 0, totals.games === 1 ? "game" : "games"],
      [favorites.length, favorites.length === 1 ? "favorite" : "favorites"],
    ].map(([value, name]) => {
      const stat = make("div");
      stat.append(make("dt", null, name), make("dd", null, value));
      return stat;
    }),
  );
}
// Click: a Shadow tab. Shift-click: the dashboard takes the whole window.
el("openAdmin").onclick = (e) => send("open-admin", { fullscreen: e.shiftKey });
/* ---- sign in / out, Discord ---- */
el("mode").onclick = () => {
  register = !register;
  el("title").textContent = register ? "Create an account" : "Welcome back";
  el("subtitle").textContent = register
    ? "One account, every Shadow mirror."
    : "Sign in to sync your perks across every mirror.";
  el("submit").textContent = register ? "Create account" : "Sign in";
  el("mode").textContent = register
    ? "Use an existing account"
    : "Create an account";
  el("password").autocomplete = register ? "new-password" : "current-password";
  el("message").textContent = register
    ? "Use at least 8 characters for your password."
    : "";
};
el("credentials").onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    if (el("submit").disabled) return;
    el("mode").disabled = el("submit").disabled = true;
    try {
      const data = {
        name: el("name").value,
        password: el("password").value,
      };
      if (register) {
        el("message").textContent = "Checking signup…";
        const profile = await import("/signup-profile.js").then((m) => m.collectProfile()).catch(() => undefined);
        const challenge = await post("/signup-challenge", { name: data.name, profile });
        if (challenge.enabled) {
          const { complete } = await import("/signup-check.js");
          data.proof = await complete(challenge, el("signupCheck"));
        }
      }
      const result = await post(register ? "/register" : "/login", data);
      el("message").textContent = "";
      tabState.setItem("session", result.session);
      el("password").value = "";
      display(await post("/status"));
    } finally {
      el("mode").disabled = el("submit").disabled = false;
    }
  });
};
el("continue").onclick = () =>
  run(async () => location.replace((await post("/grant", target)).url));
el("link").onclick = () =>
  run(async () => {
    const { url } = await post("/discord/start", { tab: embedded });
    if (embedded) send("discord-open", { url });
    else location.assign(url);
  });
el("unlink").onclick = () =>
  run(async () => {
    await post("/discord/unlink");
    display(await post("/status"));
    changed();
  });
el("logout").onclick = () =>
  run(async () => {
    await post("/logout");
    signedOut("Signed out on all mirrors.");
    changed();
  });
// A central cookie can exist in a first-party tab but be withheld in this frame.
// Ask for access on a real click when the browser requires user activation.
async function restoreCentralSession() {
  const resume = el("resumeSession");
  resume.disabled = true;
  try {
    await document.requestStorageAccess();
  } catch {
    // Usually: this site was never used in its own window, so the browser won't share its login
    // with an embedded copy. Opening it once (a popup) and clicking there fixes that.
    if (silent) return send("silent-signed-out");
    showGate("open");
    return;
  } finally {
    resume.disabled = false;
  }
  hideGate();
  const status = await post("/status", {}, true);
  if (status) display(status);
  else signedOut("Sign in to continue on this mirror.");
}

// ---- storage-access gate
// The login site sends Cross-Origin-Opener-Policy, so the popup and this frame can't talk; the
// person just clicks through both.
const activating = !embedded && params.has("activate");
let popup = null;
function showGate(stage, note = "") {
  const host = location.host;
  el("gate").hidden = false;
  if (stage === "open") {
    el("gateTitle").textContent = "One quick step";
    el("gateText").textContent = note || `Your browser only shares your Shadow login with this page after you've opened ${host} in its own window once.`;
    el("gateButton").textContent = `Click here to open ${host}`;
    el("gateButton").onclick = () => {
      popup = window.open(location.origin + "/?activate=1", "shadow-login", "popup,width=460,height=680");
      showGate("waiting");
    };
  } else if (stage === "waiting") {
    el("gateTitle").textContent = "Finish in the new window";
    el("gateText").textContent = "Sign in there if it asks and click Continue in that window, then come back and click below. No window? Allow pop-ups for this site.";
    el("gateButton").textContent = "Continue";
    el("gateButton").onclick = () => run(restoreCentralSession);
  } else if (stage === "ready") {
    el("gateTitle").textContent = "Almost done";
    el("gateText").textContent = "Click Continue to use your Shadow account here.";
    el("gateButton").textContent = "Continue";
    el("gateButton").onclick = () => run(restoreCentralSession);
  } else if (stage === "activated") {
    el("gateTitle").textContent = "You're all set";
    el("gateText").textContent = "Click Continue, then click Continue again back in Shadow.";
    el("gateButton").textContent = "Continue";
    el("gateSkip").hidden = true;
    el("gateButton").onclick = () => {
      try {
        window.opener.postMessage({ type: "shadow-activated" }, location.origin);
      } catch {}
      window.close();
      el("gateText").textContent = "Done. You can close this window and go back to Shadow.";
    };
  }
  el("gateButton").focus();
}
function hideGate() {
  el("gate").hidden = true;
}
el("gateSkip").onclick = () => {
  hideGate();
  signedOut("Sign in to continue on this mirror.");
};
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || !popup || e.source !== popup || e.data?.type !== "shadow-activated") return;
  popup = null;
  showGate("ready");
});
el("resumeSession").onclick = () => run(restoreCentralSession);

// Silent mode can't ask for anything: use the central cookie if the browser already allows it.
async function silentSignIn() {
  try {
    if (document.hasStorageAccess && !(await document.hasStorageAccess())) {
      const permission = await navigator.permissions?.query({ name: "storage-access" }).catch(() => null);
      if (permission?.state === "granted") {
        await document.requestStorageAccess();
        const status = await post("/status", {}, true);
        if (status) return display(status);
      }
    }
  } catch {}
  send("silent-signed-out");
}

async function offerCentralSession() {
  if (!embedded || target.central !== "1" || !document.requestStorageAccess ||
      !document.hasStorageAccess || await document.hasStorageAccess()) return;
  let permission;
  try {
    permission = await navigator.permissions.query({ name: "storage-access" });
  } catch {
    // Some browsers implement the storage API without a permission query.
  }
  if (permission?.state === "denied") return;
  if (permission?.state === "granted") return restoreCentralSession();
  el("credentials").hidden = true;
  el("resumeSession").hidden = false;
  el("subtitle").textContent = "Continue to use your Shadow account on this mirror.";
}
run(async () => {
  const status = await post("/status", {}, true);
  if (!status) return silent ? silentSignIn() : offerCentralSession();
  display(status);
  if (callback) {
    if (params.has("error")) throw Error("Discord linking was canceled.");
    display(await post("/discord/finish", Object.fromEntries(params)));
    changed();
  }
});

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
  video: "Invidious",
  aiPlus: "AI+ limits",
};
let lastPerks = "";
let userName = "";
function display(status) {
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
  const key = perks.join();
  if (key !== lastPerks) {
    // Only re-render (and re-animate) when something actually changed.
    if (lastPerks) changed();
    lastPerks = key;
    el("benefit").replaceChildren(
      ...(perks.length
        ? perks.map((p, i) => {
            const tag = make("span", null, perkNames[p]);
            tag.style.animationDelay = i * 40 + "ms";
            return tag;
          })
        : [make("span", "none", "Standard access")]),
    );
  }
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
  el("adminToggle").hidden = !status.admin;
  // The dashboard lives on the mirror (shadow://admin), so it needs the Shadow window around this page.
  el("openAdmin").hidden = !status.admin || !embedded;
  if (!status.admin) resetAdmin();
  el("link").hidden = status.linked || !status.discordEnabled;
  el("unlink").hidden = !status.linked;
  el("continue").hidden = embedded || !target;
  if (target)
    el("continue").textContent = "Continue to " + new URL(target.mirror).host;
}
function signedOut(message = "") {
  el("resumeSession").hidden = true;
  tabState.removeItem("session");
  resetAdmin();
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

/* ---- Admin: pick a role, then switch the perks it unlocks ----
   The server stores rules per feature (feature -> groups); this edits the same data from the role's
   side. Each switch saves at once, one request at a time, guarded by that feature's revision. */
const builtins = [
  { id: "public", name: "Everyone", color: null },
  { id: "boost", name: "Server boosters", color: "#f47fff" },
];
let model = null; // { guild, roles, features, rules }
let current = null; // selected group id
let shown = []; // groups in the open list
let active = -1; // keyboard highlight
let queue = Promise.resolve(); // serialises saves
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
  el("topGame").replaceChildren(
    ...(best
      ? [
          make("span", "top-label", "Top game"),
          make("strong", null, best.label || best.game),
          make("span", "top-stat", playtime(best.seconds) + " · " + best.plays + (best.plays === 1 ? " play" : " plays")),
        ]
      : []),
  );
  el("gameList").replaceChildren(
    ...top.slice(1).map((g) => {
      const li = make("li");
      li.append(make("span", null, g.label || g.game), make("span", "top-stat", playtime(g.seconds)));
      return li;
    }),
  );
  const totals = status.gameTotals || {};
  el("gameMeta").textContent = [
    totals.games ? totals.games + (totals.games === 1 ? " game played" : " games played") : "",
    favorites.length ? favorites.length + (favorites.length === 1 ? " favorite" : " favorites") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
const svg = (d, cls) => {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  if (cls) s.setAttribute("class", cls);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  s.append(path);
  return s;
};
const allGroups = () => [...builtins, ...model.roles];
const group = (id) => allGroups().find((g) => g.id === id);
// Colourless roles (and Everyone) borrow the theme accent so switches stay visible.
const tint = (g) => g?.color || "var(--accent)";
const has = (feature, id) => model.rules[feature].groups.includes(id);
const granted = (id) =>
  Object.keys(model.features).filter((f) => has(f, id)).length;
function adminMessage(text, error = false) {
  el("adminStatus").textContent = text;
  el("adminStatus").classList.toggle("error", error);
}
function dot(g) {
  const d = make("span", "role-dot");
  if (g.color || g.id === "public") d.style.setProperty("--c", tint(g));
  return d;
}
function count(g) {
  const n = granted(g.id);
  const c = make("span", "role-count" + (n ? " on" : ""), String(n));
  c.style.setProperty("--c", tint(g));
  c.title = n + " of " + Object.keys(model.features).length + " perks";
  return c;
}
function renderPick() {
  const g = group(current);
  el("editor").style.setProperty("--role", tint(g));
  el("rolePick").replaceChildren(
    dot(g),
    make("span", "role-name", g.name),
    count(g),
    svg("M4 6l4 4 4-4", "chev"),
  );
}
function renderList() {
  const q = el("roleSearch").value.trim().toLowerCase();
  shown = allGroups().filter((g) => g.name.toLowerCase().includes(q));
  active = Math.max(
    0,
    shown.findIndex((g) => g.id === current),
  );
  const items = shown.map((g, i) => {
    const li = make("li");
    li.id = "role-" + g.id;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(g.id === current));
    if (g.color) li.style.setProperty("--c", g.color);
    if (i && builtins.includes(shown[i - 1]) && !builtins.includes(g))
      li.dataset.sep = "";
    li.append(dot(g), make("span", "role-name", g.name), count(g));
    if (!builtins.includes(g)) li.title = g.id;
    li.onpointerdown = (e) => e.preventDefault(); // keep focus in the search box
    li.onclick = () => choose(g.id);
    return li;
  });
  if (!items.length) items.push(make("li", "empty", "No roles match"));
  el("roleList").replaceChildren(...items);
  highlight();
}
function highlight() {
  [...el("roleList").children].forEach((li, i) =>
    li.classList.toggle("active", i === active),
  );
  const li = el("roleList").children[active];
  if (li && shown[active]) {
    el("roleSearch").setAttribute("aria-activedescendant", li.id);
    li.scrollIntoView({ block: "nearest" });
  }
}
function openPop() {
  el("rolePop").hidden = false;
  el("rolePick").setAttribute("aria-expanded", "true");
  el("roleSearch").value = "";
  renderList();
  el("roleSearch").focus();
}
function closePop(refocus) {
  if (el("rolePop").hidden) return;
  el("rolePop").hidden = true;
  el("rolePick").setAttribute("aria-expanded", "false");
  if (refocus) el("rolePick").focus();
}
function choose(id) {
  current = id;
  closePop(true);
  renderPick();
  renderFeatures();
}
function renderFeatures() {
  const rows = Object.entries(model.features).map(([feature, name]) => {
    const row = make("label", "perk");
    const box = make("input");
    box.type = "checkbox";
    box.checked = has(feature, current);
    row.append(box, make("span", "switch"), make("span", "perk-name", name));
    // Already everyone's: say so, so a role toggle that changes nothing isn't confusing.
    if (current !== "public" && has(feature, "public"))
      row.append(make("span", "perk-tag", "Everyone"));
    box.onchange = () => save(feature, box.checked, row, box);
    return row;
  });
  el("features").replaceChildren(...rows);
}
function save(feature, on, row, box) {
  const id = current;
  row.classList.add("saving");
  queue = queue.then(async () => {
    try {
      const groups = new Set(model.rules[feature].groups);
      on ? groups.add(id) : groups.delete(id);
      model.rules = await post("/admin/save", {
        feature,
        groups: [...groups],
        revision: model.rules[feature].revision,
      });
      adminMessage("");
      row.classList.remove("saved");
      void row.offsetWidth; // restart the flash
      row.classList.add("saved");
    } catch (err) {
      box.checked = !on;
      if (err.status === 409) {
        await loadRoles().catch(() => {});
        adminMessage("Another admin changed this. Reloaded, try again.", true);
      } else adminMessage(err.message, true);
    } finally {
      row.classList.remove("saving");
      if (model) {
        renderPick();
        if (id === "public") renderFeatures(); // the "Everyone" tags change
      }
    }
  });
  // Once the burst of toggles settles, refresh this account's own perks.
  const mine = queue;
  queue.then(() => mine === queue && refresh());
}
async function loadRoles() {
  el("reloadRoles").classList.add("spin");
  el("reloadRoles").disabled = true;
  try {
    model = await post("/admin/roles");
    el("reloadRoles").title = "Reload roles · server " + model.guild;
    if (!current || !group(current)) current = model.roles[0]?.id || "public";
    renderPick();
    renderFeatures();
    el("editor").hidden = false;
  } finally {
    el("reloadRoles").classList.remove("spin");
    el("reloadRoles").disabled = false;
  }
}
async function runAdmin(action) {
  adminMessage("");
  try {
    await action();
  } catch (err) {
    adminMessage(err.message, true);
  }
}
function setAdmin(open) {
  el("main").classList.toggle("admin-open", open);
  el("adminToggle").setAttribute("aria-expanded", String(open));
  el("admin").inert = !open;
  if (!open) closePop();
  if (open && !model) runAdmin(loadRoles);
}
function resetAdmin() {
  setAdmin(false);
  model = current = null;
  el("editor").hidden = true;
  el("features").replaceChildren();
  el("rolePick").replaceChildren();
  adminMessage("");
}
// Click: a Shadow tab. Shift-click: the dashboard takes the whole window.
el("openAdmin").onclick = (e) => send("open-admin", { fullscreen: e.shiftKey });
el("adminToggle").onclick = () =>
  setAdmin(!el("main").classList.contains("admin-open"));
el("closeAdmin").onclick = () => {
  setAdmin(false);
  el("adminToggle").focus();
};
el("reloadRoles").onclick = () => runAdmin(loadRoles);
el("rolePick").onclick = () =>
  el("rolePop").hidden ? openPop() : closePop(true);
el("rolePick").onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    openPop();
  }
};
el("roleSearch").oninput = renderList;
el("roleSearch").onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!shown.length) return;
    active =
      (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
    highlight();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (shown[active]) choose(shown[active].id);
  } else if (e.key === "Escape") {
    e.preventDefault();
    closePop(true);
  } else if (e.key === "Tab") closePop();
};
document.addEventListener("pointerdown", (e) => {
  if (!el("picker").contains(e.target)) closePop();
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    el("rolePop").hidden &&
    el("main").classList.contains("admin-open")
  )
    el("closeAdmin").click();
});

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

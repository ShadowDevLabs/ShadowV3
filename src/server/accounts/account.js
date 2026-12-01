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
    tabState.setItem(
      "return",
      JSON.stringify(Object.fromEntries(params)),
    );
  else tabState.removeItem("return");
}
if (callback || params.get("tab") !== "1") history.replaceState(null, "", "/");
const target = JSON.parse(tabState.getItem("return") || "null");
const embedded = target?.tab === "1" && window.parent !== window;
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
    if (e.data?.type === "account-error")
      el("message").textContent = e.data.message;
    if (e.data?.type === "discord-result")
      run(async () => {
        if (e.data.result.error) throw Error("Discord linking was canceled.");
        display(await post("/discord/finish", e.data.result));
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
      tabState.removeItem("session");
      el("credentials").hidden = false;
      el("member").hidden = true;
      if (allowGuest) return null;
    }
    throw Error(result.error || "Request failed.");
  }
  return result;
}
function display(status) {
  el("title").textContent = "Your account";
  el("credentials").hidden = true;
  el("member").hidden = false;
  const perks = Object.entries({
    noAds: "Ad-free",
    roblox: "Roblox",
    ai: "Shadow AI",
    video: "Invidious",
  })
    .filter(([key]) => status.permissions[key])
    .map(([, label]) => label);
  el("benefit").replaceChildren(
    ...(perks.length ? perks : ["Standard access"]).map((name) => {
      const tag = document.createElement("span");
      tag.textContent = name;
      return tag;
    }),
  );
  el("discord-status").textContent = status.linked
    ? "Connected"
    : status.discordEnabled
      ? "Connect to sync your server roles."
      : "Discord linking is unavailable.";
  if (embedded) connectMirror();
  el("adminToggle").hidden = !status.admin;
  if (!status.admin) resetAdmin();
  el("link").hidden = status.linked || !status.discordEnabled;
  el("unlink").hidden = !status.linked;
  el("continue").hidden = embedded || !target;
  if (target)
    el("continue").textContent = "Continue to " + new URL(target.mirror).host;
}
async function run(action) {
  el("message").textContent = "";
  try {
    await action();
  } catch (err) {
    el("message").textContent = err.message;
  }
}
/* ---- Admin: pick a role, then tick the features it unlocks ----
   The server stores rules per feature (feature -> groups). This panel edits the same data from
   the other side and saves each changed feature with its own revision. */
const notes = {
  noAds: "Hides ads on every mirror",
  roblox: "Roblox web player",
  ai: "Shadow AI chat",
  video: "Invidious video",
};
const builtins = [
  { id: "public", name: "Everyone", hint: "Including guests", color: null },
  { id: "boost", name: "Server boosters", color: "#f47fff" },
];
let model = null; // { guild, roles, features, rules }
let draft = null; // feature -> Set of group ids, with unsaved edits
let current = null; // selected group id
let shown = []; // groups currently in the list
let active = -1; // keyboard highlight in the list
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
const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const allGroups = () => [...builtins, ...model.roles];
const group = (id) => allGroups().find((g) => g.id === id);
// Colourless roles (and "Everyone") borrow the theme accent so checkboxes stay visible.
const tint = (g) => g?.color || "var(--accent)";
const granted = (id) =>
  Object.keys(model.features).filter((f) => draft[f].has(id)).length;
const dirty = () =>
  Object.keys(model.features).filter((f) => {
    const saved = model.rules[f].groups;
    return (
      saved.length !== draft[f].size || saved.some((g) => !draft[f].has(g))
    );
  });
function adminMessage(text, error = false) {
  el("adminStatus").textContent = text;
  el("adminStatus").classList.toggle("error", error);
}
async function runAdmin(action) {
  adminMessage("");
  try {
    await action();
  } catch (err) {
    adminMessage(err.message, true);
  }
}
function syncDraft() {
  draft = Object.fromEntries(
    Object.entries(model.rules).map(([f, r]) => [f, new Set(r.groups)]),
  );
}
function dot(g) {
  const d = make("span", "role-dot");
  if (g.color || g.id === "public")
    d.style.setProperty("--c", g.color || "var(--accent)");
  return d;
}
function count(g) {
  const n = granted(g.id);
  const c = make("span", "role-count" + (n ? " on" : ""), String(n));
  c.style.setProperty("--c", tint(g));
  c.title = n + " of " + Object.keys(model.features).length + " features";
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
  const isPublic = current === "public";
  const rows = Object.entries(model.features).map(([f, name]) => {
    const row = make("label", "check-row");
    const box = make("input");
    box.type = "checkbox";
    box.checked = draft[f].has(current);
    const text = make("span", "check-text", name);
    const hint =
      !isPublic && draft[f].has("public")
        ? "Everyone already has this"
        : notes[f];
    if (hint) text.append(make("small", null, hint));
    const mark = () =>
      row.classList.toggle(
        "dirty",
        box.checked !== model.rules[f].groups.includes(current),
      );
    box.onchange = () => {
      draft[f][box.checked ? "add" : "delete"](current);
      mark();
      renderPick();
      // Toggling "Everyone" changes the hint on other roles' rows; this role's rows are fine.
      updateActions();
    };
    mark();
    const check = make("span", "check-box");
    check.append(svg("M3.5 8.5l3 3 6-7"));
    row.append(box, check, text);
    return row;
  });
  el("features").replaceChildren(...rows);
  updateActions();
}
function updateActions() {
  const n = dirty().length;
  el("saveRule").disabled = !n;
  el("discardRule").disabled = !n;
  el("saveRule").textContent = n
    ? "Save " + n + " change" + (n > 1 ? "s" : "")
    : "Saved";
}
async function loadRoles() {
  el("reloadRoles").classList.add("spin");
  el("reloadRoles").disabled = true;
  try {
    model = await post("/admin/roles");
    syncDraft();
    el("guild").textContent = "Shadow server · " + model.guild;
    if (!current || !group(current)) current = model.roles[0]?.id || "public";
    renderPick();
    renderFeatures();
    el("editor").hidden = false;
  } finally {
    el("reloadRoles").classList.remove("spin");
    el("reloadRoles").disabled = false;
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
  model = draft = current = null;
  el("editor").hidden = true;
  el("features").replaceChildren();
  el("rolePick").replaceChildren();
  adminMessage("");
}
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
el("discardRule").onclick = () => {
  syncDraft();
  renderPick();
  renderFeatures();
};
el("saveRule").onclick = () =>
  runAdmin(async () => {
    const changed = dirty();
    el("saveRule").disabled = true;
    try {
      // One request per feature, each guarded by that feature's revision.
      for (const feature of changed)
        model.rules = await post("/admin/save", {
          feature,
          groups: [...draft[feature]],
          revision: model.rules[feature].revision,
        });
    } finally {
      renderPick();
      renderFeatures();
    }
    adminMessage(
      "Saved " + changed.map((f) => model.features[f]).join(", ") + ".",
    );
    display(await post("/status"));
  });
el("mode").onclick = () => {
  register = !register;
  el("title").textContent = register ? "Create an account" : "Welcome back";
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
    el("submit").disabled = true;
    try {
      const result = await post(register ? "/register" : "/login", {
        name: el("name").value,
        password: el("password").value,
      });
      tabState.setItem("session", result.session);
      el("password").value = "";
      display(await post("/status"));
    } finally {
      el("submit").disabled = false;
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
  });
el("logout").onclick = () =>
  run(async () => {
    await post("/logout");
    resetAdmin();
    connecting = false;
    el("mirror").textContent = "";
    el("title").textContent = "Welcome back";
    register = false;
    el("submit").textContent = "Sign in";
    el("mode").textContent = "Create an account";
    el("password").autocomplete = "current-password";
    tabState.removeItem("session");
    el("member").hidden = true;
    el("credentials").hidden = false;
    el("message").textContent = "Signed out on all mirrors.";
  });
run(async () => {
  const status = await post("/status", {}, true);
  if (!status) return;
  display(status);
  if (callback) {
    if (params.has("error")) throw Error("Discord linking was canceled.");
    display(await post("/discord/finish", Object.fromEntries(params)));
  }
});

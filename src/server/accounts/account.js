const el = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const callback = location.pathname === "/discord/callback";
if (!callback) {
  if (params.has("mirror"))
    sessionStorage.setItem(
      "return",
      JSON.stringify(Object.fromEntries(params)),
    );
  else sessionStorage.removeItem("return");
}
if (callback || params.get("tab") !== "1") history.replaceState(null, "", "/");
const target = JSON.parse(sessionStorage.getItem("return") || "null");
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
async function post(path, data = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (sessionStorage.getItem("session") || ""),
    },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      sessionStorage.removeItem("session");
      el("credentials").hidden = false;
      el("member").hidden = true;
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
  el("admin").hidden = !status.admin;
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
let model;
function resetAdmin() {
  model = null;
  el("admin").open = false;
  el("editor").hidden = true;
  el("groups").replaceChildren();
}
function showGroups() {
  const rule = model.rules[el("feature").value];
  const options = [
    { id: "public", name: "Everyone (including guests)" },
    { id: "boost", name: "Active server boosters" },
    ...model.roles,
  ];
  const labels = options.map(({ id, name }) => {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = id;
    box.checked = rule.groups.includes(id);
    label.append(box, document.createTextNode(name));
    if (id !== "public" && id !== "boost") label.title = id;
    return label;
  });
  el("groups").replaceChildren(...labels);
}
el("loadRules").onclick = () =>
  run(async () => {
    model = await post("/admin/roles");
    el("guild").textContent = "Shadow server · " + model.guild;
    el("feature").replaceChildren(
      ...Object.entries(model.features).map(
        ([id, name]) => new Option(name, id),
      ),
    );
    showGroups();
    el("editor").hidden = false;
  });
el("feature").onchange = showGroups;
el("saveRule").onclick = () =>
  run(async () => {
    const feature = el("feature").value;
    const groups = [...el("groups").querySelectorAll("input:checked")].map(
      (box) => box.value,
    );
    model.rules = await post("/admin/save", {
      feature,
      groups,
      revision: model.rules[feature].revision,
    });
    display(await post("/status"));
    el("message").textContent =
      "Saved " + model.features[feature] + " permissions.";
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
    ? "Use at least 15 characters for your password."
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
      sessionStorage.setItem("session", result.session);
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
    sessionStorage.removeItem("session");
    el("member").hidden = true;
    el("credentials").hidden = false;
    el("message").textContent = "Signed out on all mirrors.";
  });
run(async () => {
  if (!sessionStorage.getItem("session")) {
    el("credentials").hidden = false;
    return;
  }
  display(await post("/status"));
  if (callback) {
    if (params.has("error")) throw Error("Discord linking was canceled.");
    display(await post("/discord/finish", Object.fromEntries(params)));
  }
});

// shadow://relay: add a home computer, choose which one to use, turn it on and off.
// Server: src/server/accounts/home.mjs. The shell's part: home-relay.js.
import { openAccount } from "/assets/js/shadow-account.js";
import { confirmRemoval, promptDialog } from "/assets/js/ui.js";

const API = "/v1/api/account/home";
const $ = (id) => document.getElementById(id);
const shell = (() => {
  try {
    return window.top?.tabs ?? null;
  } catch {
    return null;
  }
})();
const showing = (id, on) => ($(id).hidden = !on);

let state = null;
let setup = null; // {code, link, download, command} while a computer is being added
let busy = 0;

const ua = navigator.userAgent;
const system = /CrOS|Android|iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)
  ? "none" // the app can't run here
  : /Windows/.test(ua) ? "windows" : /Mac|Linux/.test(ua) ? "terminal" : "none";

async function call(path = "", body) {
  const res = await fetch(API + path, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw Object.assign(new Error(data?.error || "Shadow can't be reached. Try again in a minute."), { status: res.status });
  return data;
}

function problem(text = "") {
  $("relay-error").textContent = text;
  showing("relay-error", !!text);
}

/** Runs something the user asked for, then shows the new state and tells the shell. */
async function act(work) {
  busy++;
  problem();
  try {
    const next = await work();
    if (next?.computers) state = next;
    shell?.homeRelay?.refresh();
  } catch (err) {
    problem(err.message);
  } finally {
    busy--;
    render();
  }
}

function ago(at) {
  if (!at) return "Never connected";
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 2) return "Offline";
  if (minutes < 60) return `Offline, last seen ${minutes} min ago`;
  if (minutes < 2880) return `Offline, last seen ${Math.round(minutes / 60)} h ago`;
  return `Offline, last seen ${Math.round(minutes / 1440)} days ago`;
}

function row(c) {
  const el = document.createElement("div");
  el.className = "relay-row";
  const label = document.createElement("label");
  const pick = document.createElement("input");
  pick.type = "radio";
  pick.name = "computer";
  pick.checked = c.id === state.relay;
  pick.addEventListener("change", () => act(() => call("/set", { relay: c.id })));
  const text = document.createElement("span");
  text.className = "relay-text";
  const name = document.createElement("strong");
  name.textContent = c.name;
  const line = document.createElement("small");
  const dot = document.createElement("span");
  dot.className = "relay-dot" + (c.online ? " relay-up" : "");
  line.append(dot, c.online ? "Online" + (c.address ? ", " + c.address : "") : ago(c.seen));
  text.append(name, line);
  label.append(pick, text);
  const rename = document.createElement("button");
  rename.type = "button";
  rename.textContent = "Rename";
  rename.addEventListener("click", async () => {
    const next = await promptDialog("Rename computer", { label: "Name", value: c.name });
    if (next?.trim()) act(() => call("/rename", { id: c.id, name: next }));
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", async () => {
    if (await confirmRemoval(`Remove ${c.name}?`, "Shadow stops using this computer, and the app removes itself from it.", "Remove"))
      act(() => call("/remove", { id: c.id }));
  });
  el.append(label, rename, remove);
  return el;
}

let drawn = "";
function render() {
  if (!state) return;
  const usable = state.signedIn && (state.allowed || state.computers.length);
  showing("relay-gate", !usable);
  showing("relay-app", usable);
  if (!usable) {
    $("relay-gate-text").textContent = state.enabled === false ? "Home Relay isn't available on this mirror."
      : !state.signedIn ? "Sign in to your Shadow account first. Your computer is linked to it, so it works on every mirror."
      : "Your account can't use Home Relay right now.";
    showing("relay-sign-in", state.enabled !== false && !state.signedIn);
    return;
  }
  const chosen = state.computers.find((c) => c.id === state.relay);
  const some = state.computers.length > 0;
  showing("relay-power", some);
  showing("relay-list-section", some);
  showing("relay-strict-section", some);
  if (some) {
    $("relay-on").checked = state.on;
    $("relay-on").disabled = busy > 0 || !state.allowed;
    $("relay-strict").checked = state.strict;
    $("relay-strict").disabled = busy > 0;
    $("relay-power").classList.toggle("relay-live", state.on && state.ready);
    $("relay-state").textContent = !state.on ? "Off" : state.ready ? "On" : state.reachable ? "Computer offline" : "Relay unavailable";
    $("relay-detail").textContent = !state.allowed ? "Your account can't use Home Relay right now."
      : !state.on ? "You're browsing through Shadow's server."
      : state.ready ? `You're browsing through ${chosen?.name}.`
      : state.strict ? "Sites won't load until it's back."
      : `You're browsing through Shadow's server until ${state.reachable ? chosen?.name + " is" : "it's"} back.`;
  }
  // Rebuilt only when it changed, so a refresh doesn't take the focus off a button.
  const key = JSON.stringify([state.relay, state.computers.map((c) => [c.id, c.name, c.online, c.address, c.online ? 0 : ago(c.seen)])]);
  if (key !== drawn) {
    drawn = key;
    $("relay-list").replaceChildren(...state.computers.map(row));
  }
  showing("relay-setup", !!setup);
  showing("relay-add", !setup && state.allowed && state.computers.length < state.max);
  $("relay-add").disabled = busy > 0;
  if (setup) {
    showing("relay-windows", system === "windows");
    showing("relay-terminal", system === "terminal");
    $("relay-download").href = setup.download;
    $("relay-command").textContent = setup.command;
    $("relay-link").textContent = setup.link;
    $("relay-other-text").textContent = system === "none"
      ? "Open this link on the computer you want to use (Windows, Mac or Linux):"
      : "Setting up a different computer? Open this link there:";
    $("relay-waiting-text").textContent = setup.joined ? "Linked. Connecting…" : "Waiting for the computer. This page updates by itself.";
  }
}

async function refresh() {
  if (busy) return;
  try {
    const next = await call();
    if (busy) return;
    state = next;
  } catch (err) {
    if (err.status === 403 || err.status === 404) state = { enabled: false };
    else if (!state) return problem(err.message);
  }
  if (setup && state.signedIn) {
    const { state: step, relay } = await call("/added", { code: setup.code }).catch(() => ({}));
    if (step === "joined") {
      setup.joined = true;
      if (!state.computers.some((c) => c.id === relay)) state = await call().catch(() => state);
      if (state.computers.some((c) => c.id === relay && c.online)) {
        setup = null;
        shell?.homeRelay?.refresh();
      }
    } else if (step === "expired") setup = null;
  }
  render();
}

$("relay-add").addEventListener("click", () => act(async () => void (setup = await call("/add", {}))));
$("relay-on").addEventListener("change", (e) => act(() => call("/set", { on: e.target.checked })));
$("relay-strict").addEventListener("change", (e) => act(() => call("/set", { strict: e.target.checked })));
$("relay-sign-in").addEventListener("click", openAccount);
for (const button of document.querySelectorAll("[data-copy]"))
  button.addEventListener("click", async () => {
    const source = $(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = "Copy"), 1500);
    } catch {
      getSelection().selectAllChildren(source);
    }
  });

await refresh();
// First time here: go straight to setting one up.
if (state?.signedIn && state.allowed && !state.computers.length && !setup) $("relay-add").click();
setInterval(() => !document.hidden && refresh(), 3000);
document.addEventListener("visibilitychange", () => !document.hidden && refresh());
try {
  parent.updateOmni();
  parent.setTab();
} catch {}

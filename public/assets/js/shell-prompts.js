// The shell's own prompts, at most one per visit:
//   - What's new: once per release (WHATS_NEW), on the first load after it ships.
//   - Dusq survey: on the third load, once ("Play real Android games in your browser").
//   - Account banner (top right): for signed-out visitors from the second load, at most once a day,
//     and never again after three dismissals or a sign-up. Pages can also ask for a contextual one
//     through window.shadowPrompts.accountNudge("favorite" | "played", gameName).
// They sit under the ad partner's layers (z-index 10050–10060 vs. theirs at the top), never over an ad.
import { h, svgIcon } from "/assets/js/ui.js";
import { getAccount, openAccount } from "/assets/js/shadow-account.js";

const WHATS_NEW = "2026-12-accounts";
const STORE = "shadow-prompts";
const SESSION = "shadow-prompts-session";

const I = {
  account: "M234-276q51-39 114-61.5T480-360q69 0 132 22.5T726-276q35-41 54.5-93T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 59 19.5 111t54.5 93Zm246-164q-59 0-99.5-40.5T340-580q0-59 40.5-99.5T480-720q59 0 99.5 40.5T620-580q0 59-40.5 99.5T480-440Zm0 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z",
  close: "m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z",
  check: "M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z",
  ai: "M160-360q-50 0-85-35t-35-85q0-50 35-85t85-35v-80q0-33 23.5-56.5T240-760h120q0-50 35-85t85-35q50 0 85 35t35 85h120q33 0 56.5 23.5T800-680v80q50 0 85 35t35 85q0 50-35 85t-85 35v160q0 33-23.5 56.5T720-120H240q-33 0-56.5-23.5T160-200v-160Zm200-80q25 0 42.5-17.5T420-500q0-25-17.5-42.5T360-560q-25 0-42.5 17.5T300-500q0 25 17.5 42.5T360-440Zm240 0q25 0 42.5-17.5T660-500q0-25-17.5-42.5T600-560q-25 0-42.5 17.5T540-500q0 25 17.5 42.5T600-440ZM320-280h320v-80H320v80Zm-80 80h480v-480H240v480Zm240-240Z",
  extension: "M352-120H200q-33 0-56.5-23.5T120-200v-152q48 0 84-30.5t36-77.5q0-47-36-77.5T120-568v-152q0-33 23.5-56.5T200-800h160q0-42 29-71t71-29q42 0 71 29t29 71h160q33 0 56.5 23.5T800-720v160q42 0 71 29t29 71q0 42-29 71t-71 29v160q0 33-23.5 56.5T720-120H568q0-50-31.5-85T460-240q-45 0-76.5 35T352-120Z",
  bolt: "m422-232 207-248H469l29-227-185 267h139l-30 208ZM320-80l40-280H160l360-520h80l-40 320h240L400-80h-80Z",
  games: "M189-160q-60 0-102.5-43T42-307q0-9 1-18t3-18l84-336q14-54 57-87.5t98-33.5h390q55 0 98 33.5t57 87.5l84 336q2 9 3.5 18.5T919-306q0 61-43.5 103.5T771-160q-42 0-78-22t-54-60l-28-58q-5-10-15-15t-21-5H385q-11 0-21 5t-15 15l-28 58q-18 38-54 60t-78 22Zm91-280h80v-80h80v-80h-80v-80h-80v80h-80v80h80v80Zm380-40q17 0 28.5-11.5T700-520q0-17-11.5-28.5T660-560q-17 0-28.5 11.5T620-520q0 17 11.5 28.5T660-480Zm-80-120q17 0 28.5-11.5T620-640q0-17-11.5-28.5T580-680q-17 0-28.5 11.5T540-640q0 17 11.5 28.5T580-600Z",
};

// ------------------------------------------------------------------ state
function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) || {};
  } catch {
    return {};
  }
}
const state = load();
state.banner ??= { last: 0, dismissals: 0, done: false };
const save = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {}
};

// One count per visit: the version check's reload and reloads of this tab don't add another.
let session;
try {
  session = JSON.parse(sessionStorage.getItem(SESSION)) || null;
} catch {}
if (!session) {
  state.launches = (state.launches ?? 0) + 1;
  save();
  session = { launch: state.launches, shown: null };
}
const saveSession = () => {
  try {
    sessionStorage.setItem(SESSION, JSON.stringify(session));
  } catch {}
};
saveSession();

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loading = () => {
  const el = document.getElementById("loading-screen");
  return !!el && el.isConnected && getComputedStyle(el).display !== "none" && getComputedStyle(el).opacity !== "0";
};
const busy = () => loading() || !!document.querySelector(".shadow-dialog-wrap, .sp-wrap") || document.hidden;
async function whenFree(maxWait = 120_000) {
  const until = Date.now() + maxWait;
  while (busy()) {
    if (Date.now() > until) return false;
    await sleep(1500);
  }
  return true;
}

let css;
function styles() {
  css ??= new Promise((resolve) => {
    const link = h("link", { rel: "stylesheet", href: "/css/prompts.css" });
    link.onload = link.onerror = resolve;
    document.head.append(link);
  });
  return css;
}

function closeWith(el, done) {
  if (!el.isConnected || el.classList.contains("closing")) return;
  el.classList.add("closing");
  el.style.pointerEvents = "none";
  const finish = () => {
    el.remove();
    done?.();
  };
  if (reduced) return finish();
  el.addEventListener("animationend", (e) => e.target === el && finish(), { once: true });
  setTimeout(finish, 400);
}

// ------------------------------------------------------------------ sheets (modals)
function sheet(build, { onClose, label } = {}) {
  const previous = document.activeElement;
  const body = h("div", { class: "sp-sheet", role: "dialog", "aria-modal": "true", "aria-label": label });
  const wrap = h("div", { class: "sp-wrap" }, body);
  const close = (reason) => {
    removeEventListener("keydown", onKey, true);
    closeWith(wrap, () => previous?.focus?.());
    onClose?.(reason);
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close("escape");
    }
  };
  addEventListener("keydown", onKey, true);
  wrap.addEventListener("pointerdown", (e) => {
    if (e.target === wrap) close("backdrop");
  });
  body.append(h("button", { class: "close", type: "button", "aria-label": "Close", onclick: () => close("x") }, svgIcon(I.close)));
  build(body, close);
  document.body.append(wrap);
  requestAnimationFrame(() => body.querySelector("[data-autofocus]")?.focus?.() ?? body.querySelector("button:not(.close)")?.focus?.());
  return close;
}

export async function showWhatsNew() {
  await styles();
  const features = [
    [I.account, "Shadow Accounts", "Save favorite games, see your most played, sync settings across every Shadow link, and get Discord role perks."],
    [I.ai, "Shadow AI", "Ask anything, or about what's on your screen, right in a tab."],
    [I.extension, "Extension store", "Search the Chrome Web Store live and add extensions in a click."],
    [I.bolt, "Faster everything", "Quicker startup, and games open in their own tabs with clean addresses."],
    [I.games, "Roblox", "Playable right in Shadow.", true],
  ];
  sheet(
    (body, close) => {
      body.append(
        h("div", { class: "sp-kicker" }, "What's new"),
        h("h2", {}, "Shadow just got a lot better"),
        h(
          "ul",
          { class: "sp-features" },
          features.map(([icon, title, text, soon]) =>
            h("li", {}, h("div", { class: "icon" }, svgIcon(icon, 22)), h("div", {}, h("strong", {}, title, soon ? h("span", { class: "soon" }, "Coming soon") : null), h("span", {}, text))),
          ),
        ),
      );
      const footer = h("div", { class: "sp-footer" });
      getAccount().then((a) => {
        if (a.enabled && !a.signedIn)
          footer.prepend(h("button", { class: "sp-btn", type: "button", onclick: () => { close("account"); openAccount(); } }, "Make an account"));
      });
      footer.append(h("button", { class: "sp-btn primary", type: "button", "data-autofocus": "", onclick: () => close("done") }, "Let's go"));
      body.append(footer);
    },
    { label: "What's new in Shadow" },
  );
  state.whatsNew = WHATS_NEW;
  save();
}

// ------------------------------------------------------------------ Dusq survey
const GAMES = ["Roblox", "Brawl Stars", "Clash Royale", "Clash of Clans", "Subway Surfers", "Minecraft", "Free Fire", "Call of Duty Mobile", "PUBG Mobile", "Genshin Impact", "Among Us", "Stumble Guys", "Geometry Dash", "Pokémon GO", "TikTok", "Snapchat", "Instagram"];
const PRICES = [["free", "Free only"], ["2", "$2/mo"], ["5", "$5/mo"], ["10", "$10/mo"], ["15+", "$15+/mo"]];
const PAYMENTS = ["Card", "PayPal", "Apple / Google Pay", "Cash App", "Gift card", "A parent would pay"];

function deviceInfo() {
  return {
    mobile: !!navigator.userAgentData?.mobile || matchMedia("(pointer: coarse)").matches,
    touch: navigator.maxTouchPoints > 1,
    width: screen.width,
    height: screen.height,
    memory: navigator.deviceMemory,
    cores: navigator.hardwareConcurrency,
  };
}

function surveyId() {
  if (!state.dusqId) {
    state.dusqId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 20);
    save();
  }
  return state.dusqId;
}

export async function showDusq() {
  await styles();
  const a = { use: null, games: new Set(), other: "", price: null, payment: new Set(), contact: "" };
  let sent = false;
  const send = (partial) => {
    if (sent || !a.use) return;
    sent = true;
    const body = JSON.stringify({
      id: surveyId(),
      use: a.use,
      partial,
      games: [...a.games],
      other: a.other,
      price: a.price,
      payment: [...a.payment],
      contact: a.contact,
      device: deviceInfo(),
    });
    fetch("/v1/api/dusq", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  };

  sheet(
    (body, close) => {
      const dots = h("div", { class: "sp-dots" }, [0, 1, 2].map(() => h("i")));
      const stage = h("div");
      body.append(dots, stage);
      let step = 0;

      const show = (n, back = false) => {
        step = n;
        dots.style.display = n === 0 || n > 3 ? "none" : "";
        [...dots.children].forEach((d, i) => d.classList.toggle("on", i < n));
        const el = h("div", { class: "sp-step" });
        el.classList.toggle("back", back);
        steps[n](el);
        stage.replaceChildren(el);
        requestAnimationFrame(() => (el.querySelector("[data-autofocus]") ?? el.querySelector("button, input"))?.focus?.({ preventScroll: true }));
      };
      const footer = (el, { next = "Next", onNext, skip } = {}) => {
        const f = h("div", { class: "sp-footer" });
        if (step > 1) f.append(h("button", { class: "sp-btn", type: "button", onclick: () => show(step - 1, true) }, "Back"));
        f.append(h("span", { class: "spacer" }));
        const go = h("button", { class: "sp-btn primary", type: "button", onclick: onNext }, next);
        const sync = () => (go.textContent = skip?.() ? "Skip" : next);
        sync();
        f.append(go);
        el.append(f);
        return sync;
      };
      const chips = (items, selected, { single = false, onChange } = {}) => {
        const row = h("div", { class: "sp-chips", role: single ? "radiogroup" : "group" });
        for (const item of items) {
          const [value, text] = Array.isArray(item) ? item : [item, item];
          const on = single ? selected() === value : selected.has(value);
          const chip = h("button", { class: "sp-chip", type: "button", "aria-pressed": String(on) }, text);
          chip.classList.toggle("on", on);
          chip.onclick = () => {
            if (single) {
              row.querySelectorAll(".sp-chip").forEach((c) => c.classList.remove("on"));
              chip.classList.add("on");
            } else {
              const now = !selected.has(value);
              now ? selected.add(value) : selected.delete(value);
              chip.classList.toggle("on", now);
              chip.setAttribute("aria-pressed", String(now));
            }
            onChange?.(value);
          };
          row.append(chip);
        }
        return row;
      };

      const steps = [
        // 0. Would you use it?
        (el) => {
          el.append(
            h("div", { class: "sp-kicker" }, "Coming soon from Shadow"),
            h("h2", {}, "Play real Android games in your browser"),
            h("p", {}, "No install, no phone needed. Would you use it?"),
            h(
              "div",
              { class: "sp-choices" },
              [["yes", "🙌", "Yes, I'd use it"], ["maybe", "🤔", "Maybe"], ["no", "👋", "Not for me"]].map(([value, emoji, text]) =>
                h("button", {
                  class: "sp-choice",
                  type: "button",
                  onclick: (e) => {
                    a.use = value;
                    e.currentTarget.classList.add("on");
                    if (value === "no") {
                      send(false);
                      setTimeout(() => show(4), reduced ? 0 : 160);
                    } else setTimeout(() => show(1), reduced ? 0 : 160);
                  },
                }, h("span", { class: "emoji" }, emoji), text),
              ),
            ),
          );
        },
        // 1. Which games and apps?
        (el) => {
          el.append(h("h2", {}, "What would you play?"), h("p", {}, "Pick as many as you like."));
          let sync = () => {};
          el.append(chips(GAMES, a.games, { onChange: () => sync() }));
          const other = h("input", { class: "sp-input", type: "text", maxLength: 300, placeholder: "Anything else?", value: a.other });
          other.oninput = () => {
            a.other = other.value;
            sync();
          };
          other.onkeydown = (e) => e.key === "Enter" && show(2);
          el.append(other);
          sync = footer(el, { onNext: () => show(2), skip: () => !a.games.size && !a.other.trim() });
        },
        // 2. Would you pay, how much, how?
        (el) => {
          el.append(h("h2", {}, "Would you pay for it?"), h("p", {}, "No commitment, just helps us price it right."));
          const reveal = h("div");
          const showPayment = () => {
            if (!a.price || a.price === "free") return reveal.replaceChildren();
            if (reveal.childElementCount) return;
            reveal.replaceChildren(h("div", { class: "sp-reveal" }, h("span", { class: "sp-label" }, "How would you pay?"), chips(PAYMENTS, a.payment)));
          };
          el.append(chips(PRICES, () => a.price, { single: true, onChange: (v) => { a.price = v; showPayment(); sync(); } }), reveal);
          showPayment();
          const sync = footer(el, { onNext: () => show(3), skip: () => !a.price });
        },
        // 3. Early access?
        (el) => {
          el.append(h("h2", {}, "Want early access?"), h("p", {}, "Leave your email or Discord and we'll reach out when it's ready. Totally optional."));
          const input = h("input", { class: "sp-input", type: "text", maxLength: 120, autocomplete: "email", placeholder: "Email or Discord username", value: a.contact, "data-autofocus": "" });
          const finish = () => {
            a.contact = input.value.trim();
            send(false);
            show(4);
          };
          input.onkeydown = (e) => e.key === "Enter" && finish();
          el.append(input);
          const sync = footer(el, { next: "Finish", onNext: finish, skip: () => !input.value.trim() });
          input.oninput = sync;
        },
        // 4. Thanks
        (el) => {
          const reach = !!a.contact;
          el.append(
            h(
              "div",
              { class: "sp-thanks" },
              h("div", { class: "check" }, svgIcon(I.check, 28)),
              h("h2", {}, "Thanks!"),
              h("p", {}, reach ? "We'll reach out when it's ready." : a.use === "no" ? "Thanks for telling us." : "That really helps."),
            ),
            h("div", { class: "sp-footer", style: { justifyContent: "center" } }, h("button", { class: "sp-btn primary", type: "button", "data-autofocus": "", onclick: () => close("done") }, "Done")),
          );
          setTimeout(() => body.isConnected && step === 4 && close("done"), 6000);
        },
      ];
      show(0);
    },
    {
      label: "Dusq survey",
      // Closed partway: keep what they did answer.
      onClose: () => send(true),
    },
  );
  state.dusq = Date.now();
  save();
}

// ------------------------------------------------------------------ account banner
const ROTATION = [
  ["Save your favorite games", "A free Shadow account keeps your favorites and most-played games on every Shadow link."],
  ["Take Shadow everywhere", "Sign in once and your settings follow you to any Shadow link, on any computer."],
  ["Link Discord, get perks", "Connect Discord to a free Shadow account for role perks in the server and here."],
];
let bannerEl = null;
let nudged = false;

function banner(title, text) {
  if (bannerEl?.isConnected) return;
  const close = (reason) => {
    if (!bannerEl) return;
    closeWith(bannerEl);
    bannerEl = null;
    if (reason === "dismiss") state.banner.dismissals++;
    if (reason === "signup") state.banner.done = true;
    save();
  };
  bannerEl = h(
    "div",
    { class: "shadow-banner", role: "status" },
    h("div", { class: "badge" }, svgIcon(I.account, 20)),
    h(
      "div",
      {},
      h("strong", {}, title),
      h("p", {}, text),
      h("div", { class: "actions" },
        h("button", { class: "sp-btn primary", type: "button", onclick: () => { close("signup"); openAccount(); } }, "Sign up free"),
        h("button", { class: "sp-btn", type: "button", onclick: () => close("dismiss") }, "Not now"),
      ),
    ),
    h("button", { class: "close", type: "button", "aria-label": "Dismiss", onclick: () => close("dismiss") }, svgIcon(I.close, 16)),
  );
  // Under the top bar, whatever height it has.
  const bar = document.getElementById("header") ?? document.getElementById("tabs-container");
  bannerEl.style.top = Math.max(12, (bar?.getBoundingClientRect().bottom ?? 0) + 12) + "px";
  document.body.append(bannerEl);
  state.banner.last = Date.now();
  save();
  setTimeout(() => bannerEl?.isConnected && !bannerEl.matches(":hover, :focus-within") && closeWith(bannerEl), 20_000);
}

async function bannerAllowed() {
  if (state.banner.done || state.banner.dismissals >= 3) return false;
  const account = await getAccount();
  if (!account.enabled) return false;
  if (account.signedIn) {
    state.banner.done = true;
    save();
    return false;
  }
  return true;
}

/** A signed-out visitor just favorited or played a game: suggest an account, once per visit. */
async function accountNudge(kind, label = "") {
  if (nudged || session.shown === "sheet" || !(await bannerAllowed())) return;
  if (Date.now() - state.banner.last < 4 * 3600_000 || busy()) return;
  nudged = true;
  await styles();
  const name = String(label).slice(0, 40);
  if (kind === "favorite") banner(name ? `Keep ${name} in your favorites` : "Keep your favorites", "Make a free Shadow account and your favorites follow you to every Shadow link.");
  else banner("Track your top games", name ? `Sign up free to see your most-played games, starting with ${name}.` : "Sign up free to see your most-played games.");
}

window.shadowPrompts = { accountNudge, showWhatsNew, showDusq };

// ------------------------------------------------------------------ schedule
async function run() {
  await sleep(1800);
  if (session.shown) {
    // A reload in the same visit doesn't bring a second prompt.
  } else if (state.whatsNew !== WHATS_NEW) {
    if (!(await whenFree())) return;
    session.shown = "sheet";
    saveSession();
    return showWhatsNew();
  } else if (!state.dusq && state.launches >= 3) {
    if (!(await whenFree())) return;
    session.shown = "sheet";
    saveSession();
    return showDusq();
  }
  if (session.shown === "sheet" || state.launches < 2) return;
  if (Date.now() - state.banner.last < 22 * 3600_000) return;
  await sleep(23_000);
  if (!(await bannerAllowed()) || !(await whenFree(60_000)) || bannerEl) return;
  await styles();
  session.shown = "banner";
  saveSession();
  const [title, text] = ROTATION[(state.banner.shown = ((state.banner.shown ?? -1) + 1) % ROTATION.length)];
  banner(title, text);
}

if (document.readyState === "complete") run();
else addEventListener("load", run, { once: true });

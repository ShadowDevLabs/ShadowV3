// The shell's own prompts, at most one per visit and, apart from What's new, one per PROMPT_GAP:
//   - What's new: once per release (WHATS_NEW), on the first load after it ships.
//   - Dusq survey: from the third load, once per account per survey version (DUSQ_SURVEY),
//     so a bump re-asks everyone who closed it without finishing ("Play real Android games in your browser").
//   - Account banner (top right): for signed-out visitors from the second load, at most once a week,
//     and never again after two dismissals or a sign-up. Pages can also ask for a contextual one
//     through window.shadowPrompts.accountNudge("favorite" | "played", gameName).
// They sit under the ad partner's layers (z-index 10050–10060 vs. theirs at the top), never over an ad.
import { h, svgIcon } from "/assets/js/ui.js";
import { getAccount, openAccount } from "/assets/js/shadow-account.js";

const WHATS_NEW = "2026-12-accounts";
const STORE = "shadow-prompts";
const SESSION = "shadow-prompts-session";
const PROMPT_GAP = 3 * 86_400_000;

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
const rested = () => Date.now() - (state.lastPrompt ?? 0) >= PROMPT_GAP;
const noteShown = () => {
  state.lastPrompt = Date.now();
  save();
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
// One sheet, fixed width. Its pages swap inside a stage and the height animates between them.
// Navigation is a footer row under a divider: a small back arrow, step dots, and a filled next
// arrow, so it never reads as one of the page's own options.
const ARROW_BACK = "M400-240 160-480l240-240 56 58-142 142h486v80H314l142 142-56 58Z";
const ARROW_NEXT = "m560-240-56-58 142-142H160v-80h486L504-662l56-58 240 240-240 240Z";

function sheet(build, { onClose, label } = {}) {
  noteShown();
  const previous = document.activeElement;
  const body = h("div", { class: "sp-sheet", role: "dialog", "aria-modal": "true", "aria-label": label, tabIndex: -1 });
  const wrap = h("div", { class: "sp-wrap" }, body);
  let closed = false;
  const close = (reason) => {
    if (closed) return;
    closed = true;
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

  const stage = h("div", { class: "sp-stage" });
  const back = h("button", { class: "sp-nav-btn", type: "button", "aria-label": "Back", title: "Back" }, svgIcon(ARROW_BACK, 18));
  const next = h("button", { class: "sp-nav-btn", type: "button", "aria-label": "Next", title: "Next" });
  next.classList.add("sp-nav-next");
  const dots = h("div", { class: "sp-dots", "aria-hidden": "true" });
  const nav = h("div", { class: "sp-nav" }, back, dots, next);
  body.append(h("button", { class: "close", type: "button", "aria-label": "Close", onclick: () => close("x") }, svgIcon(I.close)), stage, nav);

  const relabel = (text) => {
    next.setAttribute("aria-label", text);
    next.title = text;
  };
  let morphTimer;
  /** Shows a page. nav: {count, at, back?, next?, nextIcon?, nextLabel?}, or none to hide the footer. */
  function show(page, { direction = 1, nav: n = null } = {}) {
    const from = body.isConnected ? body.getBoundingClientRect().height : 0;
    page.classList.add("sp-step");
    page.classList.toggle("back", direction < 0);
    stage.replaceChildren(page);
    nav.hidden = !n;
    if (n) {
      dots.replaceChildren(...Array.from({ length: n.count }, (_, i) => {
        const dot = h("i");
        dot.classList.toggle("on", i <= n.at);
        return dot;
      }));
      back.style.visibility = n.back ? "" : "hidden";
      back.onclick = n.back ?? null;
      next.style.visibility = n.next ? "" : "hidden";
      next.onclick = n.next ?? null;
      next.replaceChildren(svgIcon(n.nextIcon ?? ARROW_NEXT, 18));
      relabel(n.nextLabel ?? "Next");
    }
    // Height: from the old page's to the new one's.
    if (from && !reduced) {
      clearTimeout(morphTimer);
      body.style.transition = "none";
      body.style.height = "";
      const to = body.getBoundingClientRect().height;
      if (Math.abs(to - from) > 2) {
        body.style.height = from + "px";
        body.getBoundingClientRect();
        body.style.transition = "height 360ms var(--ease-out, ease-out)";
        body.style.height = to + "px";
        morphTimer = setTimeout(() => {
          body.style.height = "";
          body.style.transition = "";
        }, 380);
      } else body.style.transition = "";
    }
    // Focus stays in the sheet without making its first option look picked.
    requestAnimationFrame(() => (page.querySelector("[data-autofocus]") ?? body).focus({ preventScroll: true }));
  }

  build({ show, close, relabel });
  document.body.append(wrap);
  return close;
}

// ------------------------------------------------------------------ what's new
const I2 = {
  split: "M120-120q-33 0-56.5-23.5T40-200v-560q0-33 23.5-56.5T120-840h720q33 0 56.5 23.5T920-760v560q0 33-23.5 56.5T840-120H120Zm400-80h320v-560H520v560Z",
  groups: "M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640v400q0 33-23.5 56.5T800-160H160Z",
  workspaces: "M480-118 120-398l66-50 294 228 294-228 66 50-360 280Zm0-202L120-600l360-280 360 280-360 280Z",
};

export async function showWhatsNew() {
  await styles();
  const account = await getAccount();
  const features = [
    [I.account, "Shadow Accounts", "Favorites, top games and settings on every Shadow link."],
    [I2.split, "Split view", "Two tabs side by side."],
    [I2.groups, "Tab groups", "Name, color and fold away related tabs."],
    [I2.workspaces, "Workspaces", "Save a set of tabs and bring it back later."],
    [I.extension, "Extension store", "Search the Chrome Web Store live."],
    [I.bolt, "Faster", "Quicker startup, and games open in their own tabs."],
  ];
  const tips = [
    ["Split view", "Right-click a tab, then Open in split view.", ["Alt", "S"]],
    ["Tab groups", "Right-click a tab, then Add to group.", ["Alt", "G"]],
    ["Workspaces", "Open the ⋮ menu, then Workspaces, to save your tabs.", null],
    ["Command palette", "Jump to any tab, bookmark or action.", ["Alt", "K"]],
  ];
  const featuresPage = () =>
    h(
      "div",
      {},
      h("div", { class: "sp-kicker" }, "What's new"),
      h("h2", {}, "Shadow just got a lot better"),
      h("ul", { class: "sp-features" }, features.map(([icon, title, text]) => h("li", {}, h("div", { class: "icon" }, svgIcon(icon, 20)), h("strong", {}, title), h("span", {}, text)))),
      h("p", { class: "sp-soon" }, h("span", { class: "soon" }, "Coming soon"), "Roblox, playable right in Shadow."),
    );
  const tipsPage = (close) =>
    h(
      "div",
      {},
      h("div", { class: "sp-kicker" }, "Quick tips"),
      h("h2", {}, "Try these"),
      h(
        "ul",
        { class: "sp-tips" },
        tips.map(([title, text, keys]) =>
          h("li", {}, h("div", {}, h("strong", {}, title), h("span", {}, text)), keys ? h("div", { class: "sp-keys" }, keys.map((k) => h("kbd", {}, k))) : null),
        ),
      ),
      account.enabled && !account.signedIn
        ? h("button", { class: "sp-link", type: "button", onclick: () => { close("account"); openAccount(); } }, "Make a free Shadow account")
        : null,
    );
  sheet(
    ({ show, close }) => {
      const one = (direction) => show(featuresPage(), { direction, nav: { count: 2, at: 0, next: () => two(1) } });
      const two = (direction) =>
        show(tipsPage(close), { direction, nav: { count: 2, at: 1, back: () => one(-1), next: () => close("done"), nextIcon: I.check, nextLabel: "Let's go" } });
      one(1);
    },
    { label: "What's new in Shadow" },
  );
  state.whatsNew = WHATS_NEW;
  save();
}

// ------------------------------------------------------------------ Dusq survey
const GAMES = ["Roblox", "Brawl Stars", "Clash Royale", "Clash of Clans", "Subway Surfers", "Minecraft", "Free Fire", "Call of Duty", "PUBG Mobile", "Genshin Impact", "Among Us", "Stumble Guys", "Geometry Dash", "Pokémon GO", "TikTok", "Snapchat", "Instagram", "Something else"];
// Matches DUSQ_SURVEY in src/server/accounts/index.mjs.
const DUSQ_SURVEY = 2;
// One price asked as yes or no: a list with "Free only" in it gets free picked almost every time.
const PRICE = "5";
const NO_PAY = "No way to pay";
const PAYMENTS = ["Card", "PayPal", "Apple / Google Pay", "Cash App", "Gift card", "A parent would pay", NO_PAY];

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

/** A grid of option chips (equal columns). `selected` is a Set (many) or {get, set} (one). */
function chips(items, selected, { columns = 3, onChange } = {}) {
  const single = !(selected instanceof Set);
  const grid = h("div", { class: "sp-chips", role: single ? "radiogroup" : "group" });
  grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  for (const item of items) {
    const [value, text] = Array.isArray(item) ? item : [item, item];
    const chip = h("button", { class: "sp-chip", type: "button" }, text);
    const paint = () => {
      const on = single ? selected.get() === value : selected.has(value);
      chip.classList.toggle("on", on);
      chip.setAttribute(single ? "aria-checked" : "aria-pressed", String(on));
    };
    if (single) chip.setAttribute("role", "radio");
    paint();
    chip.onclick = () => {
      if (single) selected.set(value);
      else selected.has(value) ? selected.delete(value) : selected.add(value);
      grid.querySelectorAll("button").forEach((b) => b.repaint?.());
      onChange?.(value);
    };
    chip.repaint = paint;
    grid.append(chip);
  }
  return grid;
}

export async function showDusq() {
  const status = await fetch("/v1/api/dusq/status", { cache: "no-store" })
    .then((r) => r.ok ? r.json() : null).catch(() => null);
  const closedHere = `${DUSQ_SURVEY}:${status?.accountId}`;
  if (!status?.accountId || status.asked || state.dusqClosed === closedHere || busy()) return false;
  await styles();
  const a = { use: null, games: new Set(), other: "", price: null, payment: new Set(), contact: "" };
  let sent = false;
  let saving = false;
  const send = async (partial) => {
    if (sent || saving || !a.use) return false;
    saving = true;
    const games = [...a.games].filter((g) => g !== "Something else");
    const body = JSON.stringify({
      accountId: status.accountId,
      use: a.use,
      partial,
      games,
      other: a.other,
      price: a.payment.has(NO_PAY) ? undefined : a.price,
      payment: [...a.payment],
      contact: a.contact,
      device: deviceInfo(),
    });
    try {
      const r = await fetch("/v1/api/dusq", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true });
      sent = r.ok;
    } catch {} finally { saving = false; }
    return sent;
  };

  sheet(
    ({ show, close, relabel }) => {
      const COUNT = 5;
      const step = (n, direction = 1) => pages[n](direction);
      const finishSurvey = async () => {
        if (saving || sent) return;
        if (await send(false)) return step(5);
        show(h("div", {}, h("h2", {}, "Answer couldn’t be saved"), h("p", {}, "Check that you’re still signed into the same Shadow account."),
          h("button", { class: "sp-btn primary", type: "button", onclick: finishSurvey }, "Try again")));
      };
      const pages = [
        // 0. Would you use it? Picking an answer moves on.
        (direction) => {
          const pick = (value) => () => {
            a.use = value;
            if (value === "no") {
              finishSurvey();
            } else setTimeout(() => step(1), reduced ? 0 : 140);
          };
          const answers = h(
            "div",
            { class: "sp-choices" },
            [["yes", "🙌", "Yes"], ["maybe", "🤔", "Maybe"], ["no", "👋", "Not for me"]].map(([value, emoji, text]) => {
              const b = h("button", { class: "sp-choice", type: "button", onclick: pick(value) }, h("span", { class: "emoji" }, emoji), h("span", {}, text));
              b.classList.toggle("on", a.use === value);
              return b;
            }),
          );
          show(h("div", {}, h("div", { class: "sp-kicker" }, "Coming soon from Shadow"), h("h2", {}, "Play real Android games in your browser"), h("p", {}, "No install, no phone needed. Would you use it?"), h("p", {}, "Your answer is linked to your Shadow account and the games and hours you’ve played here."), answers), {
            direction,
            nav: { count: COUNT, at: 0 },
          });
        },
        // 1. Which games and apps?
        (direction) => {
          const other = h("input", { class: "sp-input", type: "text", maxLength: 300, placeholder: "Which one?", value: a.other });
          const otherRow = h("div", { class: "sp-reveal" }, other);
          const sync = () => {
            otherRow.hidden = !a.games.has("Something else");
            relabel(a.games.size || a.other.trim() ? "Next" : "Skip");
          };
          other.oninput = () => {
            a.other = other.value;
            sync();
          };
          other.onkeydown = (e) => void (e.key === "Enter" && step(2)); // returning false would cancel every keystroke
          const grid = chips(GAMES, a.games, {
            onChange: (v) => {
              sync();
              if (v === "Something else" && a.games.has(v)) other.focus();
            },
          });
          show(h("div", {}, h("h2", {}, "What would you play?"), h("p", {}, "Pick as many as you like."), grid, otherRow), {
            direction,
            nav: { count: COUNT, at: 1, back: () => step(0, -1), next: () => step(2) },
          });
          sync();
        },
        // 2. Can they pay at all? Asked before the price so the price answer can be read against it.
        (direction) => {
          let grid;
          const sync = () => relabel(a.payment.size ? "Next" : "Skip");
          grid = chips(PAYMENTS, a.payment, {
            columns: 2,
            onChange: (v) => {
              // "No way to pay" and an actual way to pay can't both be true.
              if (a.payment.has(v)) for (const other of [...a.payment]) if ((v === NO_PAY) !== (other === NO_PAY)) a.payment.delete(other);
              grid.querySelectorAll("button").forEach((b) => b.repaint?.());
              sync();
            },
          });
          show(h("div", {}, h("h2", {}, "How could you pay for things online?"), h("p", {}, "Pick any you could actually use."), grid), {
            direction,
            nav: { count: COUNT, at: 2, back: () => step(1, -1), next: () => step(a.payment.has(NO_PAY) ? 4 : 3) },
          });
          sync();
        },
        // 3. One price, yes or no. Picking an answer moves on.
        (direction) => {
          const pick = (value) => () => {
            a.price = value;
            setTimeout(() => step(4), reduced ? 0 : 140);
          };
          const answers = h(
            "div",
            { class: "sp-choices" },
            [[PRICE, "💳", `Yes, $${PRICE}/mo`], ["free", "🆓", "Only if it’s free"]].map(([value, emoji, text]) => {
              const b = h("button", { class: "sp-choice", type: "button", onclick: pick(value) }, h("span", { class: "emoji" }, emoji), h("span", {}, text));
              b.classList.toggle("on", a.price === value);
              return b;
            }),
          );
          show(h("div", {}, h("h2", {}, `Would you pay $${PRICE} a month for it?`), h("p", {}, "Be honest, it helps us decide what to build."), answers), {
            direction,
            nav: { count: COUNT, at: 3, back: () => step(2, -1), next: () => step(4) },
          });
          relabel(a.price ? "Next" : "Skip");
        },
        // 4. Early access?
        (direction) => {
          const input = h("input", { class: "sp-input", type: "text", maxLength: 120, autocomplete: "email", placeholder: "Email or Discord username", value: a.contact, "data-autofocus": "" });
          const finish = () => {
            a.contact = input.value.trim();
            finishSurvey();
          };
          input.onkeydown = (e) => void (e.key === "Enter" && finish());
          input.oninput = () => relabel(input.value.trim() ? "Finish" : "Skip");
          show(h("div", {}, h("h2", {}, "Want early access?"), h("p", {}, "Leave your email or Discord and we'll reach out when it's ready. Totally optional."), input), {
            direction,
            nav: { count: COUNT, at: 4, back: () => step(a.payment.has(NO_PAY) ? 2 : 3, -1), next: finish, nextIcon: I.check, nextLabel: a.contact ? "Finish" : "Skip" },
          });
        },
        // 5. Thanks
        () => {
          const reach = !!a.contact;
          show(
            h(
              "div",
              { class: "sp-thanks" },
              h("div", { class: "check" }, svgIcon(I.check, 28)),
              h("h2", {}, "Thanks!"),
              h("p", {}, reach ? "We'll reach out when it's ready." : a.use === "no" ? "Thanks for telling us." : "That really helps."),
              h("button", { class: "sp-link", type: "button", onclick: () => close("done") }, "Close"),
            ),
          );
          setTimeout(() => close("done"), 5000);
        },
      ];
      step(0);
    },
    {
      label: "Dusq survey",
      // Closed partway: keep what they did answer.
      onClose: async () => {
        if (a.use && !sent) await send(true); // saved or not, don't ask again on this browser
        state.dusqClosed = closedHere;
        save();
      },
    },
  );
  return true;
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
  noteShown();
  setTimeout(() => bannerEl?.isConnected && !bannerEl.matches(":hover, :focus-within") && closeWith(bannerEl), 20_000);
}

async function bannerAllowed() {
  if (state.banner.done || state.banner.dismissals >= 2) return false;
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
  if (!rested() || busy()) return;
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
  } else if (state.launches >= 3 && rested()) {
    if (!(await whenFree())) return;
    if (await showDusq()) {
      session.shown = "sheet";
      saveSession();
      return;
    }
  }
  if (session.shown === "sheet" || state.launches < 2) return;
  if (!rested() || Date.now() - state.banner.last < 7 * 86_400_000) return;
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

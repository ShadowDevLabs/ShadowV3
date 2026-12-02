// Deprecated-link notice. Shown once per browser session on the old Shadow deployment.
(() => {
  const DISCORD_URL = "https://discord.gg/goshadow";
  const SHUTDOWN = new Date("2026-12-21T00:00:00");
  const SHUTDOWN_LABEL = "12/21/2026";
  const SEEN_KEY = "shadow-deprecation-seen";

  try {
    if (window.top !== window.self) return; // only the top-level shell, never inside tabs
    if (sessionStorage.getItem(SEEN_KEY)) return;
  } catch (_) {}

  const mount = () => {
    const host = document.createElement("div");
    host.id = "shadow-deprecation-notice";
    host.style.cssText = "position:fixed;inset:0;z-index:2147483646;";
    const root = host.attachShadow({ mode: "open" });

    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        .backdrop {
          position: fixed; inset: 0;
          display: flex; align-items: center; justify-content: center;
          padding: 20px;
          background: radial-gradient(ellipse at center, rgba(2,4,16,.55), rgba(0,0,0,.85));
          backdrop-filter: blur(10px) saturate(120%);
          -webkit-backdrop-filter: blur(10px) saturate(120%);
          font-family: "Poppins", "Open Sans", system-ui, -apple-system, sans-serif;
          animation: fade .35s ease both;
        }
        .card {
          position: relative;
          width: 100%; max-width: 460px;
          padding: 34px 30px 26px;
          border-radius: 22px;
          color: var(--text, #e0f2fe);
          background:
            linear-gradient(160deg, rgba(255,255,255,.07), rgba(255,255,255,.015)),
            var(--secondary, #0a0e1a);
          border: 1px solid var(--border, rgba(59,130,246,.3));
          box-shadow:
            0 0 0 1px rgba(255,255,255,.03) inset,
            0 30px 80px -20px rgba(0,0,0,.8),
            0 0 60px -10px var(--accent-glow, rgba(59,130,246,.25));
          overflow: hidden;
          text-align: center;
          animation: rise .5s cubic-bezier(.2,.9,.25,1.15) both;
        }
        .card::before {
          content: ""; position: absolute; inset: -1px; border-radius: inherit; padding: 1px;
          background: conic-gradient(from var(--a, 0deg), transparent 0 70%, var(--accent, #3b82f6), transparent);
          -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
          -webkit-mask-composite: xor; mask-composite: exclude;
          animation: spin 6s linear infinite; pointer-events: none;
        }
        .glow {
          position: absolute; top: -120px; left: 50%; width: 320px; height: 220px;
          transform: translateX(-50%);
          background: radial-gradient(closest-side, var(--accent, #3b82f6), transparent);
          opacity: .28; filter: blur(20px); pointer-events: none;
        }
        .close {
          position: absolute; top: 14px; right: 14px;
          width: 32px; height: 32px; border-radius: 10px;
          display: grid; place-items: center;
          background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.08);
          color: var(--text-muted, #bae6fd); cursor: pointer;
          transition: background .2s, color .2s, transform .2s;
        }
        .close:hover { background: rgba(255,255,255,.1); color: var(--text, #fff); transform: rotate(90deg); }
        .icon {
          position: relative; width: 64px; height: 64px; margin: 0 auto 18px;
          display: grid; place-items: center; border-radius: 18px;
          background: linear-gradient(145deg, rgba(251,191,36,.2), rgba(248,113,113,.15));
          border: 1px solid rgba(251,191,36,.35);
          color: #fbbf24;
          box-shadow: 0 0 30px -6px rgba(251,191,36,.5);
        }
        .icon::after {
          content: ""; position: absolute; inset: -6px; border-radius: 22px;
          border: 1px solid rgba(251,191,36,.35); animation: pulse 2.2s ease-out infinite;
        }
        .tag {
          display: inline-block; margin-bottom: 10px; padding: 4px 10px;
          font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase;
          color: #fbbf24; background: rgba(251,191,36,.1);
          border: 1px solid rgba(251,191,36,.25); border-radius: 999px;
        }
        h2 { font-size: 22px; font-weight: 700; line-height: 1.25; margin-bottom: 10px; }
        p { font-size: 14.5px; line-height: 1.6; color: var(--text-muted, #bae6fd); opacity: .9; }
        p b { color: var(--text, #fff); font-weight: 600; }
        .countdown {
          display: flex; justify-content: center; gap: 10px; margin: 22px 0 24px;
        }
        .unit {
          min-width: 70px; padding: 10px 8px; border-radius: 14px;
          background: rgba(0,0,0,.25); border: 1px solid rgba(255,255,255,.06);
        }
        .num {
          font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums;
          background: linear-gradient(180deg, var(--text, #fff), var(--accent-light, #93c5fd));
          -webkit-background-clip: text; background-clip: text; color: transparent;
        }
        .lbl { font-size: 10.5px; letter-spacing: .1em; text-transform: uppercase; opacity: .55; margin-top: 2px; }
        .expired { margin: 22px 0 24px; font-weight: 600; color: #f87171; }
        .discord {
          position: relative; display: flex; align-items: center; justify-content: center; gap: 10px;
          width: 100%; padding: 14px 18px; border-radius: 14px;
          font-family: inherit; font-size: 15px; font-weight: 600; line-height: 1; color: #fff; text-decoration: none;
          background: linear-gradient(135deg, #5865f2, #7983f5);
          box-shadow: 0 10px 30px -8px rgba(88,101,242,.7), inset 0 1px 0 rgba(255,255,255,.25);
          overflow: hidden; transition: transform .2s, box-shadow .2s;
        }
        .discord::after {
          content: ""; position: absolute; top: 0; left: -60%; width: 40%; height: 100%;
          background: linear-gradient(100deg, transparent, rgba(255,255,255,.35), transparent);
          transform: skewX(-20deg); animation: shine 3.2s ease-in-out infinite;
        }
        .discord:hover { transform: translateY(-2px); box-shadow: 0 16px 36px -8px rgba(88,101,242,.85), inset 0 1px 0 rgba(255,255,255,.25); }
        .later {
          margin-top: 12px; background: none; border: 0; cursor: pointer;
          font-family: inherit; font-size: 13px; font-weight: 500; color: var(--text-muted, #bae6fd); opacity: .6;
          transition: opacity .2s;
        }
        .later:hover { opacity: 1; text-decoration: underline; }
        .leaving { animation: fade .25s ease reverse both; }
        .leaving .card { animation: rise .25s ease reverse both; }
        @property --a { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
        @keyframes spin { to { --a: 360deg; } }
        @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes rise { from { opacity: 0; transform: translateY(24px) scale(.96); } to { opacity: 1; transform: none; } }
        @keyframes pulse { 0% { opacity: .9; transform: scale(1); } 100% { opacity: 0; transform: scale(1.35); } }
        @keyframes shine { 0%, 60% { left: -60%; } 100% { left: 130%; } }
        @media (max-width: 420px) {
          .card { padding: 30px 20px 22px; }
          .unit { min-width: 58px; }
          .num { font-size: 20px; }
        }
        @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
      </style>
      <div class="backdrop" role="dialog" aria-modal="true" aria-labelledby="dep-title">
        <div class="card">
          <div class="glow"></div>
          <button class="close" aria-label="Close" data-close>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
          <div class="icon">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg>
          </div>
          <span class="tag">Deprecated link</span>
          <h2 id="dep-title">This Shadow link is going away</h2>
          <p>You're on a <b>deprecated Shadow link</b>. Join our Discord to get up-to-date links.
             This link will stop working on <b>${SHUTDOWN_LABEL}</b>.</p>
          <div data-timer></div>
          <a class="discord" href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer">
            <svg width="22" height="22" viewBox="0 0 640 512" fill="currentColor"><path d="M524.5 69.8a1.5 1.5 0 0 0-.8-.7A485 485 0 0 0 404.1 32a1.8 1.8 0 0 0-1.9.9 337.5 337.5 0 0 0-14.9 30.6 447.8 447.8 0 0 0-134.4 0 309.5 309.5 0 0 0-15.1-30.6 1.9 1.9 0 0 0-1.9-.9 483.7 483.7 0 0 0-119.8 37.1 1.7 1.7 0 0 0-.8.7C39.1 183.7 18.2 294.7 28.4 404.4a2 2 0 0 0 .8 1.4A487.7 487.7 0 0 0 176 479.9a1.9 1.9 0 0 0 2.1-.7 348.2 348.2 0 0 0 30-48.8 1.9 1.9 0 0 0-1-2.6 321.2 321.2 0 0 1-45.9-21.9 1.9 1.9 0 0 1-.2-3.1c3.1-2.3 6.2-4.7 9.1-7.1a1.8 1.8 0 0 1 1.9-.3c96.2 43.9 200.4 43.9 295.5 0a1.8 1.8 0 0 1 1.9.2c2.9 2.4 6 4.9 9.1 7.2a1.9 1.9 0 0 1-.2 3.1 301.4 301.4 0 0 1-45.9 21.8 1.9 1.9 0 0 0-1 2.6 391.1 391.1 0 0 0 30 48.8 1.9 1.9 0 0 0 2.1.7 486 486 0 0 0 147.2-74.2 1.9 1.9 0 0 0 .8-1.4c12.2-126.8-20.6-236.9-87-334.5ZM222.5 337.6c-29 0-52.8-26.6-52.8-59.2s23.4-59.2 52.8-59.2c29.7 0 53.3 26.8 52.8 59.2 0 32.6-23.4 59.2-52.8 59.2Zm195.4 0c-29 0-52.8-26.6-52.8-59.2s23.4-59.2 52.8-59.2c29.7 0 53.3 26.8 52.8 59.2 0 32.6-23.2 59.2-52.8 59.2Z"/></svg>
            Join the Discord
          </a>
          <button class="later" data-close>Continue to this link for now</button>
        </div>
      </div>
    `;

    const timer = root.querySelector("[data-timer]");
    let interval;
    const render = () => {
      const ms = SHUTDOWN - Date.now();
      if (ms <= 0) {
        timer.innerHTML = `<div class="expired">This link is past its shutdown date.</div>`;
        clearInterval(interval);
        return;
      }
      const d = Math.floor(ms / 864e5);
      const h = Math.floor((ms % 864e5) / 36e5);
      const m = Math.floor((ms % 36e5) / 6e4);
      const s = Math.floor((ms % 6e4) / 1e3);
      const u = (n, l) => `<div class="unit"><div class="num">${String(n).padStart(2, "0")}</div><div class="lbl">${l}</div></div>`;
      timer.innerHTML = `<div class="countdown">${u(d, "Days")}${u(h, "Hours")}${u(m, "Mins")}${u(s, "Secs")}</div>`;
    };
    render();
    interval = setInterval(render, 1000);

    const close = () => {
      try { sessionStorage.setItem(SEEN_KEY, "1"); } catch (_) {}
      clearInterval(interval);
      const bd = root.querySelector(".backdrop");
      bd.classList.add("leaving");
      setTimeout(() => host.remove(), 260);
      document.removeEventListener("keydown", onKey);
    };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    root.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
    root.querySelector(".backdrop").addEventListener("click", (e) => { if (e.target === e.currentTarget) close(); });
    document.addEventListener("keydown", onKey);

    document.body.appendChild(host);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();

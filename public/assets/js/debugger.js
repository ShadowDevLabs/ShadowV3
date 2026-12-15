// "Copy debug info" (menu → More, and the proxy error page): everything needed to see what went wrong.
//
// Collected from the shell and from every proxied page and its same-origin subframes (tabs.js calls
// watchPage() from onDocument, before the page's own scripts run):
//   - uncaught errors and unhandled promise rejections, with stacks
//   - console.error, console.warn and console.assert failures (hooked through Scramjet's client.Proxy
//     in proxied pages, so the hooked functions still look native to the page)
//   - resources that failed to load (script, img, link, iframe, media) and CSP violations
// Repeats of the same message from the same place are counted, not stored again; at most 400 distinct
// entries are kept, oldest dropped first. Messages are clipped and obvious secrets (JWTs, bearer tokens,
// token/key/password/session URL parameters) are masked, since people paste this into Discord.
//
// Also: the page pass (shadow-ops' decoy gate): what the server says about this browser's pass
// (/v1/api/session/status) and the trail of the last attempts to get one, which the decoy's loader keeps
// in sessionStorage; absent when shadow-ops isn't installed. And the environment: Shadow's version,
// open tabs (origin and path only), transport, service worker, network, memory.
class Dewasper {
    constructor() {
        this.entries = new Map(); // key → entry
        this.passStatus = null;
        this.started = Date.now();
        this.refreshPass();
        this.watchWindow(window, null, () => "shell");
        this.hookConsole(console, () => "shell", null);
        this.version = null;
        fetch("/v1/api/version", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((v) => (this.version = v?.version ?? v))
            .catch(() => {});
    }

    // ---------------------------------------------------------------- collecting

    static MAX = 400;

    /** Masks things that look like credentials. */
    static redact(text) {
        return String(text)
            .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "[jwt]")
            .replace(/(bearer\s+)[\w.~+/=-]{12,}/gi, "$1[token]")
            .replace(/([?&;#](?:[\w-]*(?:token|key|secret|password|passwd|pass|auth|session|sig|signature|code|ticket)[\w-]*)=)[^&#\s"']+/gi, "$1[redacted]");
    }

    /** One console argument as text, without running page getters or building huge strings. */
    static describe(value) {
        try {
            if (value === null || value === undefined || typeof value !== "object") return typeof value === "string" ? value : String(value);
            if ("stack" in value && "message" in value) return `${value.name ?? "Error"}: ${value.message}`;
            if (typeof value.nodeName === "string") return `<${value.nodeName.toLowerCase()}${value.id ? "#" + value.id : ""}>`;
            const json = JSON.stringify(value);
            return json === undefined ? Object.prototype.toString.call(value) : json.slice(0, 500);
        } catch {
            return Object.prototype.toString.call(value);
        }
    }

    /** Console arguments as the console would print them: %s %d %i %f %o %O substituted, %c styles dropped. */
    static format(args) {
        if (typeof args[0] !== "string" || !args[0].includes("%")) return args.map(Dewasper.describe).join(" ");
        let i = 1;
        const head = args[0].replace(/%([sdifoOc%])/g, (m, f) => {
            if (f === "%") return "%";
            if (i >= args.length) return m;
            const v = args[i++];
            if (f === "c") return "";
            if (f === "d" || f === "i") return String(parseInt(v, 10));
            if (f === "f") return String(parseFloat(v));
            return Dewasper.describe(v);
        });
        return [head.trim(), ...args.slice(i).map(Dewasper.describe)].join(" ");
    }

    /**
     * Records one event. where: "shell" or the page's address; kind: error, rejection, console.error,
     * console.warn, assert, resource, csp.
     */
    log(message, source, line, column, error, { kind = "error", where = "shell" } = {}) {
        const msg = Dewasper.redact(String(message)).slice(0, 1500);
        const src = source ? Dewasper.redact(String(source)).slice(0, 300) : "";
        const key = `${where}\u0000${kind}\u0000${msg}\u0000${src}\u0000${line ?? ""}`;
        const now = Date.now();
        const known = this.entries.get(key);
        if (known) {
            known.count++;
            known.last = now;
            return;
        }
        let stack = null;
        try {
            stack = error && error.stack ? Dewasper.redact(String(error.stack)).split("\n").slice(0, 8).join("\n") : null;
        } catch {}
        this.entries.set(key, { kind, where: Dewasper.redact(String(where)).slice(0, 300), message: msg, source: src, line, column, stack, first: now, last: now, count: 1 });
        if (this.entries.size > Dewasper.MAX) this.entries.delete(this.entries.keys().next().value);
    }

    /** Error, rejection, failed-resource and CSP listeners on one window. Listeners don't alter the page. */
    watchWindow(win, _client, where) {
        win.addEventListener(
            "error",
            (event) => {
                const t = event.target;
                // Resource failures reach window in the capture phase, as an event on the element.
                if (t && t !== win && typeof t.nodeName === "string") {
                    const url = t.currentSrc || t.src || t.href || "";
                    this.log(`Failed to load <${t.nodeName.toLowerCase()}>${url ? " " + url : ""}`, url, 0, 0, null, { kind: "resource", where: where() });
                    return;
                }
                this.log(event.message || "Script error", event.filename, event.lineno, event.colno, event.error, { kind: "error", where: where() });
            },
            true,
        );
        win.addEventListener("unhandledrejection", (event) => {
            const reason = event.reason;
            this.log(`Unhandled rejection: ${Dewasper.describe(reason)}`, "", 0, 0, reason, { kind: "rejection", where: where() });
        });
        win.addEventListener("securitypolicyviolation", (e) => {
            this.log(`CSP blocked ${e.blockedURI || "(inline)"} by ${e.effectiveDirective}`, e.sourceFile, e.lineNumber, e.columnNumber, null, { kind: "csp", where: where() });
        });
    }

    /** console.error / warn / assert. In proxied pages through client.Proxy, else a plain wrapper. */
    hookConsole(target, where, client) {
        const record = (kind, args) => {
            if (kind === "assert") {
                if (args[0]) return;
                args = ["Assertion failed", ...args.slice(1)];
            }
            const err = args.find((a) => a && typeof a === "object" && "stack" in a);
            this.log(Dewasper.format(args), "", 0, 0, err, { kind: kind === "assert" ? "assert" : `console.${kind}`, where: where() });
        };
        for (const kind of ["error", "warn", "assert"]) {
            if (client?.Proxy) {
                try {
                    client.Proxy(`console.${kind}`, {
                        apply(ctx) {
                            try {
                                record(kind, [...ctx.args]);
                            } catch {}
                        },
                    });
                    continue;
                } catch {}
            }
            const original = target[kind];
            if (typeof original !== "function" || original.__dewasper) continue;
            const wrapped = function (...args) {
                try {
                    record(kind, args);
                } catch {}
                return original.apply(this, args);
            };
            wrapped.__dewasper = true;
            target[kind] = wrapped;
        }
    }

    /** A proxied document (tabs.js onDocument). page(): its real address, read when something happens. */
    watchPage(win, client, page) {
        const where = () => {
            try {
                return page() || "(proxied page)";
            } catch {
                return "(proxied page)";
            }
        };
        try {
            this.watchWindow(win, client, where);
        } catch {}
        try {
            this.hookConsole(win.console, where, client);
        } catch {}
    }

    // ---------------------------------------------------------------- page pass

    /** Fetches the pass status again; resolves within 1.5 s either way, for "copy" handlers to await. */
    refreshPass() {
        const fetched = fetch("/v1/api/session/status", { credentials: "same-origin", cache: "no-store" })
            .then((r) => (r.ok ? r.json() : r.status === 404 ? null : { http: r.status }))
            .catch((e) => ({ fetchError: String(e?.message ?? e) }))
            .then((status) => (this.passStatus = status));
        return Promise.race([fetched, new Promise((r) => setTimeout(r, 1500))]);
    }

    /** The newest page pass ref this tab saw (shadow-ops pass-client.js trail), for an admin's Lookup. */
    lastRef() {
        try {
            const attempts = JSON.parse(sessionStorage.getItem("__sp") || "[]");
            for (const a of [...attempts].reverse())
                for (const step of [...(a.steps ?? [])].reverse()) if (step.detail?.ref) return step.detail.ref;
        } catch {}
        return null;
    }

    passSection() {
        let attempts = null;
        try {
            attempts = JSON.parse(sessionStorage.getItem("__sp") || "null");
        } catch {}
        if (!this.passStatus && !attempts) return "";
        const lines = ["", "Page pass", `  Ref: ${this.lastRef() ?? "none"}`];
        const s = this.passStatus;
        if (s?.pass) {
            lines.push(`  Pass: ${s.pass.state}${s.pass.expiresAt ? ` (expires ${s.pass.expiresAt})` : ""}`);
            lines.push(`  Host: ${s.host}  Network: ${s.network}  HTTPS: ${s.secure}`);
            lines.push(`  Gate: ${JSON.stringify(s.gate)}  Server time: ${s.serverTime}`);
        } else if (s) lines.push(`  Status: ${JSON.stringify(s)}`);
        for (const a of attempts ?? []) {
            lines.push(`  Attempt ${a.started} on ${a.page}:`);
            for (const step of a.steps ?? []) lines.push(`    +${step.ms}ms ${step.step}${step.detail === undefined ? "" : " " + JSON.stringify(step.detail)}`);
        }
        return lines.join("\n") + "\n";
    }

    // ---------------------------------------------------------------- environment

    environment() {
        const lines = ["", "Environment"];
        const add = (label, fn) => {
            try {
                const v = fn();
                if (v !== undefined && v !== null && v !== "") lines.push(`  ${label}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
            } catch {}
        };
        add("Shadow version", () => this.version);
        add("Shell open for", () => `${Math.round((Date.now() - this.started) / 1000)} s`);
        add("Online", () => navigator.onLine);
        add("Service worker", () => (navigator.serviceWorker?.controller ? "controlling" : "none"));
        add("Connection", () => navigator.connection && { type: navigator.connection.effectiveType, rtt: navigator.connection.rtt, down: navigator.connection.downlink });
        add("Screen", () => `${screen.width}x${screen.height} @${devicePixelRatio}, window ${innerWidth}x${innerHeight}`);
        add("Cores / memory", () => `${navigator.hardwareConcurrency} cores, ${navigator.deviceMemory ?? "?"} GB`);
        add("JS heap", () => performance.memory && `${Math.round(performance.memory.usedJSHeapSize / 1048576)} of ${Math.round(performance.memory.jsHeapSizeLimit / 1048576)} MB`);
        add("Languages / time zone", () => `${navigator.languages.join(",")} / ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
        const tabs = window.tabs;
        if (tabs?.tabsArr) {
            add("Transport", () => tabs.transportKey ?? null);
            add("WebTransport mode", () => tabs.webTransportMode);
            add("Fingerprint shield", () => !!tabs.fpShieldOn);
            lines.push(`  Tabs (${tabs.tabsArr.length}):`);
            tabs.tabsArr.forEach((tab, i) => {
                let url = "";
                try {
                    const u = new URL(tabs.currentUrl(tab));
                    url = /^https?:$/.test(u.protocol) ? u.origin + u.pathname : u.href; // no query: it often holds tokens
                } catch {
                    try {
                        url = String(tabs.currentUrl(tab) ?? "");
                    } catch {}
                }
                lines.push(`    ${i === tabs.activeTabIndex ? "*" : " "} ${Dewasper.redact(url).slice(0, 200) || "(new tab)"}${tab.transportVia ? `  [webtransport: ${tab.transportVia}]` : ""}`);
            });
        }
        return lines.join("\n") + "\n";
    }

    // ---------------------------------------------------------------- output

    /** count: only the latest that many entries (the proxy error page uses 20). */
    dump(count) {
        const header = `Shadow debug info\nPage: ${location.origin}\nBrowser: ${navigator.userAgent}\nTime: ${new Date().toLocaleString()}\n${this.environment()}${this.passSection()}`;
        let entries = [...this.entries.values()].sort((a, b) => a.last - b.last);
        if (!entries.length) return `${header}\nNo errors or warnings recorded.`;
        if (count) entries = entries.slice(-count);
        const total = entries.reduce((n, e) => n + e.count, 0);
        const byWhere = new Map();
        for (const e of entries) (byWhere.get(e.where) ?? byWhere.set(e.where, []).get(e.where)).push(e);
        const time = (t) => new Date(t).toLocaleTimeString();
        const out = [`\nErrors and warnings (${entries.length} distinct, ${total} total)`];
        for (const [where, list] of byWhere) {
            out.push(`\n[${where}]`);
            for (const e of list) {
                const repeat = e.count > 1 ? ` (x${e.count}, ${time(e.first)}–${time(e.last)})` : ` (${time(e.last)})`;
                out.push(`  ${e.kind}: ${e.message}${repeat}`);
                if (e.source) out.push(`    at ${e.source}${e.line ? `:${e.line}:${e.column ?? 0}` : ""}`);
                if (e.stack) out.push("    " + e.stack.split("\n").join("\n    "));
            }
        }
        return header + out.join("\n");
    }
}

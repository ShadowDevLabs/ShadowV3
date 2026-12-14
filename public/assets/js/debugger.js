// Collects script errors so "Copy debug info" (menu → More) has something to paste
// into a bug report. Also adds the page pass (shadow-ops' decoy gate): what the server says about this
// browser's pass (/v1/api/session/status) and the trail of the last attempts to get one, which the
// decoy's loader keeps in sessionStorage. Both are absent when shadow-ops isn't installed.
class Dewasper {
    constructor() {
        this.errors = [];
        this.passStatus = null;
        this.refreshPass();
        window.addEventListener("error", (event) => {
            // Resource load failures (images, scripts) arrive here too, without a message.
            if (!event.message) return;
            this.log(event.message, event.filename, event.lineno, event.colno, event.error);
        });
        window.addEventListener("unhandledrejection", (event) => {
            const reason = event.reason;
            this.log(`Unhandled rejection: ${reason?.message ?? reason}`, "", 0, 0, reason);
        });
    }

    log(message, source, line, column, error) {
        this.errors.push({
            message: String(message),
            source,
            line,
            column,
            time: Date.now(), // formatted in dump(): the first toLocaleString() is slow
            stack: error && error.stack ? String(error.stack) : null,
        });
        // A page stuck in an error loop shouldn't grow this without bound.
        if (this.errors.length > 100) this.errors.shift();
    }

    /** Fetches the pass status again; resolves within 1.5 s either way, for "copy" handlers to await. */
    refreshPass() {
        const fetched = fetch("/v1/api/session/status", { credentials: "same-origin", cache: "no-store" })
            .then((r) => (r.ok ? r.json() : r.status === 404 ? null : { http: r.status }))
            .catch((e) => ({ fetchError: String(e?.message ?? e) }))
            .then((status) => (this.passStatus = status));
        return Promise.race([fetched, new Promise((r) => setTimeout(r, 1500))]);
    }

    passSection() {
        let attempts = null;
        try {
            attempts = JSON.parse(sessionStorage.getItem("__sp") || "null");
        } catch {}
        if (!this.passStatus && !attempts) return "";
        const lines = ["", "Page pass"];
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

    dump(count) {
        const header = `Shadow debug info\nPage: ${location.origin}\nBrowser: ${navigator.userAgent}\nTime: ${new Date().toLocaleString()}\n${this.passSection()}`;
        if (this.errors.length === 0) return `${header}\nNo errors found.`;

        const errors = count ? this.errors.slice(-count) : this.errors;
        const formatted = errors.map((e, index) =>
            [
                `Error ${index + 1}:`,
                `  Message: ${e.message || "N/A"}`,
                `  Source: ${e.source || "N/A"}`,
                `  Line: ${e.line || "N/A"}`,
                `  Column: ${e.column || "N/A"}`,
                `  Time: ${e.time ? new Date(e.time).toLocaleString() : "N/A"}`,
                ...(e.stack ? [`  Stack: ${e.stack.split("\n").slice(0, 6).join("\n    ")}`] : []),
            ].join("\n"),
        );
        return `${header}\n${formatted.join("\n\n")}`;
    }
}

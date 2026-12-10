// Last line of the fingerprint shield: real values in requests leaving a proxied page.
//
// The per-caller timezone and the uniform profile cover scripts while they read. Some still get a
// real value: a script the attribution hadn't flagged yet (most analytics tags read the timezone
// and screen once and send them in a beacon), a value read some way nothing intercepts. What
// matters is whether it leaves, and every request a proxied page makes passes through Scramjet's
// fetch hook in the shell. So the shield knows the real values (the shell itself is never
// shielded) and rewrites them to the profile's in the URL, the headers and text bodies of each
// outgoing request: the IANA timezone name, its long name and GMT offset, the screen size, the
// GPU renderer string, the user agent, the platform and the language list. A tracker that hashes
// before sending gets past this, which is what the read-time layers are for; one that sends the
// plain value (Google Analytics' `sr`/`ul`, most ad and analytics beacons, many bot sensors'
// payloads) gets the profile's.

const MAX_BODY = 512 * 1024;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function realGpu() {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return r;
  } catch {
    return null;
  }
}

function zoneLong(tz, t = Date.now(), locale = "en-US") {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "long" }).formatToParts(t).find((p) => p.type === "timeZoneName")?.value || null;
  } catch {
    return null;
  }
}
function zoneGmt(tz, t = Date.now()) {
  try {
    const v = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(t).find((p) => p.type === "timeZoneName")?.value;
    if (!v) return null;
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(v);
    return m ? `GMT${m[1]}${m[2]}${m[3]}` : "GMT+0000";
  } catch {
    return null;
  }
}

export class Scrubber {
  constructor(shield) {
    this.shield = shield;
    this.pairs = null;
  }

  /** [real, profile] string pairs, built on first use. */
  build() {
    const P = this.shield.profile;
    const pairs = [];
    const add = (real, fake, min = 6) => {
      if (typeof real !== "string" || typeof fake !== "string" || real === fake || real.length < min) return;
      pairs.push([real, fake]);
    };
    const realTz = this.shield.realTimezone;
    if (this.shield.timezoneMode !== "real") {
      add(realTz, P.timezone, 3);
      // Date's toString names the zone in the browser's own language ("hora estándar oriental").
      add(zoneLong(realTz), zoneLong(P.timezone), 8);
      add(zoneLong(realTz, Date.now(), navigator.language), zoneLong(P.timezone), 8);
      if (zoneGmt(realTz) !== zoneGmt(P.timezone)) add(zoneGmt(realTz), zoneGmt(P.timezone), 8);
    }
    add(navigator.userAgent, P.userAgent, 20);
    add(navigator.platform, P.platform, 6);
    add(`${screen.width}x${screen.height}`, `${P.screen.width}x${P.screen.height}`, 7);
    add(`${screen.width}*${screen.height}`, `${P.screen.width}*${P.screen.height}`, 7);
    add(`${screen.width}x${screen.height}x${screen.colorDepth}`, `${P.screen.width}x${P.screen.height}x${P.screen.colorDepth}`, 9);
    add(realGpu(), P.gl.renderer, 10);
    add((navigator.languages || []).join(","), P.languages.join(","), 6);
    if (/^[a-z]{2,3}-[A-Z]{2}$/.test(navigator.language)) add(navigator.language, P.language, 5);
    // Each pair in the forms it travels in: as is, percent-encoded, form-encoded, JSON-escaped.
    const forms = [];
    for (const [real, fake] of pairs) {
      const seen = new Set();
      for (const [r, f] of [
        [real, fake],
        [encodeURIComponent(real), encodeURIComponent(fake)],
        [encodeURIComponent(real).replace(/%20/g, "+"), encodeURIComponent(fake).replace(/%20/g, "+")],
        [real.replace(/\//g, "\\/"), fake.replace(/\//g, "\\/")],
      ]) {
        if (seen.has(r)) continue;
        seen.add(r);
        forms.push({ re: new RegExp(`(?<![A-Za-z0-9])${escapeRe(r)}(?![A-Za-z0-9])`, "g"), fake: f });
      }
    }
    this.pairs = forms;
    return forms;
  }

  text(s) {
    const forms = this.pairs || this.build();
    let hits = 0;
    for (const { re, fake } of forms) {
      re.lastIndex = 0;
      if (!re.test(s)) continue;
      re.lastIndex = 0;
      s = s.replace(re, () => (hits++, fake));
    }
    return { text: s, hits };
  }

  /**
   * Rewrite a request in place (ShadowPlugin's fetch.request props: { url, init }). Returns how many
   * values were replaced.
   */
  async request(props) {
    let hits = 0;
    try {
      const href = typeof props.url === "string" ? props.url : props.url?.href;
      if (href) {
        const r = this.text(href);
        if (r.hits) {
          hits += r.hits;
          if (typeof props.url === "string") props.url = r.text;
          else props.url.href = r.text;
        }
      }
      const init = props.init;
      if (Array.isArray(init?.headers))
        for (const h of init.headers) {
          const name = String(h[0]).toLowerCase();
          if (name === "cookie" || name === "authorization" || name === "user-agent") continue;
          const r = this.text(String(h[1]));
          if (r.hits) (hits += r.hits), (h[1] = r.text);
        }
      const body = init?.body;
      if (body != null) {
        let text = null;
        let kind = null;
        if (typeof body === "string") (text = body), (kind = "string");
        else if ((body instanceof ArrayBuffer || ArrayBuffer.isView(body)) && body.byteLength <= MAX_BODY) {
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(body);
            kind = "bytes";
          } catch {}
        } else if (typeof Blob === "function" && body instanceof Blob && body.size <= MAX_BODY && !/^(image|audio|video|font)\//.test(body.type)) {
          try {
            const buf = await body.arrayBuffer();
            text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
            kind = "blob";
          } catch {}
        }
        if (text !== null) {
          const r = this.text(text);
          if (r.hits) {
            hits += r.hits;
            init.body = kind === "string" ? r.text : kind === "blob" ? new Blob([r.text], { type: body.type }) : new TextEncoder().encode(r.text);
          }
        }
      }
    } catch (e) {
      if (this.shield.debug) console.warn("[shield] scrub failed", e);
    }
    if (hits) this.shield.report("scrubbed", typeof props.url === "string" ? props.url : props.url?.href, `${hits} real value(s) replaced`);
    return hits;
  }
}

// Who is asking: attributes each fingerprinting-API call in a proxied page to the script that made
// it, and decides whether that script is a tracker. fingerprint-shield.js uses the answer for the
// values a page has a real use for (the timezone): trackers get the exit server's, the page's own
// code gets the user's.
//
// Two signals, either one is enough:
//
// 1. Known vendors. The fingerprinting and device-profiling companies whose scripts are on the most
//    sites: Fingerprint (FingerprintJS Pro), LexisNexis ThreatMetrix, TransUnion iovation, HUMAN
//    (PerimeterX), DataDome, Sift, Forter, Riskified, SEON, Kount, BioCatch, NuData, Akamai and
//    Imperva bot managers, Arkose, plus the analytics/ad scripts that read the same APIs (session
//    replay, Google/Meta/Microsoft/TikTok/Yandex tags, ad verification). Matched on the registrable
//    domain the script was served from, after Scramjet's URL is decoded.
//
// 2. Behaviour, for everything else, including first-party copies (Fingerprint Pro and ThreatMetrix
//    both offer to serve their script from the customer's own subdomain). Iqbal, Englehardt and
//    Shafiq ("Fingerprinting the Fingerprinters", IEEE S&P 2021) found that what separates
//    fingerprinting scripts from the rest is touching many distinct fingerprinting API families
//    while doing little else with the page; Englehardt and Narayanan's 1-million-site census (CCS
//    2016) gave the concrete patterns used below (canvas text read back from a canvas nobody sees,
//    50+ fonts tried on one canvas, an offline audio graph with an oscillator, a data-channel-only
//    peer connection). A script that hits FLAG_AT distinct families is flagged for the rest of the
//    page's life.
//
// Attribution is by stack: inside an interceptor, the first stack frame under Scramjet's prefix is
// the page script that called it. Scramjet keeps the page's scripts at their own (encoded) URLs, so
// decoding the frame's URL names the real script. Inline and eval'd code resolve to the document.

export const FLAG_AT = 4;

// Device fingerprinting, fraud and bot-management vendors: flagged in full.
const FINGERPRINTERS = [
  "fpjs.io", "fpcdn.io", "fpjscdn.net", "openfpcdn.io", "fingerprint.com", "fingerprintjs.com",
  "online-metrix.net", "threatmetrix.com", "iovation.com", "iesnare.com", "iesnare.co.uk",
  "perimeterx.net", "px-cdn.net", "px-cloud.net", "pxchk.net", "humansecurity.com", "px-client.net",
  "datadome.co", "captcha-delivery.com", "sift.com", "siftscience.com", "forter.com", "riskified.com",
  "seon.io", "kount.net", "kaxsdc.com", "biocatch.com", "bc2-cdn.com", "nudatasecurity.com", "nd.nudatasecurity.com",
  "arkoselabs.com", "funcaptcha.com", "deviceatlas.com", "maxmind.com", "mmapiws.com", "signifyd.com",
  "accertify.net", "cybersource.com", "cardinalcommerce.com", "incognia.com", "castle.io", "sardine.ai",
  "akamaihd.net", "akstat.io", "go-mpulse.net", "imperva.com", "incapsula.com", "distilnetworks.com",
  "kasada.io", "shapesecurity.com", "f5.com", "cheq.ai", "clickcease.com",
];
// Analytics, session replay and ad tech: flagged for the explicit timezone probes (resolvedOptions,
// getTimezoneOffset, Date#toString), but they don't switch on the per-call checks in hot paths
// (Date getters, performance.now), which would otherwise cost a stack walk per call on nearly
// every site. What they send is still covered by the egress scrubber.
const TAGS = [
  // session replay / analytics that read device APIs
  "hotjar.com", "hotjar.io", "fullstory.com", "clarity.ms", "mouseflow.com", "smartlook.com", "logrocket.com",
  "logrocket.io", "quantummetric.com", "contentsquare.net", "glassboxdigital.io", "heapanalytics.com",
  "mixpanel.com", "mxpnl.com", "amplitude.com", "segment.com", "segment.io", "pendo.io", "inspectlet.com",
  "luckyorange.com", "crazyegg.com", "statcounter.com", "chartbeat.com", "parsely.com", "newrelic.com", "nr-data.net",
  // ad tech / tags
  "google-analytics.com", "googletagmanager.com", "doubleclick.net", "googlesyndication.com", "googleadservices.com",
  "adservice.google.com", "facebook.net", "connect.facebook.net", "analytics.tiktok.com", "bat.bing.com",
  "mc.yandex.ru", "yandex.ru", "quantserve.com", "scorecardresearch.com", "adnxs.com", "criteo.com", "criteo.net",
  "taboola.com", "outbrain.com", "pubmatic.com", "rubiconproject.com", "amazon-adsystem.com", "moatads.com",
  "doubleverify.com", "adsafeprotected.com", "iasds01.com", "branch.io", "appsflyer.com", "adjust.com",
  "zemanta.com", "openx.net", "casalemedia.com", "3lift.com", "sharethrough.com", "media.net", "adform.net",
  "bidswitch.net", "smartadserver.com", "teads.tv", "lijit.com", "sovrn.com", "id5-sync.com", "liveramp.com",
  "rlcdn.com", "tapad.com", "crwdcntrl.net", "bluekai.com", "demdex.net", "omtrdc.net", "everesttech.net",
];
const KIND = new Map([...TAGS.map((h) => [h, "tag"]), ...FINGERPRINTERS.map((h) => [h, "fingerprinter"])]);

/** "fingerprinter", "tag" or null for a hostname (matched on it and each parent domain). */
function knownHost(host) {
  host = String(host || "").toLowerCase();
  for (let h = host; h; ) {
    const kind = KIND.get(h);
    if (kind) return kind;
    const dot = h.indexOf(".");
    if (dot < 0) break;
    h = h.slice(dot + 1);
  }
  return null;
}

const URL_IN_FRAME = /\(?((?:https?|blob):[^\s()]+?):\d+:\d+\)?\s*$/;
const ErrorCtor = Error;

/** One per proxied document: attribution and scores for the scripts running in it. */
export class Attribution {
  /** `client`: the document's Scramjet client. `report(kind, script, detail)`: debug sink. */
  /** `shared`: script URL -> reason, shared by every document, so a script flagged in a page is
   *  flagged in the iframes it makes too. */
  constructor(client, { report = null, mode = "smart", shared = new Map() } = {}) {
    this.client = client;
    this.shared = shared;
    this.report = report;
    this.mode = mode; // "smart": trackers only; "all": every caller treated as a tracker; "none"
    this.prefix = (() => {
      try {
        return client.context.prefix.href;
      } catch {
        return location.origin + "/";
      }
    })();
    this.scripts = new Map(); // key -> { url, host, families:Set, counters:{}, flagged, light, why }
    this.probes = 0;
    this.decoded = new Map(); // frame URL -> decoded script URL
    this.flaggedCount = 0;
    this.hotCount = 0; // flagged scripts that switch on the hot-path checks
    let docHost = "";
    try {
      docHost = new URL(client.url.href).hostname;
    } catch {}
    // A whole document served by a tracker (ThreatMetrix and iovation run in their own iframes).
    this.documentIsTracker = knownHost(docHost) === "fingerprinter";
    this.documentUrl = (() => {
      try {
        return client.url.href;
      } catch {
        return "";
      }
    })();
  }

  decode(frameUrl) {
    let url = this.decoded.get(frameUrl);
    if (url !== undefined) return url;
    url = frameUrl;
    try {
      if (frameUrl.startsWith(this.prefix)) url = this.client.unrewriteUrl(frameUrl);
    } catch {}
    if (this.decoded.size > 500) this.decoded.clear();
    this.decoded.set(frameUrl, url);
    return url;
  }

  /** The page script that called into the interceptor running now, as a script record. */
  caller() {
    const limit = ErrorCtor.stackTraceLimit;
    ErrorCtor.stackTraceLimit = 16;
    const stack = new ErrorCtor().stack || "";
    ErrorCtor.stackTraceLimit = limit;
    const lines = stack.split("\n");
    for (let i = 1; i < lines.length; i++) {
      const m = URL_IN_FRAME.exec(lines[i]);
      if (!m) continue;
      const frame = m[1];
      // Shadow's own code (this module, Scramjet's runtime) isn't under the proxy prefix.
      if (!frame.startsWith(this.prefix) && !frame.startsWith("blob:")) continue;
      return this.record(this.decode(frame.split("#")[0]));
    }
    return this.record(this.documentUrl || "inline");
  }

  record(url) {
    const key = url.split("?")[0];
    let rec = this.scripts.get(key);
    if (rec) return rec;
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {}
    rec = { url: key, host, families: new Set(), counters: Object.create(null), flagged: false, light: false, why: "" };
    const kind = knownHost(host);
    if (this.documentIsTracker) this.flag(rec, "tracker document");
    else if (kind === "fingerprinter") this.flag(rec, "known fingerprinting vendor");
    else if (this.shared.has(key)) this.flag(rec, this.shared.get(key));
    else if (kind === "tag") this.flag(rec, "known analytics/ad tag", true);
    this.scripts.set(key, rec);
    if (this.scripts.size > 400) this.scripts.delete(this.scripts.keys().next().value);
    return rec;
  }

  /** `light`: a tag (see TAGS), flagged without switching on the hot-path checks. */
  flag(rec, why, light = false) {
    if (rec.flagged && !(rec.light && !light)) return;
    if (!rec.flagged) this.flaggedCount++;
    rec.flagged = true;
    rec.light = light;
    rec.why = why;
    if (!light) this.hotCount++;
    if (light) return this.report?.("tag", rec.url, why);
    if (!this.shared.has(rec.url)) {
      this.shared.set(rec.url, why);
      if (this.shared.size > 2000) this.shared.delete(this.shared.keys().next().value);
    }
    this.report?.("tracker", rec.url, why);
  }

  /** Record that the current caller touched an API family; returns the caller's record. */
  touch(family, rec = this.caller()) {
    if (!rec.families.has(family)) {
      rec.families.add(family);
      if ((!rec.flagged || rec.light) && rec.families.size >= FLAG_AT) this.flag(rec, `uses ${[...rec.families].join(", ")}`);
    }
    return rec;
  }

  /** Count-based families (Englehardt & Narayanan): the family counts once `n` reaches `threshold`. */
  count(family, threshold, rec = this.caller()) {
    const n = (rec.counters[family] = (rec.counters[family] || 0) + 1);
    if (n >= threshold) this.touch(family, rec);
    return rec;
  }

  /** Whether the current caller should be given the tracker-facing value. */
  isTracker(rec) {
    if (this.mode === "all") return true;
    if (this.mode === "none") return false;
    return (rec || this.caller()).flagged;
  }

  /** Cheap check for hot paths: no stack walk unless a fingerprinter here is flagged already. */
  maybeTracker() {
    if (this.mode === "all") return true;
    if (this.mode === "none" || this.hotCount === 0) return false;
    const rec = this.caller();
    return rec.flagged && !rec.light;
  }

  /**
   * Whether an explicit probe (getTimezoneOffset, resolvedOptions...) is worth attributing. Date
   * libraries call getTimezoneOffset constantly, so after the first few hundred calls in a
   * document only a flagged fingerprinter keeps the stack walks going.
   */
  worthProbing() {
    if (this.mode !== "smart") return true;
    return ++this.probes <= 300 || this.hotCount > 0;
  }

  summary() {
    return [...this.scripts.values()]
      .filter((r) => r.families.size || r.flagged)
      .map((r) => ({ script: r.url, tracker: r.flagged, why: r.why, families: [...r.families].join(", ") }));
  }
}

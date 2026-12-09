# Fingerprint shield (experimental)

An opt-in setting (Settings → Fingerprint Shield, key `fingerprint-shield`, off by default) that
makes every Shadow user look like the same generic browser to the sites they open through Shadow.
Shadow already hides the user's IP (traffic leaves from the server) and gives everyone the same
TLS/HTTP fingerprint (the libcurl/epoxy transport makes the connections, not the browser). The
shield closes the third channel, the browser fingerprint, so a tracker sees one crowd of Shadow
users rather than one person per device.

Code: `public/assets/js/fingerprint-shield.js` (install + per-document interceptors),
`fp-profile.js` (the profile), `fp-attribution.js` (who is calling, who is a tracker),
`fp-worker.js` (workers), `fp-egress.js` (outgoing-request scrubber). Wired in `tabs.js`
(`onDocument`, `shieldWorkers`, `applyLetterbox`, the `requestFilter` handler) and
`src/client/proxy-entry.js` (the request hook). Server: `GET /v1/api/egress` in `index.js`.

It never touches Shadow's own pages or the ad partner's scripts: it only runs inside proxied
documents (Scramjet's `onDocument`) and on requests those documents make.

## Design, and the research behind it

**Uniform, not random.** Brave "farbles" (small per-site, per-session noise, so a user looks
different everywhere); Tor Browser and Firefox's resistFingerprinting make everyone look the
same. Behind one exit IP and one TLS fingerprint, looking identical to every other Shadow user is
the stronger position, so the shield uses one profile: the commonest value for each attribute on
the desktop web (Windows, Chrome, 8 cores, 8 GB, 1920x1080 at 24-bit, en-US; Gómez-Boix et al.,
*Hiding in the Crowd*, WWW 2018 and AmIUnique's 5.7M-fingerprint dataset), for the engine that is
really running. A Chromium build claims Chrome on Windows with its real major version, Firefox
claims Firefox on Windows, Safari claims Safari on macOS. The engine is never faked: feature
tests, error messages and CSS support can't lie, and that is the first thing inconsistency
scanners check.

**Consistent everywhere.** Vastel et al. (*FP-Scanner*, USENIX Security 2018) showed that almost
every countermeasure is caught by the inconsistencies it creates, and that the inconsistencies
can give the real values away. So every surface derives from `fp-profile.js`: UA, client hints,
`navigator.platform`, HTTP headers, screen, window, media queries, GPU strings, languages. The
same profile is installed in the window, in every same-origin iframe it makes (Scramjet hooks
them, which reaches `onDocument`) and in every worker, blob workers included (a preamble placed
ahead of Scramjet in the worker's inject scripts), because CreepJS's most effective check is
comparing the window with an iframe and a worker.

**Undetectable patching.** CreepJS and the commercial bot sensors (HUMAN/PerimeterX, DataDome,
Akamai) look for tampering: `Function.prototype.toString` output, property descriptors, key
order, `prototype` on methods, getter names. Every interceptor goes through Scramjet's
`Proxy`/`Trap`, which install over the native member at its owner without deleting it and keep its
name, length, descriptor shape and native `toString`. The worker preamble, which runs before
Scramjet, does the same itself. Objects returned to pages are created in the page's realm.

**Per-caller values where pages need the real one.** Some values have legitimate uses. A
calendar needs the user's timezone. For those the shield decides per call, by attributing the call
to a script (`fp-attribution.js`):

- Known vendors by registrable domain: Fingerprint (FingerprintJS Pro), LexisNexis ThreatMetrix,
  TransUnion iovation, HUMAN/PerimeterX, DataDome, Sift, Forter, Riskified, SEON, Kount, BioCatch,
  NuData, Arkose, Akamai/Imperva/Kasada bot managers. Session replay and the big ad/analytics
  tags are on a second list: they get the exit's timezone from the explicit probes, but don't
  switch on the per-call checks in hot paths (`Date` getters, `performance.now`), which would cost
  a stack walk per call on nearly every site. What they send is covered by the scrubber.
- Behaviour, for everything else, including first-party copies of those scripts. Iqbal, Englehardt
  and Shafiq (*Fingerprinting the Fingerprinters / FP-Inspector*, IEEE S&P 2021) found the
  separating feature is touching many distinct fingerprinting API families. Englehardt and
  Narayanan (*Online Tracking: A 1-million-site Measurement*, CCS 2016) gave the concrete patterns:
  text read back from a canvas nobody sees, 50+ fonts tried on one canvas, an offline audio graph
  with an oscillator, a data-channel-only peer connection. A script that hits 4 distinct families
  is flagged for the page's life, and in the iframes and workers it creates.

Attribution reads the stack inside the interceptor: the first frame under Scramjet's prefix is the
calling script, and decoding its URL names the real script.

**Timezone: the exit's, not UTC.** Tor reports UTC. That is a signature of its own, and
Fingerprint Pro's VPN detection flags any browser whose timezone doesn't match its IP's
(`timezone_mismatch`). The IP trackers see is Shadow's, so flagged scripts get the timezone of
the exit server (`SHADOW_EGRESS_TZ`). They get it from every API: `Intl` default options and
`resolvedOptions()`, `getTimezoneOffset`, the local `Date` getters, `Date#toString`/`toTimeString`
and their zone names, `Date()`, `new Date(y, m, …)`, `toLocale*String`, `Temporal.Now.timeZoneId`.
The page's own code keeps the user's zone. Modes: `smart` (default), `egress` (everyone gets the
exit's, the Tor-style strict option), `real`.

**Egress scrubber.** Some scripts read a real value before anything flags them. Most analytics
tags read the timezone and screen once and beacon them. Every request a proxied page makes passes
through Scramjet's fetch hook in the shell, where the real values are known (the shell is never
shielded). `fp-egress.js` rewrites them to the profile's in the URL, headers and text bodies:
the IANA zone, its localized long name, the GMT offset, `WxH` screen strings, the GPU renderer,
the UA, the platform and the language list. It handles raw, percent-encoded, form-encoded and
JSON-escaped forms, and never touches cookies or `Authorization`. Hashed payloads get past it;
that is what the read-time layers are for.

## Signals

| Signal | What trackers do | What the shield returns |
|---|---|---|
| User agent, `appVersion`, `platform`, `vendor`, `oscpu`, `buildID` | read | profile (Windows/Chrome with real major) |
| UA client hints (`userAgentData`, `getHighEntropyValues`, `Sec-CH-UA-*`) | read / server-side | profile platform, platformVersion 19.0.0, x86/64, real brands |
| `hardwareConcurrency`, `deviceMemory` | read (most stable attrs per UCSD WWW'26) | 8 / 8 |
| `languages`, `language`, `Accept-Language`, `Intl` default locale | read / server-side | `en-US,en` (or the exit's `SHADOW_EGRESS_LANG`) |
| Timezone (all Date/Intl/Temporal paths) | read, compared with IP geolocation | trackers: exit's zone; site code: real (mode `smart`) |
| Screen (`width`…`availLeft`, depth, `isExtended`, orientation), `devicePixelRatio` | read | 1920x1080, avail 1920x1040, 24-bit, DPR 1 |
| `outerWidth/Height`, `screenX/Y` | read (FPJS screenFrame) | maximised window on that screen |
| `innerWidth/Height` (viewport) | read, CSS | real, but letterboxed to 200x100 steps (Tor/Mozilla), capped 1800x900; off in split view |
| Media queries (`matchMedia`): device-width/height/aspect, resolution, colour, gamut, HDR, prefers-*, forced/inverted colours, pointer/hover | read | profile (light, no-preference, srgb, fine/hover); viewport features real |
| Canvas read-back (`toDataURL`, `toBlob`, `getImageData`, `convertToBlob`) | hash of text/emoji drawn off screen | blank result of the same size when the canvas holds text or a texture-less WebGL drawing and isn't visible, or the caller is flagged; on-screen canvases and image work are real |
| WebGL renderer/vendor (debug info) | read | ANGLE Intel UHD 620 / D3D11 |
| WebGL limits, extensions | read (FPJS webGlExtensions) | min(real, profile), real ∩ profile list; GPU timer queries removed (DrawnApart) |
| WebGL `readPixels` | hash of a rendered scene | zeros for an invisible, texture-less drawing; GPU compute with uploaded textures is real |
| WebGPU adapter info | read | intel / gen-9 |
| Installed fonts (span width probes, `getBoundingClientRect`) | measure "'Font', fallback" vs fallback | measured in the shell with installed fonts dropped: every user has none beyond generics and web fonts; page-loaded web fonts real |
| Canvas `measureText` font probing | many fonts on one context | same, once a context tries 20+ families (or a flagged caller) |
| `FontFace` with `local()` | load success = installed | local sources dropped: always fails like an absent font |
| `queryLocalFonts` | enumerate | `NotAllowedError` |
| Audio (OfflineAudioContext oscillator → compressor) | hash of rendered samples | deterministic synthetic signal from the oscillator settings (identical for everyone); renders with decoded audio/media are real |
| `AudioContext` sampleRate, base/output latency, maxChannelCount | read | 48000 (really forced, browser resamples), 0.01, 0, 2 |
| Analyser read-outs (2016-style probe) | hash | silence for flagged callers |
| WebRTC | ICE candidates leak the real IP; ThreatMetrix uses its own TURN server (`aa.online-metrix.net`) | no ICE servers, relay-only: no connection leaves the proxy (calls don't connect with the shield on) |
| Battery | read | charging, level 1 |
| `navigator.connection` | read; `type` exists only on ChromeOS/Android | 4g / 50 ms / 10 Mbps; ChromeOS-only members removed |
| `storage.estimate()` | quota ≈ disk size, detects incognito | fixed quota, usage 0 |
| `performance.memory.jsHeapSizeLimit` | read | 4294705152 |
| Permissions states, `Notification.permission` | read (shared Shadow origin would leak other sites' grants) | a fresh profile's defaults |
| `speechSynthesis.getVoices()` | OS voice list | only Chrome's network voices |
| `keyboard.getLayoutMap()` | layout | `NotAllowedError` |
| `enumerateDevices()` | device counts | at most one of each kind |
| `doNotTrack`, `DNT`, `Sec-GPC` | read / header | null / dropped (DNT set is the minority) |
| `performance.now()` | timing side channels (DrawnApart, CPU benchmarks) | 1 ms for flagged callers |
| Raw values in outgoing requests | beacons | rewritten to the profile's (egress scrubber) |

## Known gaps

- **CSS-only fingerprinting.** Trampert et al. (*Cascading Spy Sheets*, NDSS 2025) and Lin et al.
  (*StylisticFP*, IEEE S&P 2023) fingerprint with container queries, `calc()`/trig precision,
  `@supports` and `@media` alone, reporting via conditional `url()` loads. Letterboxing covers the
  viewport part. The paper's defence (load every conditional `url()` up front so the server can't
  tell which applied) isn't implemented. It would need the preloaded responses cached in front of
  the proxy's transport.
- **Generic font metrics and emoji glyph sizes.** The widths of `serif`/`sans-serif`/`monospace`/
  `system-ui` themselves, and of emoji, differ per OS (FingerprintJS `fontPreferences`, CreepJS
  emoji DOMRects). Making them identical needs engine-level font control.
- **Hashed payloads** of values read before a script is flagged get past the scrubber.
  **WebSocket** messages aren't scrubbed (only HTTP requests pass through the hook).
- Timing attacks by unflagged scripts. Touch-event presence on touch devices (`'ontouchstart' in
  window`). Connected gamepads (left real so games work).
- `blob:` module workers fail under Scramjet here with the shield off too, so their preamble path
  is untested.
- Anti-bot checks (HUMAN, Arkose, Cloudflare) see a consistent but rarer profile, a blank canvas
  and a synthetic audio hash, and may challenge more often. The setting says so.

## Configuration

| | |
|---|---|
| `fingerprint-shield` (setting) | on/off, default off |
| `fingerprint-shield-timezone` (setting) | `smart` (default), `egress`, `real` |
| `SHADOW_EGRESS_TZ` (env) | IANA zone of the exit IP, default `America/New_York`. Set it per mirror |
| `SHADOW_EGRESS_LANG` (env) | language for the exit's country, default `en-US` |

Debugging: with the `debug-leaks` setting on, the console logs `[shield]` lines (trackers flagged
and why, canvas/audio substitutions, scrubbed requests, workers). `tabs.shieldReport()` prints a
table of what the current tab's scripts touched.

## Testing

`test/fingerprint-shield.test.mjs`: unit tests for the profile, attribution, scrubber and worker
preamble always run. The browser test runs the real server and a proxied fixture page
(`test/fixtures/fingerprint-shield/`) in Chrome as a user in Indianapolis with a Spanish locale on
a 1366x768 screen, with the shield off and on. It checks the tracker's values in the window, an
iframe and a blob worker, the site's own timezone, tamper checks, the scrubbed beacons, and that an
ordinary page (dates, Intl, visible canvas, GPU compute, decoded audio, workers) behaves
identically. Needs `playwright-core`:

```sh
SHADOW_TEST_CHROMIUM=$(which google-chrome) node --test test/fingerprint-shield.test.mjs
SHADOW_TEST_OBFUSCATE=1 SHADOW_TEST_CHROMIUM=$(which google-chrome) node --test test/fingerprint-shield.test.mjs
```

Also verified by hand with FingerprintJS v4 through the proxy. Two users who differ in timezone
(Indianapolis/Tokyo), locale (es-MX/ja-JP), screen (1366x768@1x / 2560x1440@2x) and cores (4/12)
get different visitor IDs with the shield off (6 differing components) and the same visitor ID
with it on.

## Sources

- Iqbal, Englehardt, Shafiq. *Fingerprinting the Fingerprinters: Learning to Detect Browser Fingerprinting Behaviors* (FP-Inspector). IEEE S&P 2021. https://arxiv.org/abs/2008.04480
- Englehardt, Narayanan. *Online Tracking: A 1-million-site Measurement and Analysis*. CCS 2016. https://webtransparency.cs.princeton.edu/webcensus/
- Vastel, Laperdrix, Rudametkin, Rouvoy. *FP-Scanner: The Privacy Implications of Browser Fingerprint Inconsistencies*. USENIX Security 2018. https://www.usenix.org/conference/usenixsecurity18/presentation/vastel
- Gómez-Boix, Laperdrix, Baudry. *Hiding in the Crowd*. WWW 2018. https://hal.archives-ouvertes.fr/hal-01718234
- Laor et al. *DRAWNAPART: A Device Identification Technique based on Remote GPU Fingerprinting*. NDSS 2022. https://arxiv.org/abs/2201.09956
- Trampert, Weber, Gerlach, Rossow, Schwarz. *Cascading Spy Sheets*. NDSS 2025. https://www.ndss-symposium.org/ndss-paper/cascading-spy-sheets-exploiting-the-complexity-of-modern-css-for-email-and-browser-fingerprinting/
- Lin et al. *StylisticFP* (browser fingerprinting without JavaScript APIs). IEEE S&P 2023. https://par.nsf.gov/servlets/purl/10425906
- Server-side fingerprinting with Fingerprint Pro (UCSD). WWW 2026. https://www.sysnet.ucsd.edu/~voelker/pubs/server-fp-www26.pdf
- Brave fingerprinting protections (farbling). https://github.com/brave/brave-browser/wiki/Fingerprinting-Protections
- Tor Browser anti-fingerprinting (letterboxing, UTC). https://tb-manual.torproject.org/anti-fingerprinting/ and https://wiki.mozilla.org/Security/Fingerprinting
- Fingerprint Smart Signals (VPN detection by timezone mismatch). https://docs.fingerprint.com/docs/smart-signals-reference
- ThreatMetrix profiling tag (TURN beacon to `aa.online-metrix.net`). https://docs.worldpay.com/access/products/fraudsight/device-data/web-tmx
- CreepJS (lie detection: toString, iframe and worker comparisons). https://github.com/abrahamjuliot/creepjs
- FingerprintJS entropy sources. https://github.com/fingerprintjs/fingerprintjs

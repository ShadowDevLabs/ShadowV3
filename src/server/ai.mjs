import { clientKey } from "./ratelimit.js";

const AI_ROLES = new Set(["user", "assistant"]); // no client system prompts: the server's is fixed
// Without uploads: typed text and one screenshot. With them (plans with `uploads`): more images, PDFs,
// and text files the page pastes in as text, hence the bigger text budget.
const LIMITS = {
  basic: { text: 40_000, images: 1, files: 0 }, // text in characters across all messages (~10k tokens)
  uploads: { text: 120_000, images: 5, files: 4 }, // screenshot + 4 uploaded images; files are PDFs
};
const IMAGE_URL = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
const PDF_URL = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // the page sends JPEGs at most 1600px across, well under this
const MAX_PDF_BYTES = 4 * 1024 * 1024;
// What a file's first bytes must be. The declared type is only a claim: an .exe renamed to .pdf
// still starts "MZ". Nothing here is stored or opened on our side; it goes on to the AI provider.
const MAGIC = {
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
  pdf: (b) => b.toString("latin1", 0, 5) === "%PDF-",
};
// PDF features that run or carry things (scripts, launch actions, attached files, forms that submit).
// Names inside compressed object streams can hide from this, so it's a filter, not a guarantee.
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA|SubmitForm|ImportData)\b/;

const decodedSize = (b64) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

/** A data: URL image that really is the image type it claims, within the size cap. */
function imageOk(url) {
  const m = IMAGE_URL.exec(url);
  if (!m || decodedSize(m[2]) > MAX_IMAGE_BYTES) return false;
  return MAGIC[m[1]](Buffer.from(m[2].slice(0, 24), "base64"));
}

/** A data: URL PDF that really is a PDF, within the size cap, with no scripts or attached files. */
function pdfOk(url) {
  const m = PDF_URL.exec(url);
  if (!m || decodedSize(m[1]) > MAX_PDF_BYTES) return false;
  const bytes = Buffer.from(m[1], "base64");
  return MAGIC.pdf(bytes) && !PDF_ACTIVE.test(bytes.toString("latin1"));
}

/** A file name safe to pass on: no folders, control characters or odd symbols, and not too long. */
const cleanFilename = (name) => name.replace(/^.*[\\/]/, "").replace(/[^\w .()+-]/g, "_").slice(0, 120) || "file";

// What the AI page offers. Anything else would let a script pick a pricier model on our keys.
// `vision`: takes screenshots. Checked against WaveAI with a coloured test image: GLM 5.4 can't see
// it (it guesses), every other model here names the colour.
// `files`: reads PDFs (WaveAI says GLM 5.3 Flash takes no file input). Both checked with test files.
// `tier`: the lowest plan (AI_TIERS) that may use it; none means everyone. `name`, `logo`: for those,
// as in ai.html, where shadow://premium shows them.
export const AI_MODELS = {
  "deepseek/deepseek-v4.1-flash-1017": { vision: true, files: true },
  "zhipu/glm-5.3-flash": { vision: true, files: false },
  "qwen/qwen4-35b-a3b": { vision: true, files: true },
  "anthropic/claude-haiku-5.5": { vision: true, files: true },
  "x-ai/grok-4.3": { vision: true, files: true, tier: "booster", name: "Grok 4.3", logo: "grok" },
  "moonshotai/kimi-k3": { vision: true, files: true, tier: "booster", name: "Kimi K3", logo: "kimi" },
  "zhipu/glm-5.4": { vision: false, files: true, tier: "plus", name: "GLM 5.4", logo: "glm" },
  "openai/gpt-6.2-sol": { vision: true, files: true, tier: "premium", name: "GPT 6.2 Sol", logo: "openai" },
};

// Shadow AI plans, lowest first. `feature`: the account perk that grants it (set per Discord role in
// the accounts admin panel); someone with several gets the highest. Reaching either `perDay` or
// `tokensPerDay` (tokens as WaveAI counts them: prompt, uploads and answer) waits for the reset.
// `maxTokens` caps one answer. `uploads`: images and PDFs, and the bigger text budget for files.
export const AI_TIERS = {
  free: { rank: 0, name: "Free", perMinute: 3, perDay: 10, tokensPerDay: null, maxTokens: 1536, uploads: false },
  booster: { rank: 1, name: "Booster", feature: "aiBoost", perMinute: 6, perDay: 20, tokensPerDay: 30_000, maxTokens: 2048, uploads: false },
  plus: { rank: 2, name: "Shadow Plus", feature: "aiPlus", perMinute: 10, perDay: 40, tokensPerDay: 80_000, maxTokens: 4096, uploads: true },
  premium: { rank: 3, name: "Shadow Premium", feature: "aiPremium", perMinute: 15, perDay: 70, tokensPerDay: 175_000, maxTokens: 4096, uploads: true },
};

/** Whether `tier` (a key of AI_TIERS) may use `model` (a key of AI_MODELS). */
export const tierAllows = (tier, model) => AI_TIERS[tier].rank >= AI_TIERS[AI_MODELS[model].tier ?? "free"].rank;

/** The highest plan `allowed(feature)` grants. */
export async function aiTierOf(allowed) {
  for (const tier of ["premium", "plus", "booster"]) if (await allowed(AI_TIERS[tier].feature).catch(() => false)) return tier;
  return "free";
}

const hasPart = (messages, type) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === type));
/** Whether any message carries a screenshot or uploaded image. */
export const hasImages = (messages) => hasPart(messages, "image_url");
/** Whether any message carries an uploaded PDF. */
export const hasFiles = (messages) => hasPart(messages, "file");

/** A clean copy of `messages` (only role, text, inline images and, with `uploads`, inline PDFs) if it is a
 * safe chat for the AI provider, else null. Attachments must be inline: a remote URL would have the
 * provider fetch anything for whoever calls us. Rebuilding drops any extra fields a script adds. */
export function checkAiMessages(messages, uploads = false) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 30) return null;
  const max = uploads ? LIMITS.uploads : LIMITS.basic;
  let text = 0, images = 0, files = 0;
  const clean = [];
  for (const m of messages) {
    if (!AI_ROLES.has(m?.role)) return null;
    const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (!Array.isArray(parts) || parts.length === 0 || parts.length > 12) return null;
    const content = [];
    for (const part of parts) {
      if (part?.type === "text" && typeof part.text === "string") {
        text += part.text.length;
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image_url" && m.role === "user" && typeof part.image_url?.url === "string" && imageOk(part.image_url.url)) {
        images++;
        content.push({ type: "image_url", image_url: { url: part.image_url.url } });
      } else if (
        part?.type === "file" && m.role === "user" &&
        typeof part.file?.filename === "string" && part.file.filename.length <= 200 &&
        typeof part.file.file_data === "string" && pdfOk(part.file.file_data)
      ) {
        files++;
        content.push({ type: "file", file: { filename: cleanFilename(part.file.filename), file_data: part.file.file_data } });
      } else return null;
    }
    clean.push({ role: m.role, content: typeof m.content === "string" ? m.content : content });
  }
  return text <= max.text && images <= max.images && files <= max.files ? clean : null;
}

/** Who a request counts against: the signed-in account, else the IP. An IPv6 client usually owns a
 * whole /64, so it counts as one: otherwise every request could come from a fresh address. */
export function aiClient(ip, userId) {
  return userId ? "u:" + userId : clientKey(ip);
}

const DAY = 86_400_000;

/** "5h 12m" (or "12m") until `ms` from now. */
const resetsIn = (ms) => {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

/** Per-client and server-wide limits on AI requests. `take(client, tier)` reserves one request
 * and returns a release function (its `left` is the client's remaining messages today, `tokensLeft`
 * its remaining tokens if the tier has a token budget), or an error message when a limit is hit.
 * `perMinute`/`perDay` are the base caps; `tiers` (name -> caps) override them for a named tier,
 * and can add `tokensPerDay`: hitting either it or `perDay` waits for the client's 24-hour window
 * to reset, and `release.spend(tokens)` counts what a request used. The server-wide daily budget
 * holds however many accounts or addresses a caller cycles through. */
export function aiLimiter({ perMinute, perDay, tiers = {}, globalPerDay, perClientInFlight, globalInFlight, now = Date.now }) {
  const capsOf = (tier) => {
    const t = (tier && Object.hasOwn(tiers, tier) && tiers[tier]) || {};
    return { perMinute: t.perMinute ?? perMinute, perDay: t.perDay ?? perDay, tokensPerDay: t.tokensPerDay ?? Infinity };
  };
  const minute = new Map(), day = new Map(), inFlight = new Map(); // client -> [windowStart, count, tokens] / count
  let global = [0, 0], running = 0;
  const bump = (map, client, windowMs, max) => {
    const t = now(), e = map.get(client);
    if (e && t - e[0] < windowMs && e[1] >= max) return false;
    if (!e || t - e[0] >= windowMs) map.set(client, [t, 1, 0]);
    else e[1]++;
    return true;
  };
  // Bounded memory without resetting anyone's count: drop only windows that have ended.
  const prune = (map, windowMs) => {
    if (map.size < 50_000) return;
    const t = now();
    for (const [k, e] of map) if (t - e[0] >= windowMs) map.delete(k);
  };
  return {
    /** Today's usage for the page's usage card, without reserving anything. `tokensPerDay` is null
     * without a token budget; `resetsIn` (ms) is null until the client's first message of the window. */
    usage(client, tier) {
      const { perDay, tokensPerDay } = capsOf(tier);
      const t = now(), e = day.get(client);
      const live = e && t - e[0] < DAY;
      return {
        messages: live ? e[1] : 0,
        perDay,
        tokens: live ? e[2] : 0,
        tokensPerDay: tokensPerDay === Infinity ? null : tokensPerDay,
        resetsIn: live ? e[0] + DAY - t : null,
      };
    },
    take(client, tier) {
      const { perMinute, perDay, tokensPerDay } = capsOf(tier);
      if (running >= globalInFlight) return "AI is busy; try again shortly.";
      if ((inFlight.get(client) ?? 0) >= perClientInFlight) return "Wait for your last answer first.";
      const t = now();
      if (t - global[0] >= DAY) global = [t, 0];
      if (global[1] >= globalPerDay) return "AI is out of requests for today; try again tomorrow.";
      if (!bump(minute, client, 60_000, perMinute)) return "You're sending messages too fast; wait a minute.";
      const today = day.get(client);
      const resets = today && t - today[0] < DAY ? ` It resets in ${resetsIn(today[0] + DAY - t)}.` : "";
      // Checked before the day's count goes up, so a refused request doesn't use a message.
      if (resets && today[2] >= tokensPerDay) return "You've used today's AI allowance." + resets;
      if (resets && today[1] >= perDay) return "You've used today's AI messages." + resets;
      bump(day, client, DAY, Infinity);
      const entry = day.get(client);
      const left = perDay - entry[1];
      const tokensLeft = tokensPerDay === Infinity ? undefined : Math.max(0, tokensPerDay - entry[2]);
      const dayStart = entry[0], globalStart = global[0];
      prune(minute, 60_000);
      prune(day, DAY);
      global[1]++;
      running++;
      inFlight.set(client, (inFlight.get(client) ?? 0) + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        running--;
        const n = inFlight.get(client) - 1;
        n ? inFlight.set(client, n) : inFlight.delete(client);
      };
      release.left = left; // messages this client has left today
      release.tokensLeft = tokensLeft; // tokens left before this request, or undefined without a budget
      // Counts a request's tokens against the client's day (not a window that has since reset).
      release.spend = (tokens) => {
        const e = day.get(client);
        if (e && e[0] === dayStart && Number.isFinite(tokens) && tokens > 0) e[2] += tokens;
      };
      // Gives back the day's message (not the per-minute one) when no answer came.
      release.refund = () => {
        const e = day.get(client);
        if (e && e[0] === dayStart && e[1] > 0) e[1]--;
        if (global[0] === globalStart && global[1] > 0) global[1]--;
      };
      return release;
    },
  };
}

/** API keys taken in turns. A key refused for its own reasons (bad, revoked, out of credit) `strikes`
 * times in a row is dropped until restart. 429s and outages don't count: they pass. */
export function aiKeyPool(keys, strikes = 3) {
  const live = keys.map((key, i) => ({ key, n: i + 1, fails: 0, dead: false }));
  let turn = 0;
  return {
    /** The keys to try for one request, in order. */
    order() {
      const alive = live.filter((k) => !k.dead);
      const first = turn++ % (alive.length || 1);
      return [...alive.slice(first), ...alive.slice(0, first)];
    },
    report(k, status) {
      if (status === 401 || status === 402 || status === 403) {
        if (++k.fails >= strikes && !k.dead) {
          k.dead = true;
          console.error(`[ai] key #${k.n} refused ${strikes} times in a row (last ${status}): not used again until restart`);
        }
      } else if (status < 400) k.fails = 0;
    },
  };
}

import { isIPv6 } from "node:net";

const AI_ROLES = new Set(["user", "assistant"]); // no client system prompts: the server's is fixed
const AI_MAX_TEXT = 40_000; // characters across all messages (~10k tokens)
const AI_MAX_IMAGES = 1; // the page attaches one screenshot per message
const IMAGE_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

/** A clean copy of `messages` (only role, text and inline screenshots) if it is a safe chat for the
 * AI provider, else null. Images must be inline: a remote URL would have the provider fetch anything
 * for whoever calls us. Rebuilding drops any extra fields a script adds (tool calls, cache hints...). */
// What the AI page offers. Anything else would let a script pick a pricier model on our keys.
// `vision`: takes screenshots. Checked against WaveAI: Qwen 3.8 27B refuses images.
export const AI_MODELS = {
  "zhipu/glm-5.3-flash": { vision: true },
  "qwen/qwen3.8-27b": { vision: false }, // WaveAI refuses its images
  "deepseek/deepseek-v4.1-flash-1017": { vision: false },
  "moonshotai/kimi-k2.7-code": { vision: false },
};

/** Whether any message carries a screenshot. */
export const hasImages = (messages) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"));

export function checkAiMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 30) return null;
  let text = 0, images = 0;
  const clean = [];
  for (const m of messages) {
    if (!AI_ROLES.has(m?.role)) return null;
    const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (!Array.isArray(parts) || parts.length === 0 || parts.length > 4) return null;
    const content = [];
    for (const part of parts) {
      if (part?.type === "text" && typeof part.text === "string") {
        text += part.text.length;
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image_url" && m.role === "user" && typeof part.image_url?.url === "string" && IMAGE_URL.test(part.image_url.url)) {
        images++;
        content.push({ type: "image_url", image_url: { url: part.image_url.url } });
      } else return null;
    }
    clean.push({ role: m.role, content: typeof m.content === "string" ? m.content : content });
  }
  return text <= AI_MAX_TEXT && images <= AI_MAX_IMAGES ? clean : null;
}

/** Who a request counts against: the signed-in account, else the IP. An IPv6 client usually owns a
 * whole /64, so it counts as one: otherwise every request could come from a fresh address. */
export function aiClient(ip, userId) {
  if (userId) return "u:" + userId;
  ip = String(ip ?? "").replace(/^::ffff:/, "");
  return isIPv6(ip) ? "6:" + expandV6(ip).slice(0, 4).join(":") : "4:" + ip;
}
function expandV6(ip) {
  const [head, tail = ""] = ip.split("%")[0].split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  return ip.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
}

/** Per-client and server-wide limits on AI requests. `take(client, elevated)` reserves one request
 * and returns a release function (its `left` is the client's remaining messages today), or an error
 * message when a limit is hit. `elevated` clients (the "Higher AI limits" permission) get the
 * `elevated` per-minute/per-day caps instead. The server-wide daily budget
 * holds however many accounts or addresses a caller cycles through. */
export function aiLimiter({ perMinute, perDay, elevated = {}, globalPerDay, perClientInFlight, globalInFlight, now = Date.now }) {
  const tiers = [
    { perMinute, perDay },
    { perMinute: elevated.perMinute ?? perMinute, perDay: elevated.perDay ?? perDay },
  ];
  const minute = new Map(), day = new Map(), inFlight = new Map(); // client -> [windowStart, count] / count
  let global = [0, 0], running = 0;
  const bump = (map, client, windowMs, max) => {
    const t = now(), e = map.get(client);
    if (e && t - e[0] < windowMs && e[1] >= max) return false;
    if (!e || t - e[0] >= windowMs) map.set(client, [t, 1]);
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
    take(client, isElevated = false) {
      const { perMinute, perDay } = tiers[isElevated ? 1 : 0];
      if (running >= globalInFlight) return "AI is busy; try again shortly.";
      if ((inFlight.get(client) ?? 0) >= perClientInFlight) return "Wait for your last answer first.";
      const t = now();
      if (t - global[0] >= 86_400_000) global = [t, 0];
      if (global[1] >= globalPerDay) return "AI is out of requests for today; try again tomorrow.";
      if (!bump(minute, client, 60_000, perMinute)) return "Too many AI requests; wait a minute.";
      if (!bump(day, client, 86_400_000, perDay)) return "Daily AI limit reached; try again tomorrow.";
      const left = perDay - day.get(client)[1];
      const dayStart = day.get(client)[0], globalStart = global[0];
      prune(minute, 60_000);
      prune(day, 86_400_000);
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

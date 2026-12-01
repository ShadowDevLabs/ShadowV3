// How sync combines AI chats from two copies (assets/js/sync.js). No DOM, so it's testable in Node.
const CHAT_TOMBSTONE_DAYS = 60;

/** AI chats are { v, sessions: [{id, updatedAt, ...}], deleted: {id: time} }. Union by id, newest
 * edit wins, deletions win over older edits. */
export function mergeChats(a, b) {
  const deleted = { ...(a?.deleted ?? {}) };
  for (const [id, at] of Object.entries(b?.deleted ?? {})) deleted[id] = Math.max(deleted[id] ?? 0, Number(at) || 0);
  const cutoff = Date.now() - CHAT_TOMBSTONE_DAYS * 86_400_000;
  for (const [id, at] of Object.entries(deleted)) if (at < cutoff) delete deleted[id];
  const byId = new Map();
  for (const s of [...(a?.sessions ?? []), ...(b?.sessions ?? [])]) {
    if (!s || typeof s.id !== "string") continue;
    const have = byId.get(s.id);
    if (!have || (s.updatedAt ?? 0) > (have.updatedAt ?? 0)) byId.set(s.id, s);
  }
  const sessions = [...byId.values()].filter((s) => !(deleted[s.id] >= (s.updatedAt ?? 0))).sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0));
  return { v: 1, sessions, deleted };
}

/** The newest chats that fit in `limit` bytes of JSON (oldest dropped first, from the synced copy only). */
export function fitChats(value, limit) {
  const out = { v: 1, sessions: [], deleted: value?.deleted ?? {} };
  let size = JSON.stringify(out).length;
  for (const s of value?.sessions ?? []) {
    const n = JSON.stringify(s).length + 1;
    if (size + n > limit) break;
    out.sessions.push(s);
    size += n;
  }
  return out;
}


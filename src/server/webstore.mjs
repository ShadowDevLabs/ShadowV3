// Chrome Web Store search and category listings, for shadow://store (public/store/script.js).
//
// The store has no public API. Its pages fill their result lists with one RPC (zTyKYc) through
// Google's batchexecute endpoint, which answers without a session: a search or a category, a page
// size, and the token the previous page ended with. Items come back as arrays; the fields used here
// were mapped from live responses (2026-11): [0] id, [1] icon, [2] name, [3] rating, [4] ratings,
// [6] description, [14] users. (No developer name in these: [19] repeats the name.)

const RPC = "zTyKYc";
const ENDPOINT = "https://chromewebstore.google.com/_/ChromeWebStoreConsumerFeUi/data/batchexecute";
const ID = /^[a-p]{32}$/;

/** A store icon as its original PNG (with transparency), not the JPEG on white the pages ask for. */
export function storeIcon(url, size = 128) {
  if (typeof url !== "string" || !/^https:\/\/lh\d\.googleusercontent\.com\//.test(url)) return url || null;
  return url.replace(/=[^/=]*$/, "") + `=s${size}`;
}

function itemsIn(node, out) {
  if (!Array.isArray(node)) return out;
  if (node.length > 6 && typeof node[0] === "string" && ID.test(node[0]) && typeof node[2] === "string") {
    out.push({
      id: node[0],
      name: node[2],
      icon: storeIcon(node[1]),
      rating: typeof node[3] === "number" ? Math.round(node[3] * 10) / 10 : null,
      ratings: typeof node[4] === "number" ? node[4] : null,
      description: typeof node[6] === "string" ? node[6] : "",
      users: typeof node[14] === "number" ? node[14] : null,
    });
    return out;
  }
  for (const child of node) itemsIn(child, out);
  return out;
}

/**
 * One page of results. `q`: search text, or `cat`: a store category ("productivity/tools").
 * `token`: from the previous page's `next`. Resolves { items, next }.
 */
export async function storeListing({ q, cat, token = null, size = 24 }) {
  const page = token ? [size, token] : [size];
  const request = cat ? [[null, [[3, cat, null, null, 2, page]]]] : [[null, [null, null, null, [q, page]]]];
  const path = cat ? `/category/extensions/${cat}` : `/search/${encodeURIComponent(q)}`;
  const body = "f.req=" + encodeURIComponent(JSON.stringify([[[RPC, JSON.stringify(request), null, "generic"]]]));
  const url = `${ENDPOINT}?rpcids=${RPC}&source-path=${encodeURIComponent(path)}&hl=en&rt=c`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0 (compatible; ShadowStore/1.0)" },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Web Store answered ${res.status}`);
  // rt=c: ")]}'" then lines of [length, json]. The answer is the wrb.fr line for this RPC.
  let data = null;
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith('[["wrb.fr"')) continue;
    const payload = JSON.parse(line)[0]?.[2];
    if (payload) data = JSON.parse(payload);
  }
  if (!data) throw new Error("Unexpected Web Store answer");
  const next = typeof data[2]?.[0] === "string" && /^[\w=-]{10,400}$/.test(data[2][0]) ? data[2][0] : null;
  return { items: itemsIn(data, []), next };
}

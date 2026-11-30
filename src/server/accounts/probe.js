export async function probe(site) {
  try {
    const r = await fetch(site + "/available", {
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    return r.ok && (await r.text()) === "shadow-accounts";
  } catch {
    return false;
  }
}

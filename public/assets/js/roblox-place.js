// Keep IDs as strings: a Roblox place ID can exceed Number.MAX_SAFE_INTEGER.
export function placeIdFrom(input) {
  const value = input.trim();
  const idPattern = /^[1-9]\d{0,18}$/;
  if (idPattern.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !["www.roblox.com", "roblox.com"].includes(url.host) || url.username || url.password) return null;
    const id = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?games\/(\d+)(?:\/|$)/i)?.[1];
    return id && idPattern.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function playerLink(id) {
  return "roblox://placeId=" + id;
}

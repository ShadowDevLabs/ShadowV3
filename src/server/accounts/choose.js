(async () => {
  const main = new URL(document.querySelector("#primary").href);
  let target = document.querySelector("#mirror").href;
  try {
    const response = await fetch(main.origin + "/available", {
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (response.ok && (await response.text()) === "shadow-accounts")
      target = main.href;
  } catch {
    /* The mirror login remains available when the account domain is blocked. */
  }
  location.replace(target);
})();

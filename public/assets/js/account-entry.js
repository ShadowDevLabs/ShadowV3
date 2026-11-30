const entry = document.querySelector(".shadow-account-entry");
try {
  const response = await fetch("/v1/api/account/enabled", {
    cache: "no-store",
  });
  const config = response.ok && (await response.json());
  let reachable = false;
  if (config.enabled) {
    const { probe } = await import("/v1/api/account/probe.js");
    reachable = (await probe(config.primary)) || (await probe(config.fallback));
  }
  if (reachable) {
    entry.hidden = false;
    if (document.body.hasAttribute("data-open-account"))
      location.replace(entry.href);
  } else if (document.body.hasAttribute("data-open-account"))
    document.querySelector("p").textContent =
      "Accounts are unavailable on this mirror.";
} catch {
  if (document.body.hasAttribute("data-open-account"))
    document.querySelector("p").textContent =
      "Could not reach Shadow accounts.";
}

const entry = document.querySelector(".shadow-account-entry");
try {
  const response = await fetch("/v1/api/account/enabled", {
    cache: "no-store",
  });
  const config = response.ok && (await response.json());
  if (document.body.hasAttribute("data-open-account")) {
    // The account wrapper probes the primary and fallback before it mounts the login frame.
    if (config.enabled) location.replace(entry.href);
    else document.querySelector("p").textContent = "Accounts are unavailable on this mirror.";
  } else if (config.enabled) {
    const { probe } = await import("/v1/api/account/probe.js");
    entry.hidden = !((await probe(config.primary)) || (await probe(config.fallback)));
  }
} catch {
  if (document.body.hasAttribute("data-open-account"))
    document.querySelector("p").textContent =
      "Could not reach Shadow accounts.";
}

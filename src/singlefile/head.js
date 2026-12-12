// Single-file build: runs first in every page of the site (the loader puts it after <head>).
// c = { b: folder ("" at the root), w: relay picked by the single file, l: every relay host,
//       s: Shadow's worker paths, r: the loader's URL, k: bridge channel, a: answer the bridge }
(c) => {
  self.__sfb = c.b;
  self.__sfw = c.w;
  self.__sfl = c.l;
  const sw = navigator.serviceWorker;
  if (sw) {
    // Shadow registers its own worker: that's the loader here, which already runs its code.
    const register = sw.register.bind(sw);
    sw.register = (url, options) => {
      try {
        const u = new URL(url, location.href);
        if (u.origin === location.origin && c.s.includes(u.pathname)) return register(c.r, { scope: c.b + "/" });
      } catch {}
      return register(url, options);
    };
  }
  if (!c.a) return;
  // The loader asks the shell to fetch Shadow's server routes through the relay connection.
  const channel = new BroadcastChannel(c.k);
  const answered = new Set();
  const headerList = (h) => {
    const out = [];
    for (const [name, value] of Array.isArray(h) ? h : Object.entries(h || {})) for (const v of [].concat(value)) out.push([name, String(v)]);
    return out;
  };
  channel.onmessage = async (event) => {
    const q = event.data;
    if (q?.r) return void answered.add(q.r);
    if (!q?.q) return;
    // Another open window answers first when this one is in the background.
    if (document.hidden) {
      await new Promise((r) => setTimeout(r, 300));
      if (answered.has(q.q)) return;
    }
    try {
      const tabs = window.tabs;
      if (!tabs) throw new Error("not ready");
      if (!tabs.transport) await tabs.setTransport();
      // The transport doesn't follow redirects (the favicon service sends one): up to five here.
      let url = new URL(q.u);
      let res;
      for (let hop = 0; ; hop++) {
        res = await tabs.transport.request(url, q.m, q.b, q.h, undefined);
        const next = headerList(res.headers).find(([name]) => name.toLowerCase() === "location")?.[1];
        if (hop === 5 || res.status < 300 || res.status > 399 || !next || q.m !== "GET") break;
        try {
          await new Response(res.body).arrayBuffer();
        } catch {}
        url = new URL(next, url);
      }
      const body = res.body == null ? null : await new Response(res.body).arrayBuffer();
      if (answered.has(q.q)) return;
      channel.postMessage({ r: q.q, s: res.status, t: res.statusText || "", h: headerList(res.headers), b: body });
    } catch (error) {
      if (!answered.has(q.q)) channel.postMessage({ r: q.q, e: String(error?.message || error) });
    }
  };
};

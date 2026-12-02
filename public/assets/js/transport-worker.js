import Epoxy from "/epoxy/index.mjs";

let active;
// Requests sharing a relay also share its connection pool and TLS sessions.
function clientFor(wisp) {
  if (active?.wisp !== wisp) {
    const client = new Epoxy({ wisp });
    const ready = client.init().then(() => client).catch(error => {
      if (active?.ready === ready) active = null;
      throw error;
    });
    active = { wisp, ready };
  }
  return active.ready;
}

// Some sites (YouTube) make Epoxy's HTTP/2 client reset the stream with PROTOCOL_ERROR. Those
// requests are retried over libcurl (HTTP/1.1), and the host keeps using libcurl for this session.
const H2_FAILURE = /http2 error|PROTOCOL_ERROR|GOAWAY|frame with invalid size/i;
const viaCurl = new Set();
let curl;
function curlFor(wisp) {
  if (curl?.wisp !== wisp) {
    const ready = import("/libcurl/index.mjs").then(async ({ default: Transport }) => {
      const client = new Transport({ wisp });
      await client.init?.();
      return client;
    }).catch(error => {
      if (curl?.ready === ready) curl = null;
      throw error;
    });
    curl = { wisp, ready };
  }
  return curl.ready;
}
// The wisp WebSocket under every request can be dropped while the tab sits idle (proxies and
// Cloudflare close quiet sockets after a minute or two). Epoxy doesn't reconnect by itself, so every
// later request failed and the user saw "page might be temporarily down" until they reloaded. On a
// failure that isn't the site's own answer, the client is rebuilt on a new socket and the request
// retried once.
const CONNECTION_FAILURE = /websocket|wisp|closed|close frame|connection (reset|refused|aborted)|broken pipe|not connected|mux|stream (was )?closed|channel|timed? ?out|unexpected eof|transport|failed to fetch|network/i;
function resetClient(wisp) {
  if (active?.wisp === wisp) active = null;
  if (curl?.wisp === wisp) curl = null;
}
async function attempt(data, url) {
  if (viaCurl.has(url.host)) return (await curlFor(data.wisp)).request(url, data.method, data.body, data.headers);
  try {
    return await (await clientFor(data.wisp)).request(url, data.method, data.body, data.headers);
  } catch (error) {
    if (!H2_FAILURE.test(String(error?.message ?? error))) throw error;
    const value = await (await curlFor(data.wisp)).request(url, data.method, data.body, data.headers);
    viaCurl.add(url.host);
    return value;
  }
}
async function request(data) {
  const url = new URL(data.url);
  const replayable = !(data.body && typeof data.body.getReader === "function");
  // Up to two retries on a new socket: the first can land while the server is still coming back.
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(data, url);
    } catch (error) {
      if (!replayable || tries >= 2 || !CONNECTION_FAILURE.test(String(error?.message ?? error))) throw error;
      resetClient(data.wisp);
      if (tries) await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

self.onmessage = async ({ data, ports: [port] }) => {
  try {
    if (data.op === "request") {
      const value = await request(data);
      port.postMessage({ value }, value.body instanceof ReadableStream ? [value.body] : []);
      port.close();
      return;
    }
    let client = await clientFor(data.wisp);
    if (data.op === "connect" && client.closed) {
      resetClient(data.wisp);
      client = await clientFor(data.wisp);
    }
    if (data.op === "init") {
      // Also check transferable response streams before selecting this backend.
      const value = new ReadableStream({ start(controller) { controller.close(); } });
      port.postMessage({ value }, [value]);
    } else if (data.op === "connect") {
      const emit = (event, ...args) => port.postMessage({ event, args });
      const [send, close] = client.connect(new URL(data.url), data.protocols, data.headers,
        (...args) => emit("open", ...args), payload => emit("message", payload),
        (...args) => { emit("close", ...args); port.close(); }, err => emit("error", String(err)));
      port.onmessage = async ({ data: command }) => {
        try {
          if ("data" in command) await send(command.data);
          else await close(command.code, command.reason);
        } catch (err) { emit("error", String(err)); }
      };
      return;
    }
  } catch (error) {
    port.postMessage({ error: String(error?.message ?? error) });
  }
  port.close();
};

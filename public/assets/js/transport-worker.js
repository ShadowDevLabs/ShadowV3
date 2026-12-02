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
async function request(data) {
  const url = new URL(data.url);
  const replayable = !(data.body && typeof data.body.getReader === "function");
  if (viaCurl.has(url.host) && replayable) return (await curlFor(data.wisp)).request(url, data.method, data.body, data.headers);
  try {
    return await (await clientFor(data.wisp)).request(url, data.method, data.body, data.headers);
  } catch (error) {
    if (!replayable || !H2_FAILURE.test(String(error?.message ?? error))) throw error;
    const value = await (await curlFor(data.wisp)).request(url, data.method, data.body, data.headers);
    viaCurl.add(url.host);
    return value;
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
    const client = await clientFor(data.wisp);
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

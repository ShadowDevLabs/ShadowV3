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

self.onmessage = async ({ data, ports: [port] }) => {
  try {
    const client = await clientFor(data.wisp);
    if (data.op === "init") {
      // Also check transferable response streams before selecting this backend.
      const value = new ReadableStream({ start(controller) { controller.close(); } });
      port.postMessage({ value }, [value]);
    } else if (data.op === "request") {
      const value = await client.request(new URL(data.url), data.method, data.body, data.headers);
      port.postMessage({ value }, value.body instanceof ReadableStream ? [value.body] : []);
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

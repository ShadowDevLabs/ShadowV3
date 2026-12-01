// Keep Epoxy's TLS work off the shell thread. One worker serves all Shadow tabs.
let thread;
const pending = new Set();

function socketWorker() {
  if (thread) return thread;
  const worker = new Worker("/assets/js/transport-worker.js", { type: "module" });
  worker.onerror = () => {
    if (thread !== worker) return;
    thread = null;
    worker.terminate();
    for (const fail of [...pending]) fail(new Error("Transport worker stopped"));
  };
  thread = worker;
  return worker;
}

function exchange(message, transfers, receive, reject) {
  const worker = socketWorker();
  const { port1, port2 } = new MessageChannel();
  const finish = () => {
    pending.delete(fail);
    port1.close();
  };
  const fail = (error) => {
    finish();
    reject(error);
  };
  pending.add(fail);
  port1.onmessageerror = () => fail(new Error("Unreadable transport response"));
  port1.onmessage = ({ data }) => {
    if (data.error !== undefined) fail(new Error(data.error));
    else receive(data, finish);
  };
  try {
    worker.postMessage(message, [port2, ...transfers]);
  } catch (error) {
    port2.close();
    fail(error);
  }
  return port1;
}

export function threadedTransport(wisp) {
  const call = (message, transfers = []) => new Promise((resolve, reject) => {
    exchange({ ...message, wisp }, transfers, (result, finish) => {
      finish();
      resolve(result.value);
    }, reject);
  });
  return {
    ready: false,
    async init() {
      await call({ op: "init" });
      this.ready = true;
    },
    request(url, method, body, headers, signal) {
      signal?.throwIfAborted();
      return call({ op: "request", url: url.href, method, body, headers },
        body && typeof body.getReader === "function" ? [body] : []);
    },
    connect(url, protocols, headers, onopen, onmessage, onclose, onerror) {
      const port = exchange({ op: "connect", wisp, url: url.href, protocols, headers }, [],
        ({ event, args }, finish) => {
          if (event === "open") onopen(...args);
          if (event === "message") onmessage(...args);
          if (event === "error") onerror(...args);
          if (event === "close") {
            finish();
            onclose(...args);
          }
        }, error => { onerror(error.message); onclose(1006, "Transport worker stopped"); });
      return [data => port.postMessage({ data }), (code, reason) => port.postMessage({ code, reason })];
    },
  };
}

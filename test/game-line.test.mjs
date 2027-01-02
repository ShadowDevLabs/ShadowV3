// A game's own line (src/client/game-line.js) against the Wisp server Shadow runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import { WebSocketServer, WebSocket } from "ws";
import { openLine } from "../src/client/game-line.js";

logging.set_level(logging.NONE);

async function relay(t, upgrade) {
  const http = createServer();
  const sockets = new Set();
  http.on("upgrade", (req, socket, head) => (sockets.add(socket), upgrade(req, socket, head)));
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => (sockets.forEach((socket) => socket.destroy()), http.close()));
  return `ws://127.0.0.1:${http.address().port}/w/`;
}

test("a game's packets go both ways over a line of its own, and it closes", async (t) => {
  Object.assign(wisp.options, { allow_loopback_ips: true, allow_private_ips: true });
  const game = createSocket("udp4");
  game.on("message", (data, from) => game.send(Buffer.concat([Buffer.from("re:"), data]), from.port, from.address));
  game.bind(0, "127.0.0.1");
  await once(game, "listening");
  t.after(() => game.close());

  let closed;
  const url = await relay(t, (req, socket, head) => {
    closed = once(socket, "close");
    wisp.routeRequest(req, socket, head);
  });
  const { readable, writable } = await openLine(url, "127.0.0.1", game.address().port, WebSocket);
  const reader = readable.getReader();
  const writer = writable.getWriter();
  for (const text of ["one", "two"]) {
    await writer.write(new TextEncoder().encode(text));
    assert.equal(new TextDecoder().decode((await reader.read()).value), `re:${text}`);
  }
  await writer.close();
  await closed;
  assert.equal((await reader.read()).done, true);
});

test("a server that won't take the line is reported, so the shared one is used", async (t) => {
  const other = new WebSocketServer({ noServer: true });
  const speaksOther = await relay(t, (req, socket, head) => other.handleUpgrade(req, socket, head, (ws) => ws.send("hello")));
  await assert.rejects(openLine(speaksOther, "127.0.0.1", 1, WebSocket));
  const refuses = await relay(t, (req, socket) => socket.destroy());
  await assert.rejects(openLine(refuses, "127.0.0.1", 1, WebSocket));
});

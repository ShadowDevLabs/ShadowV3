import test from "node:test";
import assert from "node:assert/strict";
import { relayTickets } from "../src/server/relay-ticket.mjs";

test("relay tickets verify, expire and resist tampering", () => {
  let t = 1_000;
  const tickets = relayTickets({ secret: Buffer.from("k"), ttl: 500, now: () => t });
  const ticket = tickets.issue();
  assert.ok(tickets.verify(ticket));
  assert.ok(!tickets.verify(ticket, "other"));
  assert.ok(!tickets.verify(ticket.replace("1500", "9999")));
  assert.ok(!relayTickets({ secret: Buffer.from("x"), now: () => t }).verify(ticket));
  assert.ok(!tickets.verify(undefined));
  t = 1_600;
  assert.ok(!tickets.verify(ticket));
});

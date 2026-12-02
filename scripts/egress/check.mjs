// Prints the public IP that Roblox/HUMAN traffic leaves from, using Shadow's egress settings
// (SHADOW_EGRESS_PROXY / SHADOW_EGRESS_VIA from the environment or .env).
//   node scripts/egress/check.mjs
import "dotenv/config";
import tls from "node:tls";
import { parseEgress, tunnel } from "../../src/server/egress.mjs";

const cfg = parseEgress();
if (!cfg) {
  console.error("SHADOW_EGRESS_PROXY isn't set.");
  process.exit(1);
}
const host = "api.ipify.org";
const raw = await tunnel(cfg, host, 443, { timeout: 15000 });
const socket = tls.connect({ socket: raw, servername: host });
socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
let reply = "";
for await (const chunk of socket) reply += chunk;
console.log(reply.split("\r\n\r\n")[1]?.trim() || reply);

// The hardware simulator's network (public/assets/js/perf-lab.js): what Roblox's pages and games load
// arrives later and slower. Each of STomp's threads has its own copy, told over the shell's channel.
// The live connection to a game server isn't part of it.
let sim = { latency: 0, mbps: 0, memory: 0 };
let free = 0; // when the line is free again

export function simulate(next) {
  sim = { latency: 0, mbps: 0, memory: 0, ...next };
  free = 0;
}

/** The engine's memory limit in MB, 0 for its own. Taken by the next game that starts. */
export const memoryLimit = () => sim.memory;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `ask()`'s answer over the simulated line. */
export async function overSlowNetwork(ask) {
  if (sim.latency) await sleep(sim.latency);
  const res = await ask();
  if (!sim.mbps || !res?.body?.pipeThrough) return res;
  const slow = new TransformStream({
    async transform(chunk, out) {
      const now = performance.now();
      free = Math.max(free, now) + (sim.mbps ? (chunk.byteLength * 8) / (sim.mbps * 1000) : 0);
      if (free - now > 4) await sleep(free - now);
      out.enqueue(chunk);
    },
  });
  // (Not every answer is a plain object: epoxy's may have getters.)
  return { status: res.status, statusText: res.statusText, headers: res.headers, body: res.body.pipeThrough(slow) };
}

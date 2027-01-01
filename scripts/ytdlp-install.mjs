// npm run ytdlp: puts the current yt-dlp in data/bin, which Shadow's music page plays YouTube songs with.
// Run it again to update: YouTube changes often, and an old yt-dlp stops working.
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { YTDLP } from "../src/server/music-sources.mjs";

const RELEASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
const arm = process.arch === "arm64";
const name = { win32: "yt-dlp.exe", darwin: "yt-dlp_macos", linux: arm ? "yt-dlp_linux_aarch64" : "yt-dlp_linux" }[process.platform];
if (!name) throw Error(`No yt-dlp build for ${process.platform}: install it yourself and set YTDLP_PATH.`);

const download = async (file) => {
  const r = await fetch(RELEASE + file);
  if (!r.ok) throw Error(`${file}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};
const [binary, sums] = await Promise.all([download(name), download("SHA2-256SUMS")]);
const expected = sums.toString().split("\n").map((line) => line.trim().split(/\s+/)).find(([, file]) => file === name)?.[0];
if (createHash("sha256").update(binary).digest("hex") !== expected) throw Error("yt-dlp's checksum doesn't match; nothing was installed.");
mkdirSync(dirname(YTDLP), { recursive: true });
writeFileSync(YTDLP + ".new", binary, { mode: 0o755 });
renameSync(YTDLP + ".new", YTDLP);
console.log("yt-dlp installed at", YTDLP);

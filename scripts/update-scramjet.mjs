// Pulls Scramjet core + controller from a GitHub release into vendor/scramjet/ and points package.json
// at them. We don't take Scramjet from npm: the published builds lag main and carry bugs fixed since.
//
//   npm run update-scramjet            # the "latest" Continuous Build (main HEAD)
//   npm run update-scramjet -- v2.1.0  # a tagged release instead
//
// Then run `npm install`, `npm test` and check the runtime patches (src/server/runtime-patches.mjs,
// src/server/obfuscation.mjs): they match minified code and fail loudly when it changes.
//
// The controller only accepts the exact core prerelease it was built against, so both always come
// from the same release. "latest" is deleted and recreated on every push to main, which is why the
// tarballs are vendored rather than referenced by URL: the URL's bytes (and the lockfile hash) change.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "MercuryWorkshop/scramjet";
const PACKAGES = {
  "@mercuryworkshop/scramjet": /^mercuryworkshop-scramjet-(\d[^/]*)\.tgz$/,
  "@mercuryworkshop/scramjet-controller": /^mercuryworkshop-scramjet-controller-(\d[^/]*)\.tgz$/,
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendor = join(root, "vendor", "scramjet");
const tag = process.argv[2] ?? "latest";

const headers = { accept: "application/vnd.github+json", "user-agent": "shadow-update-scramjet" };
if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`, { headers });
if (!res.ok) throw new Error(`GitHub release ${tag}: HTTP ${res.status} ${await res.text()}`);
const release = await res.json();

const picked = Object.entries(PACKAGES).map(([name, re]) => {
  const asset = release.assets.find((a) => re.test(a.name));
  if (!asset) throw new Error(`release ${tag} has no ${name} tarball (assets: ${release.assets.map((a) => a.name).join(", ")})`);
  return { name, asset, version: asset.name.match(re)[1] };
});

await mkdir(vendor, { recursive: true });
for (const old of await readdir(vendor)) if (old.endsWith(".tgz")) await rm(join(vendor, old));

const pkgPath = join(root, "package.json");
const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
const lines = [];
for (const { name, asset, version } of picked) {
  const dl = await fetch(asset.browser_download_url, { headers: { "user-agent": headers["user-agent"] } });
  if (!dl.ok) throw new Error(`${asset.name}: HTTP ${dl.status}`);
  const bytes = Buffer.from(await dl.arrayBuffer());
  await writeFile(join(vendor, asset.name), bytes);
  pkg.dependencies[name] = `file:vendor/scramjet/${asset.name}`;
  lines.push(`${name}@${version}  sha256:${createHash("sha256").update(bytes).digest("hex")}`);
}
await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

const source = [
  `Scramjet tarballs from https://github.com/${REPO}/releases/tag/${tag}`,
  `release: ${release.name} (${release.published_at})`,
  release.body ? `notes: ${release.body.trim()}` : null,
  "",
  ...lines,
  "",
  "Refresh with: npm run update-scramjet [tag]",
].filter((l) => l !== null);
await writeFile(join(vendor, "SOURCE.txt"), source.join("\n") + "\n");

console.log(source.join("\n"));
console.log("\nNow: npm install && npm test");

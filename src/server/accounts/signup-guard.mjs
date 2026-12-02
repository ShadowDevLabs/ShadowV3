import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function loadSignupGuard(env = process.env) {
  const paths = env.SHADOW_SIGNUP_MODULE ? [resolve(env.SHADOW_SIGNUP_MODULE)] : [
    fileURLToPath(new URL("../../../../shadow-ops/signup/index.mjs", import.meta.url)),
    "/usr/local/lib/shadow-ops/signup/index.mjs",
  ];
  const path = paths.find((p) => existsSync(p));
  if (!path && !env.SHADOW_SIGNUP_MODULE) {
    console.warn("[accounts] shadow-ops signup middleware unavailable. Registration uses the built-in rate limits.");
    return;
  }
  try {
    const { createSignupGuard } = await import(pathToFileURL(path ?? paths[0]));
    if (typeof createSignupGuard !== "function") throw Error("Missing createSignupGuard export");
    return createSignupGuard;
  } catch (err) {
    console.error("[accounts] Cannot load signup middleware:", err.message);
    return () => { throw Error("Signup middleware unavailable"); };
  }
}

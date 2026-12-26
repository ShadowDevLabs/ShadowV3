// Text only known at runtime (proxied sites' titles), drawn in the font cipher like the rest of the page.
// With obfuscation on, the server swaps the marker for this deploy's table (obfuscation.mjs); Object() keeps
// esbuild from folding it away. Unobfuscated it stays a String and text is left as it is.
// Only what is drawn goes through this: titles kept in history, sessions and sync stay real.
const TABLE = Object("__shadow_cipher__");
export const cipherText = (text) => (TABLE instanceof String ? text : String(text ?? "").replace(/[A-Za-z0-9]/g, (c) => TABLE[c]));

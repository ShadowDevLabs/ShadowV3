// Registration already restricts names to ASCII letters, digits and underscores.
export function blockedSignupName(name) {
  const compact = name.toLowerCase().replaceAll("_", "");
  // Match full slurs inside longer handles, including repeated letters and leetspeak.
  if (/n+[i1l]+[g69]{2,}(?:[a4]+|[e3]+r+)/.test(compact)) return true;
  if (/f+[a4]+[g69]+[o0]+[t7]+/.test(compact)) return true;
  // Keep the short form bounded so names like "leafagent" still work.
  return /(?:^|[0-9_])f_*(?:a|4)_*[g69](?:_*[g69])*(?:$|[0-9_])/i.test(name);
}

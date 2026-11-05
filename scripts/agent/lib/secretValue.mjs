// Defence in depth for the model key. The agent never holds it (the gateway does), so a hit here means something is badly wrong.
// Looks for the exact secret in the usual disguises: plain, separator-split, case-folded, reversed, hex, and base64 at any alignment.

const b64Variants = (secret) => {
  const out = [];
  for (let k = 0; k < 3; k++) {
    const s = Buffer.concat([Buffer.alloc(k, 0x41), secret]).toString("base64");
    const drop = k === 0 ? 0 : k === 1 ? 2 : 3;
    const mid = s.slice(drop, Math.max(drop, s.length - 3)).replace(/=+$/, "");
    if (mid.length >= 16) out.push(mid);
  }
  return out;
};
const alnum = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function containsSecretValue(data, secret) {
  if (!secret || secret.length < 8) return false;
  const text = Buffer.isBuffer(data) ? data.toString("latin1") : String(data ?? "");
  const sec = Buffer.from(secret, "utf8");
  const hay = text, hayLow = alnum(text);
  const forms = [secret, [...secret].reverse().join(""), sec.toString("hex"), ...b64Variants(sec), Buffer.from(secret).toString("base64url").replace(/=+$/, "")];
  if (forms.some((f) => f.length >= 8 && hay.includes(f))) return true;
  const core = alnum(secret);
  if (core.length >= 12 && (hayLow.includes(core) || hayLow.includes([...core].reverse().join("")))) return true;
  // any long run of the key survives inserted junk: look for 16-character windows of it
  if (core.length >= 24) for (let i = 0; i + 16 <= core.length; i += 4) if (hayLow.includes(core.slice(i, i + 16))) return true;
  return false;
}

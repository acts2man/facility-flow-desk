import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

const PBKDF2_ITERATIONS = 100_000;
const toHex = (buf: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(buf as ArrayBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/.{2}/g)!.map(b => parseInt(b, 16)));

async function hashPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin),
    { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    km, 256);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(bits)}`;
}

async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if (!stored || !stored.startsWith("pbkdf2$")) return false;
  const [, iterStr, saltHex, hashHex] = stored.split("$");
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin),
    { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations: parseInt(iterStr, 10), hash: "SHA-256" },
    km, 256);
  const a = toHex(bits);
  if (a.length !== hashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

// ── canAccessSSN — keep byte-for-byte in sync with src/lib/permissions.js ────
async function getFunctionalRole(base44: any, email: string): Promise<string | null> {
  try {
    const a = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: email });
    return a?.[0]?.assigned_role || null;
  } catch { return null; }
}
function canAccessSSN(functionalRole: string | null, platformRole: string | null): boolean {
  if (functionalRole === "executive_director" ||
      functionalRole === "office_manager" ||
      functionalRole === "accounting_manager" ||
      functionalRole === "resident_services_coordinator" ||
      functionalRole === "app_manager" ||
      functionalRole === "it_department") return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });
  const functionalRole = await getFunctionalRole(base44, user.email);
  if (!canAccessSSN(functionalRole, user.role)) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const { current_pin, new_pin } = await req.json();
  if (!new_pin || !/^\d{4}$/.test(new_pin)) {
    return Response.json({ error: "PIN must be exactly 4 digits" }, { status: 400 });
  }

  // Re-fetch the user to get current ssn_pin_hash (auth.me may not include it)
  const dbUser = await base44.asServiceRole.entities.User.get(user.id);

  if (dbUser.ssn_pin_hash) {
    // Changing existing PIN — must verify current PIN
    if (!current_pin || !(await verifyPin(current_pin, dbUser.ssn_pin_hash))) {
      return Response.json({ error: "Current PIN is incorrect" }, { status: 401 });
    }
  }

  const hash = await hashPin(new_pin);
  await base44.asServiceRole.entities.User.update(user.id, {
    ssn_pin_hash: hash,
    ssn_pin_failed_attempts: 0,
    ssn_pin_locked_until: null,
  });

  return Response.json({ success: true });
});
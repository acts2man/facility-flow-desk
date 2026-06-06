import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

// ── PIN verification (PBKDF2) ────────────────────────────────────────────────
const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/.{2}/g)!.map(b => parseInt(b, 16)));
const toHex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");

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

// ── SSN decryption (AES-GCM, mirrors decryptSSN) ────────────────────────────
async function getDecryptKey() {
  const rawKey = Deno.env.get("SSN_ENCRYPTION_KEY") || "";
  return crypto.subtle.importKey("raw",
    new TextEncoder().encode(rawKey.padEnd(32, "0").slice(0, 32)),
    { name: "AES-GCM" }, false, ["decrypt"]);
}
async function decryptSSN(encrypted: string): Promise<string> {
  const [ivHex, encHex] = encrypted.split(":");
  const iv = fromHex(ivHex);
  const enc = fromHex(encHex);
  const key = await getDecryptKey();
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, enc);
  return new TextDecoder().decode(decrypted);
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

const MAX_FAILED_ATTEMPTS = 3;
const LOCKOUT_MINUTES = 15;

function clientMeta(req: Request) {
  return {
    ip_address: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
                req.headers.get("x-real-ip") || null,
    user_agent: req.headers.get("user-agent") || null,
  };
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });
  const functionalRole = await getFunctionalRole(base44, user.email);
  if (!canAccessSSN(functionalRole, user.role)) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const { pin, encrypted, resident_id, policy_id, staff_id } = await req.json();
  if (!pin || !encrypted) {
    return Response.json({ error: "PIN and encrypted value required" }, { status: 400 });
  }

  const dbUser = await base44.asServiceRole.entities.User.get(user.id);
  if (!dbUser.ssn_pin_hash) {
    return Response.json({ error: "PIN_NOT_SET", message: "You must set a PIN before revealing SSNs" }, { status: 400 });
  }

  // Check lockout
  const now = new Date();
  if (dbUser.ssn_pin_locked_until && new Date(dbUser.ssn_pin_locked_until) > now) {
    return Response.json({
      error: "LOCKED",
      locked_until: dbUser.ssn_pin_locked_until,
      message: `PIN locked until ${new Date(dbUser.ssn_pin_locked_until).toLocaleTimeString()}`,
    }, { status: 423 });
  }

  const meta = clientMeta(req);
  const baseLog = {
    user_id: user.id,
    resident_id: resident_id || null,
    policy_id: policy_id || null,
    staff_id: staff_id || null,
    ip_address: meta.ip_address,
    user_agent: meta.user_agent,
  };

  const ok = await verifyPin(pin, dbUser.ssn_pin_hash);
  if (!ok) {
    const attempts = (dbUser.ssn_pin_failed_attempts || 0) + 1;
    await base44.asServiceRole.entities.SSNAccessLog.create({
      ...baseLog, action: "failed_pin_attempt",
    });

    if (attempts >= MAX_FAILED_ATTEMPTS) {
      const lockedUntil = new Date(now.getTime() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
      await base44.asServiceRole.entities.User.update(user.id, {
        ssn_pin_failed_attempts: attempts,
        ssn_pin_locked_until: lockedUntil,
      });
      await base44.asServiceRole.entities.SSNAccessLog.create({
        ...baseLog, action: "pin_lockout",
      });

      // Notify executive_director + app_manager functional roles (security oversight)
      try {
        const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({});
        const targetEmails = new Set(
          (assignments || [])
            .filter((a: any) => a.assigned_role === "executive_director" || a.assigned_role === "app_manager")
            .map((a: any) => a.user_email)
            .filter(Boolean)
        );
        const subject = `🚨 SSN PIN Lockout — ${user.full_name || user.email}`;
        const body = `<p>User <strong>${user.full_name || user.email}</strong> exceeded the SSN PIN attempt limit and is locked out for ${LOCKOUT_MINUTES} minutes.</p>
          <p>Time: ${now.toISOString()}</p>
          <p>Resident ID: ${resident_id || "n/a"}</p>`;
        for (const to of targetEmails) {
          await base44.asServiceRole.integrations.Core.SendEmail({ to, subject, body });
        }
      } catch (_e) { /* notification best-effort */ }

      return Response.json({
        error: "LOCKED",
        locked_until: lockedUntil,
        message: `Too many failed attempts. PIN locked for ${LOCKOUT_MINUTES} minutes.`,
      }, { status: 423 });
    }

    await base44.asServiceRole.entities.User.update(user.id, {
      ssn_pin_failed_attempts: attempts,
    });

    return Response.json({
      error: "INVALID_PIN",
      attempts_remaining: MAX_FAILED_ATTEMPTS - attempts,
    }, { status: 401 });
  }

  // PIN correct — decrypt SSN, reset attempt counter, log
  let ssn: string;
  try {
    ssn = await decryptSSN(encrypted);
  } catch (e) {
    return Response.json({ error: "Decryption failed" }, { status: 500 });
  }

  await base44.asServiceRole.entities.User.update(user.id, {
    ssn_pin_failed_attempts: 0,
    ssn_pin_locked_until: null,
  });
  await base44.asServiceRole.entities.SSNAccessLog.create({
    ...baseLog, action: "reveal",
  });

  return Response.json({ ssn });
});
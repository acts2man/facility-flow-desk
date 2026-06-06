import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

/**
 * verifySSNPin — verifies the caller's 4-digit SSN PIN without revealing
 * any SSN. Used by the Vendor W-9 View flow to gate access to documents
 * that may contain plaintext tax IDs.
 *
 * Mirrors the PIN-verification half of revealSSN exactly (same gate, same
 * lockout counters, same notification). Skips SSN decryption.
 *
 * Failed PIN attempts and lockouts ARE logged to SSNAccessLog via the
 * existing enum actions ("failed_pin_attempt", "pin_lockout"). Successful
 * verifications are NOT logged in this function — adding a "w9_view"
 * action + vendor_id field to SSNAccessLog is tracked as FU-30 so the
 * success path can be audited end-to-end.
 */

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

  // Caller may optionally pass:
  //   - vendor_id     → W-9 view flow (legacy, audit success TBD per FU-30)
  //   - resident_id   → resident-scoped sensitive action
  //   - document_id   → sensitive ResidentDocument open (Cheema Packet, etc.)
  // When document_id is provided alongside a successful PIN, a
  // "reveal"-action SSNAccessLog row is written so the doc-open is audited
  // end-to-end (same enum value used by the SSN reveal flow — these are
  // the same sensitivity class).
  const { pin, vendor_id, resident_id, document_id } = await req.json();
  if (!pin) return Response.json({ error: "PIN required" }, { status: 400 });

  const dbUser = await base44.asServiceRole.entities.User.get(user.id);
  if (!dbUser.ssn_pin_hash) {
    return Response.json({ error: "PIN_NOT_SET", message: "You must set a PIN in your profile first." }, { status: 400 });
  }

  const now = new Date();
  if (dbUser.ssn_pin_locked_until && new Date(dbUser.ssn_pin_locked_until) > now) {
    return Response.json({
      error: "LOCKED",
      locked_until: dbUser.ssn_pin_locked_until,
      message: `PIN locked until ${new Date(dbUser.ssn_pin_locked_until).toLocaleTimeString()}`,
    }, { status: 423 });
  }

  const meta = clientMeta(req);
  // NB: vendor_id intentionally not persisted on SSNAccessLog yet — adding
  // a vendor_id column is part of FU-30. Captured here so the parameter
  // shape is stable when FU-30 lands.
  const baseLog: Record<string, any> = {
    user_id: user.id,
    resident_id: resident_id || null,
    policy_id: null,
    staff_id: null,
    document_id: document_id || null,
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

      try {
        const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({});
        const targetEmails = new Set(
          (assignments || [])
            .filter((a: any) => a.assigned_role === "executive_director" || a.assigned_role === "app_manager")
            .map((a: any) => a.user_email)
            .filter(Boolean)
        );
        const subject = `🚨 SSN PIN Lockout — ${user.full_name || user.email}`;
        const body = `<p>User <strong>${user.full_name || user.email}</strong> exceeded the SSN PIN attempt limit on a Vendor W-9 view and is locked out for ${LOCKOUT_MINUTES} minutes.</p>
          <p>Time: ${now.toISOString()}</p>
          <p>Vendor ID: ${vendor_id || "n/a"}</p>`;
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

  // PIN correct — reset attempt counter.
  await base44.asServiceRole.entities.User.update(user.id, {
    ssn_pin_failed_attempts: 0,
    ssn_pin_locked_until: null,
  });

  // Audit the success path when this verification is gating a sensitive
  // document open (document_id is set). W-9 callers (vendor_id only)
  // remain un-audited on success — FU-30 covers that.
  if (document_id) {
    await base44.asServiceRole.entities.SSNAccessLog.create({
      ...baseLog, action: "reveal",
    });
  }

  return Response.json({ ok: true });
});

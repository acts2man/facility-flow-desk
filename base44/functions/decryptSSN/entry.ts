import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

async function getKey() {
  const rawKey = Deno.env.get("SSN_ENCRYPTION_KEY") || "";
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(rawKey.padEnd(32, "0").slice(0, 32)),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  return keyMaterial;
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

  const { encrypted } = await req.json();
  if (!encrypted) return Response.json({ error: "Encrypted value required" }, { status: 400 });

  const [ivHex, encHex] = encrypted.split(":");
  const iv = new Uint8Array(ivHex.match(/.{2}/g).map(b => parseInt(b, 16)));
  const encBytes = new Uint8Array(encHex.match(/.{2}/g).map(b => parseInt(b, 16)));

  const key = await getKey();
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encBytes);
  const ssn = new TextDecoder().decode(decrypted);

  return Response.json({ ssn });
});
export const NOT_ALLOWED_BODY = { success: false, not_allowed: true };
export async function authorizeWrapPacketCaller() { return { ok: true, userId: "u1", email: "t@x.x", role: "app_manager" }; }

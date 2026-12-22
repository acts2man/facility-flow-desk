// What the in-app AI assistant knows, and who may be told what. Pure (no Deno, no network) so it is unit-tested in
// __tests__/helpAssistantKnowledge.test.ts.
//
// THE RULE. The assistant may see every screen's name and every guide, but it only TELLS a caller what that caller's role may open.
//   * Roles come from the database on the server (functional_assignment), never from anything the browser sends.
//   * Which screens a role can open is the app's own canAccess() run for every role x screen at build time
//     (helpKnowledge.generated.ts, kept honest by src/lib/__tests__/helpAssistantKnowledge.test.js).
//   * Each guide carries the screen whose access is needed to be told it. A guide the caller's role cannot open is NEVER returned,
//     and a question whose best match is such a guide gets the "no access" answer instead.
//   * Fail closed: an unknown role, no role, or a lookup that failed gets only the universal screens and guides.
import { ACCESS, FULL_NAV_ROLES, GUIDES, ROLE_LABELS, SCREENS, type Guide, type Screen } from "./helpKnowledge.generated.ts";

export const NO_ACCESS_TEXT = "You do not have access to this data at this time.";
export const ADMIN_NO_ROLE = "__admin_no_role";
export const NO_ROLE = "__no_role";

const LEGACY: Record<string, string> = { care_home_admin: "home_admin", care_home_director: "home_director", care_home_staff: "caregiver" };

/** The key into the generated access table for this caller. Fail closed: anything unclear -> NO_ROLE. */
export function roleKeyFor(args: {
  profile: { role?: string | null; is_admin?: boolean | null } | null;
  assignments: { assigned_role?: string | null }[] | null;
}): string {
  const rows = Array.isArray(args.assignments) ? args.assignments : null;
  const isAdmin = !!args.profile && (args.profile.role === "admin" || args.profile.is_admin === true);
  if (rows && rows.length === 0 && isAdmin) return ADMIN_NO_ROLE;
  if (!rows || rows.length !== 1) return NO_ROLE;
  const raw = rows[0]?.assigned_role ?? null;
  const key = raw ? (LEGACY[raw] ?? raw) : null;
  return key && Object.prototype.hasOwnProperty.call(ACCESS, key) ? key : NO_ROLE;
}

export const roleLabel = (key: string): string =>
  key === ADMIN_NO_ROLE ? "Administrator" : key === NO_ROLE ? "Staff (role not set)" : (ROLE_LABELS[key] ?? key);

const pathOnly = (p: string) => String(p ?? "").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";

export function allowedScreens(key: string): Screen[] {
  const idx = new Set(ACCESS[key] ?? ACCESS[NO_ROLE] ?? []);
  return SCREENS.filter((_, i) => idx.has(i));
}
export function deniedScreens(key: string): Screen[] {
  const idx = new Set(ACCESS[key] ?? ACCESS[NO_ROLE] ?? []);
  return SCREENS.filter((_, i) => !idx.has(i));
}
/** Only a catalogued screen the role can open. Anything else (unknown path, other host, protocol-relative) is refused. */
export function canOpenPath(key: string, p: unknown): boolean {
  if (typeof p !== "string" || !p.startsWith("/") || p.startsWith("//") || /[\s\\]/.test(p)) return false;
  const want = pathOnly(p);
  return allowedScreens(key).some((s) => s.path === want);
}

export function guideAllowed(key: string, g: Pick<Guide, "gate">): boolean {
  if (g.gate === "any") return true;
  if (g.gate === "exec") return FULL_NAV_ROLES.includes(key);
  return allowedScreens(key).some((s) => s.path === g.gate);
}

// ── search ────────────────────────────────────────────────────────────────────

const STOP = new Set("a an and are as at be by can do does for from how i if in is it me my of on or our so that the their there this to we what when where which who why with you your please show see find want need get use".split(" "));
export function tokens(q: string): string[] {
  return [...new Set(String(q ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t)))];
}
const stem = (t: string) => t.replace(/(ing|ed|es|s)$/, "");

function score(g: Guide, toks: string[]): number {
  const title = g.title.toLowerCase(), kw = g.keywords.toLowerCase(), body = g.body.toLowerCase();
  let s = 0;
  for (const raw of toks) {
    const t = stem(raw).length > 2 ? stem(raw) : raw;
    if (title.includes(t)) s += 6;
    if (kw.includes(t)) s += 5;
    const hits = body.split(t).length - 1;
    s += Math.min(hits, 4);
  }
  // how-to guides are written for staff; the CRM map is for background
  return g.source === "how-to" ? s * 1.5 : s;
}

export type GuideSearch =
  | { restricted: true; message: string; related: { title: string; body: string }[] }
  | { restricted?: false; results: { title: string; body: string }[]; note?: string };

/** The best allowed guides for a question. If the single best match in the WHOLE library is off limits for this role, the answer is "no access". */
export function searchGuides(key: string, query: string, limit = 4): GuideSearch {
  const toks = tokens(query);
  if (!toks.length) return { results: [], note: "Ask with a few specific words (what you want to do or find)." };
  const ranked = GUIDES.map((g) => ({ g, s: score(g, toks) })).filter((r) => r.s > 0).sort((a, b) => b.s - a.s);
  const allowed = ranked.filter((r) => guideAllowed(key, r.g));
  const pick = (rows: typeof ranked) => rows.slice(0, limit).map((r) => ({ title: r.g.title, body: r.g.body.slice(0, 5000) }));
  const top = ranked[0];
  if (top && !guideAllowed(key, top.g)) {
    const bestAllowed = allowed[0]?.s ?? 0;
    // the question is mainly about something this role cannot open; an allowed guide that scores about as well is still useful context
    const related = pick(allowed.filter((r) => r.s >= top.s * 0.8));
    if (bestAllowed < top.s * 0.8) {
      return { restricted: true, message: `${NO_ACCESS_TEXT} Say exactly that, do not describe what the restricted screen or data contains, and offer help with something else.`, related: [] };
    }
    return { restricted: true, message: `Part of this question is about something this login cannot access: say "${NO_ACCESS_TEXT}" for that part only. Related help you may give is below.`, related };
  }
  if (!allowed.length) return { results: [], note: "Nothing in the guide matched. Say so plainly and suggest opening a Help & Support ticket." };
  return { results: pick(allowed) };
}

// ── prompt pieces ─────────────────────────────────────────────────────────────

export function screensPrompt(key: string): string {
  const by = new Map<string, string[]>();
  for (const s of allowedScreens(key)) {
    const g = s.group || "Top";
    if (!by.has(g)) by.set(g, []);
    by.get(g)!.push(`${s.label} (${s.path})`);
  }
  const allowed = [...by.entries()].map(([g, items]) => `- ${g}: ${items.join("; ")}`).join("\n");
  const denied = deniedScreens(key).map((s) => s.label);
  return [
    `THE PERSON YOU ARE TALKING TO: role "${roleLabel(key)}".`,
    "SCREENS THIS LOGIN CAN OPEN (menu group: screen name (route)):",
    allowed || "- (none)",
    denied.length
      ? "SCREENS THIS LOGIN CANNOT OPEN (names only, so you can recognise a question about them): " + denied.join("; ") + "."
      : "",
  ].filter(Boolean).join("\n");
}

/** Last line of defence on every reply: the organisation's owner is never named; say "Leadership" or "the system". */
export function sanitizeReply(text: string): string {
  return String(text ?? "").replace(/Troy(?:'s)?(?:\s+Johnson)?/g, (m) => (m.includes("'s") ? "Leadership's" : "Leadership"));
}

export const knowledgeStats = () => ({ screens: SCREENS.length, guides: GUIDES.length, roles: Object.keys(ACCESS).length });

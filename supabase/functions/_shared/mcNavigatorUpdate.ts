/**
 * The "Ask the Navigator for an update" email (owner, 2026-12-28): pure rules, shared by the edge function
 * mc-navigator-update and its tests. Nothing here talks to the network or the database.
 *
 * To = the Navigator email saved on the lead's MasterCare Long-Term track (never a request value). CC = the same two
 * inbox addresses as the referral, Reply-To = Senior Advisors, so MasterCare's answer lands in the placement inbox.
 * TEST: To = the sender's own login email only, no CC, "[TEST]" subject and a banner.
 */
import { cleanName, REFERRAL_CC, REFERRAL_FROM, REFERRAL_REPLY_TO } from "./mcReferralSend.ts";

export type NavigatorTrack = {
  wrap_submitted_at?: string | null;
  wrap_approved_at?: string | null;
  navigator_name?: string | null;
  navigator_email?: string | null;
};

const PLAIN_ADDRESS = /^[^\s@,;<>"()\[\]\\]+@[^\s@,;<>"()\[\]\\]+$/;

/** Why the email cannot be sent yet, or null when it can. */
export function navigatorUpdateBlocker(track: NavigatorTrack | null | undefined): string | null {
  if (!track) return "This lead has no MasterCare Long-Term track yet.";
  if (!track.wrap_submitted_at) return "Submit the Wrap packet first. The Navigator update is for after it is submitted.";
  if (track.wrap_approved_at) return "The Wrap is already approved. No update is needed.";
  const email = String(track.navigator_email ?? "").trim();
  if (!email) return "Add the Navigator's email on the card first.";
  if (!PLAIN_ADDRESS.test(email)) return "The Navigator's email on the card does not look right. Fix it first.";
  return null;
}

export function navigatorUpdateSubject(first: unknown, last: unknown): string {
  const name = cleanName(`${cleanName(first)} ${cleanName(last)}`).toUpperCase();
  return `CASE UPDATE REQUEST - ${name || "UNKNOWN"}`;
}

export function navigatorUpdateBody(args: {
  navigatorName: unknown; firstName: unknown; lastName: unknown; senderName: string; note: string;
}): string {
  const nav = cleanName(args.navigatorName);
  const person = cleanName(`${cleanName(args.firstName)} ${cleanName(args.lastName)}`) || "our client";
  const lines = [
    nav ? `Hello ${nav},` : "Hello,",
    "",
    `I'm following up on the MasterCare Long-Term case for ${person}. The Wrap packet has been submitted.`,
    "",
    "Could you please send us an update on where the case stands, and let us know if there are any other documents " +
      "you need from us to complete and submit it?",
  ];
  if (args.note) lines.push("", args.note);
  lines.push("", "Thank you,", cleanName(args.senderName) || "Senior Advisors", "Senior Advisors");
  return lines.join("\n");
}

export type NavigatorUpdatePlan = {
  from: string; to: string[]; cc: string[]; reply_to: string; subject: string; text: string;
  test_mode: boolean; intended_to: string; intended_cc: string[];
};

export function buildNavigatorUpdatePlan(args: {
  navigatorEmail: string; navigatorName: unknown; senderEmail: string; senderName: string;
  firstName: unknown; lastName: unknown; note: string; testMode: boolean;
}): NavigatorUpdatePlan {
  const to = String(args.navigatorEmail).trim();
  const subject = navigatorUpdateSubject(args.firstName, args.lastName);
  const body = navigatorUpdateBody(args);
  if (!args.testMode) {
    return {
      from: REFERRAL_FROM, to: [to], cc: [...REFERRAL_CC], reply_to: REFERRAL_REPLY_TO, subject, text: body,
      test_mode: false, intended_to: to, intended_cc: [...REFERRAL_CC],
    };
  }
  const banner = `*** TEST SEND - NOT SENT TO MASTERCARE ***\n` +
    `A live send would go to ${to}, with a copy to ${REFERRAL_CC.join(" and ")}.\n---\n\n`;
  return {
    from: REFERRAL_FROM, to: [String(args.senderEmail).trim()], cc: [], reply_to: REFERRAL_REPLY_TO,
    subject: `[TEST] ${subject}`, text: banner + body, test_mode: true, intended_to: to, intended_cc: [...REFERRAL_CC],
  };
}

/** One key per send (the dialog's send id), test or live, and recipients: a retry can never email twice. */
export async function navigatorUpdateIdempotencyKey(args: {
  leadId: string; sendId: string; testMode: boolean; to: string[];
}): Promise<string> {
  const material = JSON.stringify([
    "mc-navigator-update", args.leadId.toLowerCase(), args.sendId.toLowerCase(), args.testMode === true,
    [...args.to].map((a) => a.trim().toLowerCase()).sort(),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return `mcnav-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

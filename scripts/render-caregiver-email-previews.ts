// Preview generator for the twelve data-driven caregiver email variants.
// Run with: node --experimental-strip-types scripts/render-caregiver-email-previews.ts
//
// Renders every LLC's LINK email and SUBMISSION RECEIPT to static HTML under
// docs/email-previews/ using the SAME shared renderer the edge functions use,
// then asserts: (a) no two of the twelve share a DOM skeleton, (b) the word
// "timesheet" never appears in caregiver-facing output, (c) no raw {placeholder}
// survives. Sender rows below are a verbatim snapshot of public.llc_sender.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderLinkEmail, renderReceiptEmail } from "../supabase/functions/_shared/caregiverEmails.ts";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "docs", "email-previews");
mkdirSync(outDir, { recursive: true });

// Snapshot of the twelve configured llc_sender rows (Peaceful Living's unconfigured
// "classic" row is intentionally excluded — it falls back to `card`).
const senders = [
  { llc_id: "LLC-0001", display_name: "Abounding Peace", doc_noun: "Service Log", email_variant: "plaintext", brand_color: "#5C2A33", brand_button: "#8A3F4D", brand_font: '"Trebuchet MS",Helvetica,sans-serif', reply_to: "servicelogs@aboundingpeacellc.com", email_copy: { intro: "Your service log for tomorrow is ready whenever you are. It only takes a minute.", button: "Open my service log", footer: "This link belongs to you — please keep it to yourself.", greeting: "Hi {first},", late_label: "I'll be running late", absent_label: "I can't make it", subject_link: "Your Service Log is ready — {date}", receipt_intro: "Thanks — your service log is in. Keep this email for your records.", subject_receipt: "Service Log received — {date}" } },
  { llc_id: "LLC-0002", display_name: "Abundant Peace", doc_noun: "Service Record", email_variant: "letterhead", brand_color: "#0F5257", brand_button: "#14706E", brand_font: 'Georgia, "Times New Roman", serif', reply_to: "servicerecords@abundantpeace.org", email_copy: { intro: "The service record for the shift below is available for your review and signature.", button: "Review and sign", footer: "This link is issued to a single individual and must not be forwarded.", greeting: "{first},", late_label: "Report delayed arrival", absent_label: "Report unavailability", subject_link: "Service Record — {date}", receipt_intro: "Your service record has been filed. Retain this confirmation.", subject_receipt: "Service Record filed — {date}" } },
  { llc_id: "LLC-0003", display_name: "Golden Heritage Senior Care", doc_noun: "Work Summary Report", email_variant: "table", brand_color: "#6B4423", brand_button: "#96632F", brand_font: 'Garamond,"Times New Roman",serif', reply_to: "worksummaryreport@goldenheritagellc.com", email_copy: { intro: "Report below. Complete after shift end.", button: "Complete report", footer: "Single-use link. Do not share.", greeting: "{first}", late_label: "Late arrival", absent_label: "Not working", subject_link: "Work Summary Report: {date}", receipt_intro: "Report received. No further action.", subject_receipt: "Report received: {date}" } },
  { llc_id: "LLC-0004", display_name: "Golden Legacy Elderly Care", doc_noun: "Service Document", email_variant: "memo", brand_color: "#5A5510", brand_button: "#7E7718", brand_font: "Verdana,Geneva,sans-serif", reply_to: "servicedocs@goldenlegacyelderlycare.com", email_copy: { intro: "The service documentation for the assignment identified below requires completion and signature.", button: "Access document", footer: "This access link is assigned to the named individual only.", greeting: "To: {first}", late_label: "Notify — delayed", absent_label: "Notify — unable to attend", subject_link: "Service Documentation Required — {date}", receipt_intro: "Documentation has been received and recorded.", subject_receipt: "Documentation Received — {date}" } },
  { llc_id: "LLC-0005", display_name: "Golden Residence Senior Care", doc_noun: "Activity Log", email_variant: "minimal", brand_color: "#7A3F26", brand_button: "#A0563A", brand_font: '"Lucida Sans Unicode","Lucida Grande",sans-serif', reply_to: "activitylogs@goldenresidenceseniorcarellc.com", email_copy: { intro: "Your activity log for this shift is ready.", button: "Open log", footer: "Please don't forward this link.", greeting: "Hello {first},", late_label: "Running late", absent_label: "Can't come in", subject_link: "Activity Log — {date}", receipt_intro: "Your log has been saved.", subject_receipt: "Activity Log saved — {date}" } },
  { llc_id: "LLC-0006", display_name: "Legacy Lane Senior Living", doc_noun: "Work Log", email_variant: "banner", brand_color: "#1E3A5F", brand_button: "#2C5585", brand_font: "Tahoma,Geneva,sans-serif", reply_to: "worklogs@legacylaneseniorlivingllc.com", email_copy: { intro: "Here's your work log for the shift. Fill it in once you're done.", button: "Fill in my log", footer: "This one's just for you — don't pass it on.", greeting: "Hey {first},", late_label: "Heads up, I'll be late", absent_label: "I can't work this one", subject_link: "Time to fill in your Work Log ({date})", receipt_intro: "Got it — your work log is in. Nice one.", subject_receipt: "Work Log is in — {date}" } },
  { llc_id: "LLC-0007", display_name: "Legacy Senior Care", doc_noun: "Project Time", email_variant: "split", brand_color: "#2E4A5C", brand_button: "#436B84", brand_font: '"Century Gothic","Trebuchet MS",sans-serif', reply_to: "projecttime@legacyseniorcarellc.com", email_copy: { intro: "Please review and submit your project time for the assignment detailed below.", button: "Submit project time", footer: "Access is restricted to the assigned individual.", greeting: "Dear {first},", late_label: "Advise delayed start", absent_label: "Advise non-attendance", subject_link: "Project Time submission — {date}", receipt_intro: "Your project time has been submitted successfully.", subject_receipt: "Project Time submitted — {date}" } },
  { llc_id: "LLC-0008", display_name: "Love and Serenity", doc_noun: "Task Completion", email_variant: "checklist", brand_color: "#134C3F", brand_button: "#1F6F5C", brand_font: '"Palatino Linotype","Book Antiqua",Palatino,serif', reply_to: "taskcompletion@loveandserenityllc.com", email_copy: { intro: "Confirm your completed tasks and hours for this shift.", button: "Confirm completion", footer: "Personal link. Not transferable.", greeting: "{first},", late_label: "Delayed start", absent_label: "Unable to attend", subject_link: "Task Completion — {date}", receipt_intro: "Your completed tasks are confirmed.", subject_receipt: "Tasks confirmed — {date}" } },
  { llc_id: "LLC-0009", display_name: "Loving Legacy Senior Care", doc_noun: "Hours Report", email_variant: "card", brand_color: "#4A2F55", brand_button: "#6B457A", brand_font: "Georgia,serif", reply_to: "hoursreports@lovinglegacyseniorcare.com", email_copy: { intro: "Thanks for your work. Your hours report is ready to sign whenever you finish up.", button: "Sign my hours", footer: "This link is yours alone — please keep it private.", greeting: "Hi {first}!", late_label: "I'm running behind", absent_label: "I can't be there", subject_link: "Your Hours Report for {date}", receipt_intro: "Thank you! Your hours are recorded.", subject_receipt: "Hours Report received — {date}" } },
  { llc_id: "LLC-0010", display_name: "Sacramento Senior Living", doc_noun: "Time Log", email_variant: "receipt", brand_color: "#2D4A1E", brand_button: "#43682C", brand_font: '"Arial Narrow",Arial,sans-serif', reply_to: "timelogs@sacramentoseniorliving.org", email_copy: { intro: "Time log entry pending. Submit after shift end.", button: "Enter times", footer: "Link is single-use and identity-bound.", greeting: "{first}", late_label: "Flag: late", absent_label: "Flag: absent", subject_link: "TIME LOG // {date}", receipt_intro: "Entry recorded.", subject_receipt: "TIME LOG RECEIVED // {date}" } },
  { llc_id: "LLC-0011", display_name: "Villa Natomas Elderly Care", doc_noun: "Billing Hours", email_variant: "tiles", brand_color: "#7C3A2D", brand_button: "#A45141", brand_font: '"Book Antiqua",Palatino,serif', reply_to: "billinghours@villanatomaselderlycare.com", email_copy: { intro: "Your billable hours for the shift below are ready for confirmation.", button: "Confirm hours", footer: "Issued to you individually. Please do not share.", greeting: "{first},", late_label: "Notify late arrival", absent_label: "Notify absence", subject_link: "Billing Hours — {date}", receipt_intro: "Your billing hours have been confirmed.", subject_receipt: "Billing Hours confirmed — {date}" } },
  { llc_id: "LLC-0012", display_name: "Vita Bella Elderly Care", doc_noun: "Contractor Activity", email_variant: "letter", brand_color: "#3D3268", brand_button: "#584A91", brand_font: '"Segoe UI",Tahoma,sans-serif', reply_to: "contractoractivity@vitabellaelderlycare.com", email_copy: { intro: "When you wrap up, take a moment to record what you worked. It's quick.", button: "Record my activity", footer: "We sent this just to you. Please keep the link private.", greeting: "{first},", late_label: "Let them know I'll be late", absent_label: "Let them know I can't come", subject_link: "{first}, your Contractor Activity for {date}", receipt_intro: "All recorded. Thanks for taking the time.", subject_receipt: "Thanks {first} — activity recorded for {date}" } },
];

const first = "Maria";
const facility = "Maplewood Manor";
const address = "1240 Oak Meadow Ln, Sacramento, CA 95814";
const dateLabel = "Tuesday, July 28";
const shiftLabel = "7:00 AM – 3:00 PM";
const url = "https://example.com/t/9f3c1a7e42b84d6ea05c8bd371fe2946ab12cd34";
const breaks = [{ out: "11:00 AM", in: "11:30 AM" }, { out: "2:00 PM", in: "2:30 PM" }];
const signature = "Maria G.";
const signedAt = "Jul 28, 2026, 3:06 PM";
const note = "Resident in room 4 needed extra help at lunch.";

// crude DOM skeleton: ordered tag names, attributes + text discarded.
const skeleton = (html: string) => (html.match(/<[a-z][a-z0-9]*/gi) ?? []).map((t) => t.toLowerCase()).join(">");

const linkSkels = new Map<string, string>();
const rcptSkels = new Map<string, string>();
const problems: string[] = [];
const linkCards: string[] = [];
const rcptCards: string[] = [];

for (const s of senders) {
  const link = renderLinkEmail({ sender: s as any, first, facility, address, dateLabel, shiftLabel, url, replyTo: s.reply_to });
  const rcpt = renderReceiptEmail({ sender: s as any, first, facility, address, dateLabel, shiftLabel, signature, signedAt, breaks, note, sleepOk: true, correctionUrl: url, replyTo: s.reply_to });

  const linkFile = `link-${String(s.email_variant)}-${s.llc_id}.html`;
  const rcptFile = `receipt-${String(s.email_variant)}-${s.llc_id}.html`;
  writeFileSync(join(outDir, linkFile), link.html);
  writeFileSync(join(outDir, rcptFile), rcpt.html);

  for (const [label, out] of [["link", link], ["receipt", rcpt]] as const) {
    if (/timesheet/i.test(out.html) || /timesheet/i.test(out.subject)) problems.push(`${s.display_name} ${label}: contains the word "timesheet"`);
    if (/\{(first|date)\}/.test(out.html) || /\{(first|date)\}/.test(out.subject)) problems.push(`${s.display_name} ${label}: raw {placeholder} survived`);
  }

  const ls = skeleton(link.html), rs = skeleton(rcpt.html);
  for (const [prev, map, kind] of [[ls, linkSkels, "link"], [rs, rcptSkels, "receipt"]] as const) {
    const dup = [...map.entries()].find(([, sk]) => sk === prev);
    if (dup) problems.push(`${kind}: ${s.display_name} shares a DOM skeleton with ${dup[0]}`);
  }
  linkSkels.set(s.display_name, ls);
  rcptSkels.set(s.display_name, rs);

  const card = (file: string, sub: string) => `<figure style="margin:0"><figcaption style="font:13px/1.4 system-ui;padding:6px 2px"><strong>${s.display_name}</strong> <code>${s.email_variant}</code><br><span style="color:#666">doc_noun: ${s.doc_noun} · subject: ${sub}</span></figcaption><iframe src="${file}" style="width:100%;height:620px;border:1px solid #ccc;background:#fff"></iframe></figure>`;
  linkCards.push(card(linkFile, link.subject));
  rcptCards.push(card(rcptFile, rcpt.subject));
}

const gallery = (title: string, cards: string[]) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="margin:0;padding:20px;background:#f3f3f0;font:14px system-ui"><h1 style="font:600 20px system-ui">${title}</h1><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:20px">${cards.join("")}</div></body>`;
writeFileSync(join(outDir, "index-link-emails.html"), gallery("Caregiver LINK emails — 12 variants", linkCards));
writeFileSync(join(outDir, "index-receipts.html"), gallery("Caregiver SUBMISSION RECEIPTS — 12 variants", rcptCards));

console.log(`Rendered ${senders.length} link emails + ${senders.length} receipts to docs/email-previews/`);
console.log(`Distinct link skeletons:    ${new Set(linkSkels.values()).size}/${senders.length}`);
console.log(`Distinct receipt skeletons: ${new Set(rcptSkels.values()).size}/${senders.length}`);
if (problems.length) {
  console.error("\nPROBLEMS:\n" + problems.map((p) => "  ✗ " + p).join("\n"));
  process.exit(1);
}
console.log("\nAll checks passed: 12 distinct link layouts, 12 distinct receipt layouts, no \"timesheet\" in any caregiver-facing output, no raw placeholders.");

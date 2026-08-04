import { describe, it, expect } from "vitest";
import {
  renderUnavailabilityEmail,
  COPY,
  UNAVAIL_VARIANT_KEYS,
} from "../../../supabase/functions/_shared/unavailabilityEmails.ts";

// ============================================================================
// The three emails that close the unavailability loop, rendered for TWO
// different LLCs. Two things are being proved:
//
//   1. IDENTITY. The twelve LLCs are presented to 1099 contractors as unrelated
//      employers. Each email must carry that caregiver's OWN home's name,
//      colours, font and reply-to — and never the parent company.
//
//   2. VOCABULARY. "time off", "PTO", "leave", "vacation", "sick day",
//      "request", "approved", "denied" and "granted" are worker-classification
//      signals under California's ABC test. None of them may reach a caregiver,
//      in any of the six rendered emails, in the subject, the HTML or the text
//      part.
// ============================================================================

// Two real-shaped llc_sender rows. Deliberately different in every dimension
// the renderer reads: layout variant, brand colour, button, font, name.
const LOVING_LEGACY = {
  llc_id: "LLC-0002",
  display_name: "Loving Legacy Care",
  email_variant: "card",
  brand_color: "#134C3F",
  brand_button: "#1F6F5C",
  brand_font: "Georgia, serif",
  from_address: "care@lovinglegacycare.com",
  reply_to: "care@lovinglegacycare.com",
};
const SAC_SENIOR_LIVING = {
  llc_id: "LLC-0010",
  display_name: "Sacramento Senior Living",
  email_variant: "receipt",
  brand_color: "#3B2A6B",
  brand_button: "#5A44A8",
  brand_font: "Helvetica, Arial, sans-serif",
  from_address: "hello@sacramentoseniorliving.org",
  reply_to: "hello@sacramentoseniorliving.org",
};

const KINDS = ["confirmation", "acknowledged", "conflict"];
const DATES = "Aug 12, 2026 – Aug 14, 2026";
const NOTE = "You're the only caregiver at H4 those two days.";

const render = (kind, sender, extra = {}) =>
  renderUnavailabilityEmail(kind, {
    sender,
    first: "Dana",
    datesLabel: DATES,
    officeNote: kind === "confirmation" ? null : NOTE,
    replyTo: sender.reply_to,
    ...extra,
  });

// Every rendered surface a caregiver can read.
const surfaces = (e) => `${e.subject}\n${e.html}\n${e.text}`;

describe("all three emails render for two different LLCs", () => {
  it("produces a subject, HTML and text part for every kind × LLC", () => {
    [LOVING_LEGACY, SAC_SENIOR_LIVING].forEach((sender) => {
      KINDS.forEach((kind) => {
        const e = render(kind, sender);
        expect(e.subject, `${kind}/${sender.llc_id} subject`).toBeTruthy();
        expect(e.html).toMatch(/^<!doctype html>/);
        expect(e.text.length).toBeGreaterThan(20);
        // The dates are the one fact every single one of them must state.
        expect(e.subject).toContain(DATES);
        expect(e.text).toContain(DATES);
      });
    });
  });
});

describe("identity is the caregiver's OWN LLC — never the parent company", () => {
  it("each email carries that LLC's display name, brand colour and font", () => {
    KINDS.forEach((kind) => {
      const a = render(kind, LOVING_LEGACY);
      const b = render(kind, SAC_SENIOR_LIVING);

      expect(a.html).toContain("Loving Legacy Care");
      expect(a.html).toContain("#134C3F");
      expect(a.html).toContain("Georgia, serif");

      expect(b.html).toContain("Sacramento Senior Living");
      expect(b.html).toContain("#3B2A6B");

      // And never each other's.
      expect(a.html).not.toContain("Sacramento Senior Living");
      expect(a.html).not.toContain("#3B2A6B");
      expect(b.html).not.toContain("Loving Legacy Care");
      expect(b.html).not.toContain("#134C3F");
    });
  });

  it("never names the parent company or its shared domain", () => {
    [LOVING_LEGACY, SAC_SENIOR_LIVING].forEach((sender) => {
      KINDS.forEach((kind) => {
        const all = surfaces(render(kind, sender));
        expect(all).not.toMatch(/sacramento senior care/i);
        expect(all).not.toContain("sacseniorcarecrm.com");
      });
    });
  });

  it("the reply-to shown is that LLC's own address", () => {
    KINDS.forEach((kind) => {
      expect(render(kind, LOVING_LEGACY).html).toContain("care@lovinglegacycare.com");
      expect(render(kind, SAC_SENIOR_LIVING).html).toContain("hello@sacramentoseniorliving.org");
    });
  });
});

describe("the layout follows each LLC's own email_variant", () => {
  it("a 'card' LLC and a 'receipt' LLC do not get the same chrome", () => {
    KINDS.forEach((kind) => {
      const card = render(kind, LOVING_LEGACY).html;
      const receipt = render(kind, SAC_SENIOR_LIVING).html;
      // card: rounded panel on the house sand background.
      expect(card).toContain("border-radius:16px");
      expect(card).toContain("#EDEAE3");
      // receipt: narrow monospace till slip with dashed rules.
      expect(receipt).toContain("Courier New");
      expect(receipt).toContain("dashed");
      expect(receipt).toContain("max-width:360px");
      expect(receipt).not.toContain("border-radius:16px");
    });
  });

  it("an unknown or blank variant falls back to 'card' rather than rendering nothing", () => {
    ["", null, undefined, "no-such-variant"].forEach((v) => {
      const e = render("conflict", { ...LOVING_LEGACY, email_variant: v });
      expect(e.html).toContain("border-radius:16px");
      expect(e.html).toContain("Loving Legacy Care");
    });
  });

  it("every variant states whose email this is, in that LLC's own colour", () => {
    // Two of the twelve chromes (minimal, receipt) are deliberately austere and
    // had no brand touch at all, which meant a caregiver at one of those LLCs
    // got an email with nothing of their home in it. Every variant now carries
    // the LLC's name AND its brand colour.
    UNAVAIL_VARIANT_KEYS.forEach((v) => {
      KINDS.forEach((kind) => {
        const html = render(kind, { ...SAC_SENIOR_LIVING, email_variant: v }).html;
        expect(html, `${v}/${kind} is missing the LLC name`).toContain("Sacramento Senior Living");
        expect(html, `${v}/${kind} is missing the LLC's brand colour`).toContain("#3B2A6B");
      });
    });
  });

  it("covers all twelve variants the caregiver emails use", () => {
    ["plaintext", "letterhead", "table", "memo", "minimal", "banner",
     "split", "checklist", "card", "receipt", "tiles", "letter"]
      .forEach((v) => expect(UNAVAIL_VARIANT_KEYS).toContain(v));
    // And every one of them actually renders all three kinds.
    UNAVAIL_VARIANT_KEYS.forEach((v) => {
      KINDS.forEach((kind) => {
        const e = render(kind, { ...LOVING_LEGACY, email_variant: v });
        expect(e.html, `${v}/${kind}`).toContain(DATES);
        expect(e.html).toMatch(/<\/body><\/html>$/);
      });
    });
  });
});

describe("1 — ON SUBMIT: the confirmation", () => {
  it("says we've noted it and that we'll staff around it", () => {
    const e = render("confirmation", LOVING_LEGACY);
    expect(e.text).toContain(`Thanks Dana — we've noted that you can't work ${DATES}. We'll staff around it.`);
  });

  it("adds the short-notice line ONLY when the notice was short, and does not scold", () => {
    const short = render("confirmation", LOVING_LEGACY, { shortNotice: true });
    const normal = render("confirmation", LOVING_LEGACY, { shortNotice: false });
    expect(short.text).toContain(
      "That's less than two weeks' notice, so we may not be able to cover it. We'll let you know.",
    );
    expect(normal.text).not.toContain("less than two weeks");
    // Nothing is withdrawn or refused — the notice is already saved.
    expect(short.text).not.toMatch(/cannot accept|too late|will not be|not allowed/i);
  });
});

describe("2 — ON ACKNOWLEDGE: short and final", () => {
  it("states the dates are noted and they're off the schedule", () => {
    const e = render("acknowledged", LOVING_LEGACY);
    expect(e.text).toContain("Hi Dana,");
    expect(e.text).toContain(`${DATES} — that's noted. You're not on the schedule for those days.`);
  });

  it("includes the office's optional note, attributed, when one was written", () => {
    const withNote = render("acknowledged", LOVING_LEGACY);
    expect(withNote.html).toContain("From the office:");
    expect(withNote.html).toContain(NOTE);

    const without = renderUnavailabilityEmail("acknowledged", {
      sender: LOVING_LEGACY, first: "Dana", datesLabel: DATES, officeNote: null,
    });
    expect(without.html).not.toContain("From the office:");
    // A missing optional note leaves no empty callout behind.
    expect(without.html).not.toContain("border-left:3px solid");
  });
});

describe("3 — ON CONFLICT: unmistakably not settled", () => {
  it("the subject cannot be confused with the acknowledgement at a glance", () => {
    const ack = render("acknowledged", LOVING_LEGACY).subject;
    const conflict = render("conflict", LOVING_LEGACY).subject;
    expect(ack).toBe(`Acknowledged — ${DATES}`);
    expect(conflict).toBe(`Coverage conflict — ${DATES} is not settled`);
    expect(conflict).not.toBe(ack);
    // The two words that carry the difference are both in the subject itself,
    // not buried in the body where a skimming caregiver will miss them.
    expect(conflict.toLowerCase()).toContain("conflict");
    expect(conflict.toLowerCase()).toContain("not settled");
    expect(conflict.toLowerCase()).not.toContain("acknowledged");
  });

  it("leads with the problem, names the caregiver, and never reads as agreement", () => {
    const e = render("conflict", LOVING_LEGACY);
    expect(e.text).toContain(`Dana — we have a problem covering ${DATES}.`);
    expect(e.text).not.toContain("that's noted");
    expect(e.text).not.toContain("You're not on the schedule");
    expect(e.text).not.toContain("We'll staff around it");
  });

  it("reproduces the office note verbatim and attributes it to the office", () => {
    const e = render("conflict", LOVING_LEGACY);
    expect(e.html).toContain("What the office says:");
    expect(e.html).toContain(NOTE);
    expect(e.text).toContain(NOTE);
  });

  it("tells them to speak to their home director", () => {
    const e = render("conflict", LOVING_LEGACY);
    expect(e.text).toContain(`This is not settled. Please speak to your home director before ${DATES}.`);
  });

  it("uses no red-alarm styling — the emphasis is typographic and brand-coloured", () => {
    const html = render("conflict", LOVING_LEGACY).html;
    // None of the alarm reds this codebase uses elsewhere (the reject buttons,
    // the conflict badge on the queue) appear here: the callout rule is the
    // LLC's own brand colour.
    ["#ff0000", "#dc2626", "#b91c1c", "#A63D3D", "#D89191", "#7A5518"]
      .forEach((hex) => expect(html.toLowerCase()).not.toContain(hex.toLowerCase()));
    expect(html).toContain(`border-left:3px solid ${LOVING_LEGACY.brand_color}`);
    // …but it is unmistakably weighted differently from an acknowledgement.
    expect(html).toContain("font-weight:700");
    expect(html.toLowerCase()).toContain("coverage conflict — not settled");
  });
});

describe("vocabulary — nothing that reads as employment reaches a caregiver", () => {
  // Substring matching on purpose: "requested", "approval" and "sick days" must
  // fail too, not just the bare words.
  const BANNED = [
    "time off", "time-off", "timeoff", "pto", "leave", "vacation",
    "sick day", "request", "approved", "approve", "denied", "deny", "granted",
  ];

  it("no banned word appears in any of the six emails", () => {
    [LOVING_LEGACY, SAC_SENIOR_LIVING].forEach((sender) => {
      KINDS.forEach((kind) => {
        [render(kind, sender), render(kind, sender, { shortNotice: true })].forEach((e) => {
          const all = surfaces(e).toLowerCase();
          BANNED.forEach((w) => {
            expect(all, `${kind}/${sender.llc_id} contains "${w}"`).not.toContain(w);
          });
        });
      });
    });
  });

  it("the COPY block itself — the single source of every sentence — is clean", () => {
    const flatten = (v) =>
      typeof v === "function" ? v("Dana", DATES) : typeof v === "string" ? v : Object.values(v).map(flatten).join(" ");
    const everySentence = flatten(COPY).toLowerCase();
    BANNED.forEach((w) => expect(everySentence, `COPY contains "${w}"`).not.toContain(w));
  });

  it("uses the vocabulary that IS approved for contractors", () => {
    const conf = render("confirmation", LOVING_LEGACY).text.toLowerCase();
    const ack = render("acknowledged", LOVING_LEGACY).text.toLowerCase();
    const con = render("conflict", LOVING_LEGACY).text.toLowerCase();
    expect(conf).toContain("can't work");
    expect(conf).toContain("staff around it");
    expect(conf).toContain("noted");
    expect(ack).toContain("noted");
    expect(con).toContain("conflict");
    expect(render("acknowledged", LOVING_LEGACY).subject.toLowerCase()).toContain("acknowledged");
  });
});

describe("hostile input cannot break the email", () => {
  it("escapes HTML in the office note instead of rendering it", () => {
    const e = renderUnavailabilityEmail("conflict", {
      sender: LOVING_LEGACY,
      first: 'Dana"><b>',
      datesLabel: DATES,
      officeNote: '<script>alert(1)</script> & "quoted"',
    });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.html).toContain("&amp;");
  });

  it("keeps a multi-line office note readable", () => {
    const e = renderUnavailabilityEmail("conflict", {
      sender: LOVING_LEGACY, datesLabel: DATES, first: "Dana",
      officeNote: "Line one.\nLine two.",
    });
    expect(e.html).toContain("Line one.<br>Line two.");
  });

  it("degrades rather than throwing when the sender row is empty", () => {
    const e = renderUnavailabilityEmail("conflict", { sender: {}, first: "", datesLabel: DATES, officeNote: NOTE });
    expect(e.subject).toContain(DATES);
    // A blank first name still greets a person, never "  — we have a problem".
    expect(e.text).toContain("there — we have a problem");
  });
});

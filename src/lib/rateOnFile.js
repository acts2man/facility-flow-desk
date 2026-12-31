// "Use rate on file" for the Rate Disclosure form: the new rate comes from the resident's ACTIVE billing profiles,
// as a starting point the person can still edit. Read only: nothing here writes a billing profile.
//
// Private pay profiles (payer canonical private_pay / private_pay_full_private_pay) are the resident's portion;
// any other non-charity payer is the program portion, with its payer name as the funding source.

const PRIVATE = new Set(["private_pay", "private_pay_full_private_pay"]);
const isCharity = (c) => String(c || "").includes("charity");

const money = (n) => (Math.round(n * 100) / 100).toFixed(2);

/**
 * profiles: billing_profile rows (resident_id's); aliases: payer_alias rows (id, canonical, alias).
 * Returns { available, block, note }. block fits the dialog's rate block ({resident_amount, resident_per, program_amount,
 * program_per, funding_source, total}); note says what was read, for the screen.
 */
export function rateOnFile(profiles, aliases, variant) {
  const byId = new Map((aliases || []).map((a) => [a.id, a]));
  const active = (profiles || []).filter(
    (p) => p && p.status === "active" && p.is_soft_deleted !== true && Number(p.rate_amount) > 0,
  );
  const perOf = (list) => (list.length && list.every((p) => /day|daily/i.test(String(p.rate_type || ""))) ? "day" : "month");
  const priv = [];
  const prog = [];
  for (const p of active) {
    const a = byId.get(p.payer_alias_id);
    const canon = String(a?.canonical || "").toLowerCase();
    if (PRIVATE.has(canon)) priv.push(p);
    else if (canon && !isCharity(canon)) prog.push(p);
  }
  const sum = (list) => list.reduce((t, p) => t + Number(p.rate_amount), 0);
  const names = [...new Set(prog.map((p) => byId.get(p.payer_alias_id)?.alias).filter(Boolean))];
  const block = {
    resident_amount: priv.length ? money(sum(priv)) : "",
    resident_per: perOf(priv),
    program_amount: "",
    program_per: "month",
    funding_source: "",
    total: "",
  };
  if (variant === "program_funded") {
    block.program_amount = prog.length ? money(sum(prog)) : "";
    block.program_per = perOf(prog);
    block.funding_source = names.join(", ");
  } else if (priv.length) {
    block.total = block.resident_per === "month" ? money(sum(priv)) : "";
  }
  const found = variant === "program_funded" ? priv.length + prog.length > 0 : priv.length > 0;
  return {
    available: found,
    block,
    note: found ? "Filled from the active billing profile(s). You can still change any amount." : "No active billing profile with a rate was found.",
  };
}

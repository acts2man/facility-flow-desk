// My Profile: the rules, with no React and no browser client in them.
// The database (migration 20261231131500_my_profile_contact_tax.sql) decides
// who "me" is and what is missing; this file only words it and decides when
// the once-a-day reminder shows.

export const MISSING_LABELS = Object.freeze({
  phone: "your phone number",
  email: "your email address",
  address: "your mailing address",
  tax_id: "your Social Security number or tax ID",
  legal_name: "your legal name for taxes",
  w9: "your W-9 form",
});

const ERRORS = Object.freeze({
  not_linked: "Your login is not linked to your payout record yet. Please ask the office to link it.",
  own_login: "You cannot link your own login. Ask another administrator.",
  login_inactive: "That login is not active.",
  payee_not_found: "That payee record was not found or is inactive.",
  staff_mismatch: "That payee record belongs to a different staff record.",
  staff_inactive: "That person's staff record is inactive.",
  already_linked: "That payee record is already linked to another login.",
  needs_second_admin: "A different administrator has to approve a link you asked for.",
  nothing_pending: "There is no waiting link for that login any more.",
  no_payee_record: "The office has not set you up for payouts yet, so there is no tax record to update. Please ask the office.",
  phone_invalid: "Enter a 10-digit US phone number.",
  email_invalid: "Enter a valid email address.",
  email_in_use: "That email address can't be used here. Use your own address, or ask the office.",
  try_again: "Please try again in a moment.",
  address_incomplete: "Enter the street and city.",
  state_invalid: "Enter the 2-letter state, for example CA.",
  zip_invalid: "Enter a 5-digit ZIP code (or ZIP+4).",
  bad_start_date: "Enter a real start date (not more than 90 days from today).",
  bad_days_off: "Enter a number of days, in whole or half days.",
  bad_setting: "That choice is not one of the options.",
  bad_reason: "Pick a reason.",
  bad_dates: "Check the dates: the last day can't be before the first, and the first day must be within the last month or the next year.",
  note_too_long: "Keep the note under 500 characters.",
  too_many_notices: "You already have several notices waiting for the office. Please wait for an answer, or call the office.",
  cannot_cancel: "That can't be taken back here any more. Please tell the office.",
  no_unavailability_route: "Your login can't report unavailability here yet. Please tell the office.",
  waiting_for_office: "Your tax form is waiting for the office to check it. You will be able to send another one after that.",
});

export function describeProfileError(code) {
  return ERRORS[code] || "Something went wrong. Please try again, or ask the office.";
}

/** "your phone number, your mailing address and your W-9 form" */
export function missingSentence(missing) {
  const parts = (Array.isArray(missing) ? missing : []).map((k) => MISSING_LABELS[k]).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  return parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
}

/** True when the tax side (what the 1099 needs) still lacks something. */
export function needsTaxInfo(missing) {
  return (Array.isArray(missing) ? missing : []).some((k) => ["tax_id", "legal_name", "w9", "address"].includes(k));
}

const KEY_PREFIX = "crm-my-profile-reminded:";

/** The reminder shows at most once per Pacific day, per login, and only while something is missing. */
export function shouldRemind(profile, uid, today, storage = globalThis.localStorage) {
  if (!uid || !today || !profile?.linked) return false;
  if (!Array.isArray(profile.missing) || profile.missing.length === 0) return false;
  try {
    return storage?.getItem(KEY_PREFIX + uid) !== today;
  } catch {
    return true;
  }
}

export function markReminded(uid, today, storage = globalThis.localStorage) {
  try { storage?.setItem(KEY_PREFIX + uid, today); } catch { /* private mode: remind again next load */ }
}

/** Splits a typed form into the save arguments: blank = leave as is (null). */
export function saveArgs(form) {
  const v = (x) => { const t = String(x ?? "").trim(); return t === "" ? null : t; };
  const street = v(form.street), city = v(form.city), state = v(form.state), zip = v(form.zip);
  const anyAddress = street || city || state || zip;
  return {
    p_phone: v(form.phone),
    p_email: v(form.email),
    p_street: anyAddress ? street ?? "" : null,
    p_city: anyAddress ? city ?? "" : null,
    p_state: anyAddress ? state ?? "" : null,
    p_zip: anyAddress ? zip ?? "" : null,
  };
}

export const UNAVAILABLE_REASONS = Object.freeze([
  { value: "vacation", label: "Vacation" },
  { value: "sick", label: "Sick" },
  { value: "personal", label: "Personal" },
  { value: "other", label: "Other" },
]);

export const MAKE_UP_DEADLINES = Object.freeze({
  same_pay_period: "within the same pay period",
  end_of_next_pay_period: "by the end of the next pay period",
});

/** The sentence under "Days off left". The make-up rule is a setting the owner has not picked yet. */
export function makeUpSentence(rule) {
  const when = MAKE_UP_DEADLINES[rule];
  return when
    ? `Days taken past your agreed number are made up ${when}.`
    : "The rule for making up extra days has not been set yet.";
}

/** "Jan 5" or "Jan 5 to Jan 9" (dates are YYYY-MM-DD, read as calendar days, no time zone shift). */
export function dateRangeLabel(from, to) {
  const f = (d) => {
    const [y, m, day] = String(d).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  };
  if (!from) return "";
  return !to || to === from ? f(from) : `${f(from)} to ${f(to)}`;
}

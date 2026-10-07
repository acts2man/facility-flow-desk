// The app's ONE PIN: 6 digits, one per person, stored hashed in
// sensitive_doc_pin (never in user_profile). It unlocks SSNs, tax IDs,
// Administrative Personnel secrets, facility passwords, Cheema / Social
// Security Card documents and ACH / Credit Card Forms. 5 wrong tries on ANY of
// those lock all of them for 15 minutes. Set or change it in the profile
// dialog; an exec clears it from Admin Users.
//
// Server side: supabase/migrations/20261007021931_unified_six_digit_pin.sql
// (_check_sensitive_doc_pin is the one check). Every PIN box reads from here.
export const PIN_LENGTH = 6;

export const PIN_RE = new RegExp(`^\\d{${PIN_LENGTH}}$`);

/** Keep digits only, cut to PIN_LENGTH. For onChange handlers. */
export const pinDigits = (value) => String(value ?? "").replace(/\D/g, "").slice(0, PIN_LENGTH);

export const PIN_WRONG_LENGTH_MESSAGE = `PIN must be ${PIN_LENGTH} digits`;

// What every screen says to someone who has no PIN yet.
export const PIN_NOT_SET_MESSAGE =
  `Set your ${PIN_LENGTH}-digit PIN in your profile first (click your name, top right).`;

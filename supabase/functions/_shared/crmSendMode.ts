// Which mode crm-send-messages runs its caller check in.
//
// Before: `(secret ?? "log") === "enforce"`. An unset or misspelled CRM_SEND_AUTH_MODE meant LOG-ONLY, i.e. the check
// recorded what it would refuse and sent the mail anyway. The lock lived in a secret nobody could see from the code.
//
// Now the lock is the default and the code decides: only the exact word "log" turns it off (a break-glass an operator
// must type on purpose); unset, empty, "enforce", "ENFORCE", "off", "false", "0" or a typo all ENFORCE. A missing secret
// can therefore never open the function.
export type CrmSendAuthMode = "enforce" | "log";

export function resolveCrmSendAuthMode(raw: string | null | undefined): CrmSendAuthMode {
  return (raw ?? "").trim().toLowerCase() === "log" ? "log" : "enforce";
}

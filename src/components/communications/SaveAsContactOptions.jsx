import React from "react";
import { useQuery } from "@tanstack/react-query";
import { addressesOfferingSave } from "@/lib/emailRecipients";
import { fetchSavedContactEmails, SAVED_CONTACT_EMAILS_KEY } from "@/lib/emailRecipientsApi";

/** Saved-contact addresses (lower-cased Set), shared by both composers. */
export function useSavedContactEmails() {
  return useQuery({
    queryKey: SAVED_CONTACT_EMAILS_KEY,
    queryFn: () => fetchSavedContactEmails(),
    staleTime: 60 * 1000,
  });
}

/**
 * One "Save as contact" checkbox per address in To / CC / BCC that is valid,
 * not already a saved contact and not a CRM (sacseniorcarecrm.com) address.
 * Nothing is saved here: the composer saves the ticked addresses after the
 * email is sent (saveContacts in src/lib/emailRecipientsApi.js).
 *
 * Until the saved list has loaded no box is shown, so an existing contact is
 * never offered by mistake (and the database refuses a duplicate anyway).
 *
 * Props:
 *   fields   — [to, cc, bcc] raw strings
 *   ticked   — Set of lower-cased addresses the user ticked
 *   onToggle — (email, checked) => void
 *   compact  — smaller text for the reply composer
 */
export default function SaveAsContactOptions({ fields, ticked, onToggle, compact = false }) {
  const { data: saved, isSuccess } = useSavedContactEmails();
  if (!isSuccess) return null;
  const offer = addressesOfferingSave(fields, saved);
  if (offer.length === 0) return null;

  const fontSize = compact ? "0.6875rem" : "0.75rem";
  return (
    <div
      style={{
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.25rem 0.875rem",
        padding: compact ? "0.3rem 1rem" : "0.4rem 0.75rem",
        borderBottom: "1px solid hsl(var(--border) / 0.5)",
        fontSize, color: "hsl(var(--muted-foreground))",
      }}
    >
      {offer.map(email => (
        <label
          key={email}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", cursor: "pointer", minWidth: 0 }}
        >
          <input
            type="checkbox"
            checked={ticked.has(email)}
            onChange={e => onToggle(email, e.target.checked)}
            aria-label={`Save ${email} as contact`}
          />
          <span>Save as contact</span>
          <span style={{
            color: "hsl(var(--foreground))", fontWeight: 500,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "16rem",
          }}>
            {email}
          </span>
        </label>
      ))}
    </div>
  );
}

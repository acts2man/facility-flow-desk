import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { addressesOfferingSave, normalizeEmail } from "@/lib/emailRecipients";
import { saveContacts, SAVED_CONTACT_EMAILS_KEY } from "@/lib/emailRecipientsApi";

/**
 * State for the "Save as contact" boxes in one composer.
 *
 *   ticked         Set of lower-cased addresses the user ticked
 *   toggle         (email, checked) => void
 *   rememberName   (candidate) => void  — a picked suggestion's name is used
 *                  as the contact's name if that address is saved
 *   saveTicked     (fields) => Promise<{created, existed, failed}|null>
 *                  Call ONLY after the email was sent. Saves the ticked
 *                  addresses that are still in To / CC / BCC; never throws.
 *   reset          () => void
 */
export function useSaveAsContact() {
  const qc = useQueryClient();
  const [ticked, setTicked] = useState(() => new Set());
  const names = useRef({});

  const toggle = useCallback((email, checked) => {
    const k = normalizeEmail(email);
    setTicked(prev => {
      const next = new Set(prev);
      if (checked) next.add(k); else next.delete(k);
      return next;
    });
  }, []);

  const rememberName = useCallback((candidate) => {
    const k = normalizeEmail(candidate?.email);
    const n = (candidate?.name || "").trim();
    if (k && n && normalizeEmail(n) !== k) names.current[k] = n;
  }, []);

  const reset = useCallback(() => {
    setTicked(new Set());
    names.current = {};
  }, []);

  const saveTicked = useCallback(async (fields) => {
    if (ticked.size === 0) return null;
    // Only addresses still in the fields and still offered (not saved).
    const saved = qc.getQueryData(SAVED_CONTACT_EMAILS_KEY) || new Set();
    const toSave = addressesOfferingSave(fields, saved).filter(e => ticked.has(e));
    if (toSave.length === 0) return null;
    const result = await saveContacts(toSave, names.current);
    qc.invalidateQueries({ queryKey: SAVED_CONTACT_EMAILS_KEY });
    qc.invalidateQueries({ queryKey: ["email-recipient-suggestions"] });
    qc.invalidateQueries({ queryKey: ["resolution-comm-contacts"] });
    return result;
  }, [qc, ticked]);

  return { ticked, toggle, rememberName, saveTicked, reset };
}

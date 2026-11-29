// The "Save to Billing Contact Directory" step of saving a billing profile, as one function that NEVER makes the profile
// save fail.
//
// Before: BillingProfileSection created the directory contact inside the profile's save. If the database refused the
// create (a login that may not write billing_contact, since PR #1209), the exception aborted the whole save and the
// profile was lost.
//
// Now: the directory is a convenience. Any failure of this step (the list, the create, a network error, a refusal)
// returns { contactId: null, notice } and the caller saves the profile anyway with the name, email, type and phone the
// person typed and NO link to a directory contact (billing_contact_id null). The caller shows `notice` after the profile
// is saved.
//
// The matching rules are unchanged from the form's old inline code: an existing contact with the same email, or the same
// name and type, is REUSED (no write at all) instead of creating a duplicate.

export const DIRECTORY_NOT_SAVED_TITLE = "Contact not saved to the directory";

/** Plain-words message for a person who is not a finance seat. No error codes. */
export function directoryNotSavedMessage(name) {
  const who = String(name || "").trim();
  return (
    `The billing profile was saved, but ${who ? `"${who}"` : "the contact"} was not added to the Billing Contact Directory ` +
    `(your login may not add directory contacts). The name and email you typed are saved on this profile. ` +
    `Ask an accounting manager if the contact should be added to the directory.`
  );
}

/**
 * @param {object} args
 * @param {object}  args.data              the form values (billing_contact_id / _name / _email / _type / _phone)
 * @param {boolean} args.saveToDirectory   the checkbox
 * @param {{ list: () => Promise<any[]>, create: (payload: object) => Promise<{id: string}> }} args.contactApi
 * @returns {Promise<{
 *   contactId: string|null,
 *   attempted: boolean,          // true when the directory step ran at all
 *   reusedExisting: object|null, // the existing contact that was reused instead of creating one
 *   created: boolean,            // a new directory contact was created
 *   notice: { title: string, description: string }|null,  // set when the step failed; the profile still saves
 *   error: unknown               // the underlying failure, for logging only
 * }>}
 */
export async function resolveContactForProfile({ data, saveToDirectory, contactApi }) {
  const alreadyLinked = data.billing_contact_id || null;
  const wantsDirectory = Boolean(data.billing_contact_name && !data.billing_contact_id && saveToDirectory);
  if (!wantsDirectory) {
    return { contactId: alreadyLinked, attempted: false, reusedExisting: null, created: false, notice: null, error: null };
  }

  try {
    const attemptedEmail = (data.billing_contact_email || "").toLowerCase().trim();
    const normalizedName = data.billing_contact_name.trim().toLowerCase();
    const contactType = data.billing_contact_type || "other";

    // Always fetch a fresh list for the duplicate check.
    const allContacts = await contactApi.list();

    // Hard duplicate check 1: exact email match.
    let existing = null;
    if (attemptedEmail) {
      existing = allContacts.find((c) => c.email && c.email.toLowerCase().trim() === attemptedEmail) || null;
    }
    // Hard duplicate check 2: same name + same type.
    if (!existing) {
      existing =
        allContacts.find(
          (c) => c.type === contactType && c.name && c.name.trim().toLowerCase() === normalizedName,
        ) || null;
    }
    if (existing) {
      return { contactId: existing.id, attempted: true, reusedExisting: existing, created: false, notice: null, error: null };
    }

    const created = await contactApi.create({
      name: data.billing_contact_name.trim(),
      type: contactType,
      email: attemptedEmail || undefined,
      phone: (data.billing_contact_phone || "").trim() || undefined,
      status: "active",
    });
    return { contactId: created.id, attempted: true, reusedExisting: null, created: true, notice: null, error: null };
  } catch (error) {
    return {
      contactId: null,
      attempted: true,
      reusedExisting: null,
      created: false,
      notice: { title: DIRECTORY_NOT_SAVED_TITLE, description: directoryNotSavedMessage(data.billing_contact_name) },
      error,
    };
  }
}

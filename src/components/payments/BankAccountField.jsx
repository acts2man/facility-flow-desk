import React from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { defaultBankAccount, bankAccountLabel } from "@/lib/paymentDecisions";

/**
 * The "Bank account" field of RecordPaymentDialog, in both of its modes.
 *
 * A company with ONE active account has no decision in this field, so it is
 * not drawn as one: the account is shown read-only, the way a locked value is
 * shown elsewhere in the dialog, and is what the payment is recorded against.
 * (It is also what record_contractor_payment and payout_run_mark_paid resolve
 * on their own when sent null — the fallback stays; the screen just stops
 * pretending there is something to choose.) Only a company with more than one
 * active account gets a real dropdown.
 *
 * @param {{
 *   accounts: Array<object>,            the company's ACTIVE accounts
 *   value: string,                      the selected account id ('' for none)
 *   onChange: (id: string) => void,     called only for a choice the operator makes
 *   loading?: boolean,                  the account list is still being read
 *   emptyText?: string,                 shown when there is no account to show
 * }} props
 */
export function BankAccountField({ accounts = [], value, onChange, loading = false, emptyText }) {
  const { account: only, single } = defaultBankAccount(accounts);
  const help = (
    <p className="mt-1 text-xs text-muted-foreground">
      This is the account the payment leaves from — it is what matches this payment to a line on
      the bank statement.
    </p>
  );

  let control;
  if (loading) {
    control = <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground">Loading…</div>;
  } else if (single) {
    // Read-only. Not a disabled dropdown, which reads as a field that is
    // broken or forgotten; a value, with nothing to do to it.
    control = (
      <div
        className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm"
        data-testid="bank-account-readonly"
      >
        {bankAccountLabel(only)}
      </div>
    );
  } else if (accounts.length > 1) {
    control = (
      <Select value={value || ""} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue placeholder="Choose" />
        </SelectTrigger>
        <SelectContent>
          {accounts.map((b) => (
            <SelectItem key={b.id} value={b.id}>{bankAccountLabel(b)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else {
    control = (
      <div className="flex h-10 items-center rounded-md border border-dashed bg-muted/40 px-3 text-sm text-muted-foreground">
        {emptyText || "No bank account."}
      </div>
    );
  }

  return (
    <div>
      <Label className="text-xs">Bank account</Label>
      {control}
      {help}
    </div>
  );
}

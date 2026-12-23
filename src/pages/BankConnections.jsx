// Bank Connections: live bank feeds through Plaid.
//
// The bank sign-in itself happens inside Plaid's own window (Plaid Link); the CRM never sees a bank password or code.
// Who can do what is decided by the database and the plaid-bank edge function, not by this page:
//   * an administrator (plaid_credentials_status().can_manage) saves the Plaid keys, connects, previews, starts,
//     syncs and disconnects;
//   * finance seats see the list read-only.
// A new login imports nothing until a person has looked at the preview and pressed Start importing.
import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { AlertCircle, KeyRound, Loader2, Plug, RefreshCw, FlaskConical, Unplug, CheckCircle2 } from "lucide-react";
import { format, parseISO, subDays } from "date-fns";
import { todayLA } from "@/lib/dateLA";
import {
  getPlaidOverview, getPlaidStatus, openPlaidLink, plaidBank, savePlaidKeys, summaryLines,
} from "@/lib/plaidBankApi";

const SKIP = "__skip__";

function when(ts) {
  if (!ts) return "never";
  try { return format(new Date(ts), "MMM d, yyyy h:mm a"); } catch { return String(ts); }
}

function KeysDialog({ open, onClose, onSaved }) {
  const [env, setEnv] = useState("sandbox");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    setSaving(true); setError(null);
    try {
      await savePlaidKeys(env, clientId.trim(), secret.trim());
      setClientId(""); setSecret("");
      onSaved();
    } catch (e) {
      setError(e?.message || "Could not save the keys.");
    } finally { setSaving(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Save Plaid keys</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Copy these from the Plaid dashboard (Developers, Keys). They are stored encrypted in the database and are never
            shown again. Leave a box blank to keep what is already saved.
          </p>
          <div>
            <Label>Environment</Label>
            <Select value={env} onValueChange={setEnv}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sandbox">Sandbox (test bank, fake data)</SelectItem>
                <SelectItem value="production">Production (real banks)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>client_id (same for both environments)</Label>
            <Input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <div>
            <Label>{env === "sandbox" ? "Sandbox secret" : "Production secret"}</Label>
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} />
          </div>
          {error && <p className="text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving || (!clientId.trim() && !secret.trim())}>
            {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Choose which CRM account each bank account feeds, and from which date. */
function MappingDialog({ state, onClose, onSubmit }) {
  const sandbox = state?.environment === "sandbox";
  const [choice, setChoice] = useState(() => {
    const out = {};
    for (const a of state?.accounts || []) out[a.account_id] = state?.current?.accountToBank?.[a.account_id] || state?.suggested?.[a.account_id] || SKIP;
    return out;
  });
  const [dates, setDates] = useState({});
  const [busy, setBusy] = useState(false);
  const crmById = Object.fromEntries((state?.crm_accounts || []).map((c) => [c.id, c]));
  const defaultDate = (crmId) => {
    if (sandbox) return format(subDays(parseISO(todayLA()), 90), "yyyy-MM-dd");
    return state?.current?.syncFrom?.[crmId] || crmById[crmId]?.suggested_sync_from || todayLA();
  };
  const chosen = Object.entries(choice).filter(([, v]) => v !== SKIP);
  const used = chosen.map(([, v]) => v);
  const dup = used.length !== new Set(used).size;
  const submit = async () => {
    const mapping = {};
    const syncFrom = {};
    for (const [pa, crm] of Object.entries(choice)) {
      mapping[pa] = crm === SKIP ? null : crm;
      if (crm !== SKIP) syncFrom[crm] = dates[crm] || defaultDate(crm);
    }
    setBusy(true);
    try { await onSubmit(mapping, syncFrom); } finally { setBusy(false); }
  };
  if (!state) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{sandbox ? "Sandbox test: pick a CRM account to compare against" : state.addMode ? "New accounts on this login: which CRM account does each feed?" : "Which CRM account does each bank account feed?"}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            {sandbox
              ? "Nothing is saved in a test. The preview only counts what would happen."
              : "Accounts are matched by their last four digits. Pick \u201cDo not import\u201d for any account that should not come into the CRM (for example a personal account). Transactions dated before the start date are left to the manual imports."}
          </p>
          {(state.accounts || []).map((a) => {
            const crm = choice[a.account_id];
            return (
              <div key={a.account_id} className="grid grid-cols-1 md:grid-cols-3 gap-2 items-center border rounded p-2">
                <div>
                  <div className="font-medium">{a.name || "Account"} <span className="text-muted-foreground">{"\u2022\u2022"}{a.mask || "????"}</span></div>
                  <div className="text-xs text-muted-foreground">{[a.type, a.subtype].filter(Boolean).join(" / ")}</div>
                </div>
                <Select value={crm} onValueChange={(v) => setChoice((c) => ({ ...c, [a.account_id]: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SKIP}>Do not import</SelectItem>
                    {(state.crm_accounts || []).map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.llc_id} {c.bank_name} {c.last_four}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {crm !== SKIP ? (
                  <div>
                    <Label className="text-xs">Start date</Label>
                    <Input type="date" value={dates[crm] || defaultDate(crm)} onChange={(e) => setDates((d) => ({ ...d, [crm]: e.target.value }))} />
                    {!sandbox && crmById[crm]?.last_manual_date && (
                      <div className="text-xs text-muted-foreground">Last manual import row: {crmById[crm].last_manual_date}</div>
                    )}
                  </div>
                ) : <div />}
              </div>
            );
          })}
          {dup && <p className="text-red-600">Two bank accounts point at the same CRM account.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={busy || dup || chosen.length === 0}>
            {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}{sandbox ? "Run the test preview" : "Save and preview"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SummaryDialog({ result, onClose, onStart }) {
  const [busy, setBusy] = useState(false);
  if (!result) return null;
  const s = result.summary || {};
  const samples = [...(s.sample_new || []).map((r) => ({ ...r, kind: "New" })), ...(s.sample_matched || []).map((r) => ({ ...r, kind: "Matched" }))];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{result.title}</DialogTitle></DialogHeader>
        <ul className="list-disc pl-5 text-sm space-y-1">
          {summaryLines(s, result.dryRun).map((l) => <li key={l}>{l}</li>)}
        </ul>
        {samples.length > 0 && (
          <div className="max-h-64 overflow-auto border rounded text-xs">
            <table className="w-full">
              <thead><tr className="text-left bg-muted"><th className="p-1">What</th><th className="p-1">Date</th><th className="p-1">Amount</th><th className="p-1">Description</th></tr></thead>
              <tbody>
                {samples.map((r, i) => (
                  <tr key={i} className="border-t">
                    <td className="p-1">{r.kind}</td><td className="p-1">{r.date}</td>
                    <td className="p-1">{r.direction === "credit" ? "+" : "-"}${Number(r.amount).toFixed(2)}</td>
                    <td className="p-1">{r.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          {onStart && (
            <Button onClick={async () => { setBusy(true); try { await onStart(); } finally { setBusy(false); } }} disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Start importing
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function BankConnections() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [keysOpen, setKeysOpen] = useState(false);
  const [mapping, setMapping] = useState(null); // { item_id, environment, accounts, crm_accounts, suggested, current }
  const [result, setResult] = useState(null); // { title, summary, dryRun, startItem }
  const [busy, setBusy] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);

  const statusQ = useQuery({ queryKey: ["plaid-status"], queryFn: getPlaidStatus, retry: false });
  const overviewQ = useQuery({ queryKey: ["plaid-overview"], queryFn: getPlaidOverview, retry: false });
  const status = statusQ.data;
  const canManage = !!status?.can_manage;
  const items = overviewQ.data || [];
  const refresh = () => { qc.invalidateQueries({ queryKey: ["plaid-status"] }); qc.invalidateQueries({ queryKey: ["plaid-overview"] }); };

  const fail = (r) => toast({ title: "Not done", description: r?.message || "Something went wrong.", variant: "destructive" });

  const connect = async (environment) => {
    setBusy(environment);
    try {
      const t = await plaidBank("link_token", { environment });
      if (!t.ok) return fail(t);
      const linked = await openPlaidLink(t.link_token);
      if (!linked) return;
      const ex = await plaidBank("exchange", { environment, public_token: linked.public_token, institution: linked.institution });
      if (!ex.ok) return fail(ex);
      refresh();
      setMapping({ ...ex, environment });
    } catch (e) {
      fail({ message: e?.message });
    } finally { setBusy(null); }
  };

  const submitMapping = async (map, syncFrom) => {
    const st = mapping;
    if (st.addMode) {
      const p = await plaidBank("add_accounts", { item_id: st.item_id, mapping: map, sync_from: syncFrom, dry_run: true });
      if (!p.ok) return fail(p);
      setMapping(null);
      setResult({ title: "Preview of the new accounts (nothing written yet)", summary: p.summary, dryRun: true, addPayload: { item_id: st.item_id, mapping: map, sync_from: syncFrom } });
      return;
    }
    if (st.environment === "sandbox") {
      const p = await plaidBank("preview", { item_id: st.item_id, mapping: map, sync_from: syncFrom });
      if (!p.ok) return fail(p);
      setMapping(null);
      setResult({ title: "Sandbox test preview (nothing was saved)", summary: p.summary, dryRun: true, sandboxItem: st.item_id });
      return;
    }
    const s = await plaidBank("save_mapping", { item_id: st.item_id, mapping: map, sync_from: syncFrom });
    if (!s.ok) return fail(s);
    const p = await plaidBank("preview", { item_id: st.item_id });
    setMapping(null);
    refresh();
    if (!p.ok) return fail(p);
    setResult({ title: "Preview of the first import (nothing written yet)", summary: p.summary, dryRun: true, startItem: st.item_id });
  };

  const startImport = async (itemId) => {
    const r = await plaidBank("start_import", { item_id: itemId });
    refresh();
    if (!r.ok) { setResult(null); return fail(r); }
    setResult({ title: "Import started", summary: r.summary, dryRun: false });
    toast({ title: "Importing", description: "This login now syncs once a day." });
  };

  const finishAdd = async (payload) => {
    const r = await plaidBank("add_accounts", { ...payload, dry_run: false });
    refresh();
    if (!r.ok) { setResult(null); return fail(r); }
    setResult({ title: `Added ${r.added} account(s)`, summary: r.summary, dryRun: false });
    toast({ title: "Accounts added", description: "They now sync once a day with the rest of this login." });
  };

  const run = async (label, fn) => {
    setBusy(label);
    try { await fn(); } catch (e) { fail({ message: e?.message }); } finally { setBusy(null); refresh(); }
  };

  const preview = (item) => run(`preview-${item.id}`, async () => {
    const p = await plaidBank("preview", { item_id: item.id });
    if (!p.ok) return fail(p);
    setResult({ title: `Preview: ${item.institution_name} (nothing written)`, summary: p.summary, dryRun: true, startItem: item.sync_enabled ? null : item.id });
  });
  const syncNow = (item) => run(`sync-${item.id}`, async () => {
    const r = await plaidBank("sync", { item_id: item.id });
    if (!r.ok) return fail(r);
    setResult({ title: `Synced ${item.institution_name}`, summary: r.summary, dryRun: false });
  });
  const changeAccounts = (item) => run(`acc-${item.id}`, async () => {
    const r = await plaidBank("accounts", { item_id: item.id });
    if (!r.ok) return fail(r);
    setMapping({ ...r, item_id: item.id, environment: item.environment });
  });
  const reconnect = (item) => run(`re-${item.id}`, async () => {
    const t = await plaidBank("link_token", { item_id: item.id });
    if (!t.ok) return fail(t);
    const linked = await openPlaidLink(t.link_token);
    if (!linked) return;
    if (item.sync_enabled) {
      const r = await plaidBank("sync", { item_id: item.id });
      if (!r.ok) return fail(r);
    }
    toast({ title: "Reconnected", description: item.institution_name });
  });
  // Share more accounts from the same bank login (Plaid update mode with the account picker). Only the accounts that
  // are not on this login yet are offered; the ones already importing are not touched.
  const addAccounts = (item) => run(`add-${item.id}`, async () => {
    const t = await plaidBank("link_token", { item_id: item.id, add_accounts: true });
    if (!t.ok) return fail(t);
    const linked = await openPlaidLink(t.link_token);
    if (!linked) return;
    const r = await plaidBank("accounts", { item_id: item.id });
    if (!r.ok) return fail(r);
    const onLogin = r.current?.accountToBank || {};
    const sharedIds = new Set((r.accounts || []).map((a) => a.account_id));
    if (Object.keys(onLogin).some((pa) => !sharedIds.has(pa))) {
      return fail({ message: "An account that is already importing was unticked at the bank. Nothing was changed. Press Add accounts again and keep every account that is importing ticked." });
    }
    const fresh = (r.accounts || []).filter((a) => !onLogin[a.account_id]);
    if (fresh.length === 0) return toast({ title: "No new accounts", description: "The bank did not share any account that is not already here." });
    const taken = new Set(Object.values(onLogin));
    setMapping({
      ...r, accounts: fresh, current: null, item_id: item.id, environment: item.environment, addMode: true,
      crm_accounts: (r.crm_accounts || []).filter((c) => !taken.has(c.id)),
    });
  });
  const remove = (item) => run(`rm-${item.id}`, async () => {
    const r = await plaidBank("remove", { item_id: item.id });
    setConfirmRemove(null);
    if (!r.ok) return fail(r);
    toast({ title: "Disconnected", description: "Transactions already imported stay in the CRM." });
  });

  const endSandbox = async (itemId) => {
    await plaidBank("remove", { item_id: itemId });
    refresh();
  };

  if (statusQ.isError) {
    return (
      <div className="p-4 md:p-6">
        <PageHeader title="Bank Connections" subtitle="Live bank feeds" />
        <Card><CardContent className="p-6 flex gap-2 items-center"><AlertCircle className="h-5 w-5 text-amber-600" />Bank Connections is not available for your role.</CardContent></Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Bank Connections" subtitle="Live bank feeds through Plaid. Transactions arrive once a day and go to Expense Coding like a manual import." />

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><KeyRound className="h-4 w-4" />Plaid keys</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={status?.client_id ? "default" : "outline"}>client_id {status?.client_id ? "saved" : "missing"}</Badge>
          <Badge variant={status?.sandbox ? "default" : "outline"}>Sandbox secret {status?.sandbox ? "saved" : "missing"}</Badge>
          <Badge variant={status?.production ? "default" : "outline"}>Production secret {status?.production ? "saved" : "missing"}</Badge>
          {canManage && <Button size="sm" variant="outline" onClick={() => setKeysOpen(true)}>Save keys</Button>}
        </CardContent>
      </Card>

      {canManage && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Connect</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2 text-sm">
            <Button variant="outline" disabled={!status?.client_id || !status?.sandbox || !!busy} onClick={() => connect("sandbox")}>
              {busy === "sandbox" ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FlaskConical className="h-4 w-4 mr-1" />}Run a Sandbox test
            </Button>
            <Button disabled={!status?.client_id || !status?.production || !!busy} onClick={() => connect("production")}>
              {busy === "production" ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plug className="h-4 w-4 mr-1" />}Connect a bank login
            </Button>
            <p className="w-full text-muted-foreground">
              The bank sign-in opens in Plaid's own window. The account holder types the bank username, password and any
              code there; the CRM never sees them. One sign-in can cover several accounts at the same bank.
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Connected bank logins</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {overviewQ.isLoading && <Loader2 className="h-5 w-5 animate-spin" />}
          {!overviewQ.isLoading && items.length === 0 && <p className="text-sm text-muted-foreground">No bank is connected yet.</p>}
          {items.map((item) => (
            <div key={item.id} className="border rounded p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{item.institution_name}</span>
                {item.environment === "sandbox" && <Badge variant="outline">Sandbox test</Badge>}
                {item.status === "login_required" && <Badge variant="destructive">Needs sign-in again</Badge>}
                {item.status === "error" && <Badge variant="destructive">Error {item.error_code}</Badge>}
                {item.status === "active" && item.sync_enabled && <Badge><CheckCircle2 className="h-3 w-3 mr-1" />Importing daily</Badge>}
                {item.environment === "production" && !item.sync_enabled && <Badge variant="outline">Not importing yet</Badge>}
                <span className="text-xs text-muted-foreground">Last sync: {when(item.last_synced_at)}</span>
              </div>
              <div className="text-sm">
                {(item.accounts || []).length === 0
                  ? <span className="text-muted-foreground">No account chosen yet.</span>
                  : (item.accounts || []).map((a) => (
                    <div key={a.bank_account_id}>{a.llc_id} {a.bank_name} {a.last_four}: from {a.sync_from}, {a.plaid_rows} row(s) from the feed</div>
                  ))}
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  {item.environment === "production" && !item.sync_enabled && (
                    <>
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => changeAccounts(item)}>Choose accounts</Button>
                      {(item.accounts || []).length > 0 && <Button size="sm" disabled={!!busy} onClick={() => preview(item)}>Preview first import</Button>}
                    </>
                  )}
                  {item.environment === "production" && item.sync_enabled && (
                    <>
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => syncNow(item)}>
                        {busy === `sync-${item.id}` ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1" />}Sync now
                      </Button>
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => addAccounts(item)}>
                        {busy === `add-${item.id}` ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plug className="h-4 w-4 mr-1" />}Add accounts
                      </Button>
                    </>
                  )}
                  {item.environment === "production" && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => reconnect(item)}>Reconnect</Button>}
                  <Button size="sm" variant="ghost" className="text-red-600" disabled={!!busy} onClick={() => setConfirmRemove(item)}>
                    <Unplug className="h-4 w-4 mr-1" />{item.environment === "sandbox" ? "End test" : "Disconnect"}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <KeysDialog open={keysOpen} onClose={() => setKeysOpen(false)} onSaved={() => { setKeysOpen(false); refresh(); toast({ title: "Keys saved" }); }} />
      {mapping && <MappingDialog key={mapping.item_id} state={mapping} onClose={() => { if (mapping.environment === "sandbox") endSandbox(mapping.item_id); setMapping(null); }} onSubmit={submitMapping} />}
      <SummaryDialog
        result={result}
        onClose={() => { if (result?.sandboxItem) endSandbox(result.sandboxItem); setResult(null); }}
        onStart={result?.startItem ? () => startImport(result.startItem) : result?.addPayload ? () => finishAdd(result.addPayload) : null}
      />
      <Dialog open={!!confirmRemove} onOpenChange={(o) => !o && setConfirmRemove(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{confirmRemove?.environment === "sandbox" ? "End this test?" : `Disconnect ${confirmRemove?.institution_name}?`}</DialogTitle></DialogHeader>
          <p className="text-sm">The bank feed stops and Plaid forgets this login. Transactions already imported stay in the CRM. Connecting again later needs a new bank sign-in.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRemove(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => remove(confirmRemove)} disabled={!!busy}>Disconnect</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

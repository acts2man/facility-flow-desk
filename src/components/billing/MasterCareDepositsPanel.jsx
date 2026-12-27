import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Loader2, CheckCircle2 } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { groupMcPlans, sumMcPlans, mcPlanCanApply, mcMemoName, applyMcPlan, MC_ACTION_LABELS } from "@/lib/mcDepositPosting";

function money(n) {
  return "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function day(d) {
  try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d || ""; }
}

// Deposit Matching > MasterCare. Every MasterCare deposit from the last 90 days that is not matched yet, with what
// the CRM would do with it. A person presses the button; nothing posts on its own from here.
export default function MasterCareDepositsPanel({ llcLabel = (x) => x }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(null);
  const q = useQuery({
    queryKey: ["mc-deposit-queue"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("mc_deposit_queue", {});
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
  });

  if (q.isLoading) return <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin" /></div>;
  if (q.error) return <p className="text-sm text-red-600">Could not load MasterCare deposits: {q.error.message}</p>;
  const groups = groupMcPlans(q.data);

  async function apply(plan) {
    setBusy(plan.bank_transaction_id);
    const r = await applyMcPlan(supabase, plan);
    setBusy(null);
    if (r.ok) {
      toast({ title: plan.action === "post_new" ? "Payment posted" : "Deposit tied to the payment",
              description: `${plan.resident_name || ""} ${money(plan.amount)}` });
    } else {
      toast({ title: "Not posted", description: r.error, variant: "destructive" });
    }
    qc.invalidateQueries({ queryKey: ["mc-deposit-queue"] });
  }

  const section = (key, hint) => {
    const rows = groups[key];
    return (
      <div className="mb-6" key={key}>
        <div className="flex items-baseline gap-2 mb-1">
          <h3 className="font-semibold text-sm">{MC_ACTION_LABELS[key]}</h3>
          <span className="text-xs text-muted-foreground">{rows.length} deposit(s), {money(sumMcPlans(rows))}</span>
        </div>
        <p className="text-xs text-muted-foreground mb-2">{hint}</p>
        {rows.length === 0 ? <p className="text-xs text-muted-foreground">None.</p> : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead><TableHead>Company</TableHead><TableHead className="text-right">Amount</TableHead>
                <TableHead>Memo name</TableHead><TableHead>Resident</TableHead><TableHead>What the CRM found</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.bank_transaction_id}>
                  <TableCell className="whitespace-nowrap text-xs">{day(p.date)}</TableCell>
                  <TableCell className="text-xs">{llcLabel(p.llc_id)}</TableCell>
                  <TableCell className="text-right text-xs font-medium">{money(p.amount)}</TableCell>
                  <TableCell className="text-xs">{mcMemoName(p)}</TableCell>
                  <TableCell className="text-xs">{p.resident_name || "-"}</TableCell>
                  <TableCell className="text-xs">
                    {p.confidence && (
                      <Badge variant={p.confidence === "high" ? "default" : "secondary"} className="mr-1 text-[10px]">
                        {p.confidence === "high" ? "Sure" : "Check"}
                      </Badge>
                    )}
                    {p.reason}
                    {p.invoice_number && <> Invoice <span className="font-medium">{p.invoice_number}</span> ({day(p.period_start)}).</>}
                    {p.open_invoices && <div className="text-muted-foreground">{p.candidate_invoices ? "Could be" : "Open"}: {p.open_invoices}</div>}
                  </TableCell>
                  <TableCell>
                    {mcPlanCanApply(p) && (
                      <Button size="sm" className="h-7 text-xs" disabled={busy !== null} onClick={() => apply(p)}>
                        {busy === p.bank_transaction_id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3 mr-1" />}
                        {p.action === "post_new" ? "Post" : "Tie"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    );
  };

  return (
    <div>
      <p className="text-xs text-muted-foreground mb-4">
        MasterCare deposits from the last 90 days that are not matched yet. Each button checks the deposit again before
        it posts, and refuses if anything changed. "Check" rows have more than one possible answer: look before you press.
      </p>
      {section("link_existing", "A payment for this money is already in the CRM. Tying it to the bank line posts nothing new.")}
      {section("post_new", "No payment is posted yet. Posting adds one payment to the invoice shown, from this company only.")}
      {section("hold", "The CRM cannot tell where this money goes. Use the Queue tab, or start an intercompany transfer when the money landed in the wrong company.")}
    </div>
  );
}

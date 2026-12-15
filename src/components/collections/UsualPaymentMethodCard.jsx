import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { payerNameLabel } from "@/lib/collectionsPayer";
import {
  USUAL_PAYMENT_METHODS,
  USUAL_PAYMENT_METHOD_NOTE,
} from "@/lib/usualPaymentMethod";

/**
 * "Usually pays by" per payer on a resident's Collections tab (TKT-01039).
 *
 * Reads public.collection_usual_payment_method (row security: finance seats
 * only) and writes ONLY through collections_set_usual_payment_method(). If the
 * read fails (no access, or the migration is not applied yet) the card draws
 * nothing, so no seat sees a control the database would refuse.
 */
export default function UsualPaymentMethodCard({ residentId, payerIds = [], aliasNameById = {} }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const queryKey = ["collection-usual-payment-method", residentId];

  const { data: rows, isError } = useQuery({
    queryKey,
    enabled: !!residentId && payerIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("collection_usual_payment_method")
        .select("payer_alias_id, method, set_at")
        .eq("resident_id", residentId);
      if (error) throw error;
      return data || [];
    },
    retry: false,
  });

  const save = useMutation({
    mutationFn: async ({ payerAliasId, method }) => {
      const { error } = await supabase.rpc("collections_set_usual_payment_method", {
        p_resident_id: residentId,
        p_payer_alias_id: payerAliasId,
        p_method: method,
        p_note: null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      toast({ title: "Usual payment method saved" });
    },
    onError: (e) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  if (!residentId || payerIds.length === 0 || isError || !rows) return null;

  const byPayer = Object.fromEntries(rows.map((r) => [r.payer_alias_id, r.method]));

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Wallet className="w-4 h-4" />
          Usually pays by
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {payerIds.map((pid) => (
          <div key={pid} className="flex items-center justify-between gap-3">
            <span className="text-sm">{payerNameLabel(aliasNameById[pid] || "") || "Payer"}</span>
            <Select
              value={byPayer[pid] || "none"}
              onValueChange={(method) => save.mutate({ payerAliasId: pid, method })}
              disabled={save.isPending}
            >
              <SelectTrigger className="h-8 w-64 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {USUAL_PAYMENT_METHODS.map((m) => (
                  <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
        <p className="text-[11px] text-muted-foreground">{USUAL_PAYMENT_METHOD_NOTE}</p>
      </CardContent>
    </Card>
  );
}

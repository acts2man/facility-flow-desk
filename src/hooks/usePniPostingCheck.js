import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

/**
 * Active payment arrangements and open invoices for the residents about to get
 * a P&I posting. Read only. On a read error it returns empty lists, so the
 * posting is never blocked by this check (the warning is a prompt, not a gate).
 */
export function usePniPostingCheck(residentIds, enabled = true) {
  const ids = [...new Set((residentIds || []).filter(Boolean))].sort();
  return useQuery({
    queryKey: ["pni-posting-check", ids.join(",")],
    enabled: enabled && ids.length > 0,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const [plans, invoices] = await Promise.all([
        supabase.from("collection_payment_plan").select("id,resident_id,status").in("resident_id", ids).eq("status", "active"),
        supabase.from("accounting_invoice")
          .select("id,resident_id,balance,due_date,status,invoice_type,is_soft_deleted")
          .in("resident_id", ids).gt("balance", 0),
      ]);
      const byResident = {};
      for (const id of ids) byResident[id] = { plans: [], invoices: [] };
      for (const p of plans.data || []) byResident[p.resident_id]?.plans.push(p);
      for (const i of invoices.data || []) byResident[i.resident_id]?.invoices.push(i);
      return byResident;
    },
  });
}

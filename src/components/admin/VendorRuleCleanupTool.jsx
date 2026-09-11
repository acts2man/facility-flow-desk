import { listAll } from "@/lib/paginatedFetch";
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { Trash2, AlertTriangle, RefreshCw } from "lucide-react";
import { displayActor, resolveCurrentActor } from "@/lib/billingAudit";

/**
 * VendorRuleCleanupTool — App-Manager-only utility for deleting bad/seed
 * VendorRule records in bulk. Lists every VendorRule across all LLCs (no
 * scope filter, intentionally) so an admin can audit and cull.
 *
 * Deletions are:
 *   - Confirmed via a dialog that lists exactly which rows will be deleted.
 *   - Logged to console.info as structured payloads so they show up in
 *     browser DevTools history. No backend audit entity fits VendorRule
 *     deletes cleanly today (BillingAuditLog needs resident_id; LLCAuditLog
 *     is LLC-meta-only; ActivityLog enum doesn't include rule deletes).
 *     A formal audit channel for admin tools is captured as a followup.
 *
 * Visibility is controlled by the parent — this component does NOT gate
 * itself. Render only when functionalRole === "app_manager".
 */
export default function VendorRuleCleanupTool() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { data: rules = [], isLoading, refetch } = useQuery({
    queryKey: ["vendor-rules-cleanup-all"],
    queryFn: () => listAll("VendorRule", "-created_date"),
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => listAll("ExpenseCategory", "name"),
  });
  const categoryById = React.useMemo(
    () => Object.fromEntries(categories.map(c => [c.id, c])),
    [categories]
  );

  const toggleId = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === rules.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(rules.map(r => r.id)));
    }
  };

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const ids = Array.from(selectedIds);
      const idToRule = Object.fromEntries(rules.map(r => [r.id, r]));
      const performedAt = new Date().toISOString();
      const me = await resolveCurrentActor(base44).catch(() => null);

      const deleted = [];
      const failed = [];
      for (const id of ids) {
        const rule = idToRule[id];
        try {
          await base44.entities.VendorRule.delete(id);
          deleted.push(rule);
          console.info("[VendorRuleCleanupTool] deleted VendorRule", {
            performed_at: performedAt,
            performed_by: displayActor(me),
            id: rule.id,
            llc_id: rule.llc_id || null,
            vendor_name: rule.vendor_name ?? rule.vendor_name_pattern ?? null,
            expense_category_id: rule.expense_category_id ?? null,
            suggested_gl_code: rule.suggested_gl_code ?? null,
            is_active: rule.is_active,
            times_used: rule.times_used || 0,
            created_date: rule.created_date,
          });
        } catch (err) {
          failed.push({ id, error: err.message });
          console.error("[VendorRuleCleanupTool] delete failed", { id, error: err.message });
        }
      }

      return { deleted, failed };
    },
    onSuccess: ({ deleted, failed }) => {
      setSelectedIds(new Set());
      setConfirmOpen(false);
      qc.invalidateQueries({ queryKey: ["vendor-rules-cleanup-all"] });
      qc.invalidateQueries({ queryKey: ["vendor-rules"] });
      if (failed.length === 0) {
        toast({ title: `Deleted ${deleted.length} rule${deleted.length === 1 ? "" : "s"}` });
      } else if (deleted.length === 0) {
        toast({
          title: "All deletes failed",
          description: failed[0]?.error || "Unknown error",
          variant: "destructive",
        });
      } else {
        toast({
          title: `Partial: ${deleted.length} deleted, ${failed.length} failed`,
          description: "See console for details.",
          variant: "destructive",
        });
      }
    },
    onError: (err) => toast({ title: "Cleanup error", description: err.message, variant: "destructive" }),
  });

  const renderRuleSummary = (rule) => {
    const vendor = rule.vendor_name ?? rule.vendor_name_pattern ?? "(no vendor)";
    const cat = categoryById[rule.expense_category_id]?.name;
    const legacyGl = rule.suggested_gl_code;
    const target = cat || legacyGl || "(no target)";
    return `${vendor} → ${target}`;
  };

  const selectedRules = rules.filter(r => selectedIds.has(r.id));

  return (
    <Card className="mt-8 border-amber-200 bg-amber-50/30">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          Admin: Seed Data Cleanup
          <Badge variant="outline" className="text-[10px] uppercase tracking-wide ml-2">App Manager only</Badge>
        </CardTitle>
        <p className="text-xs text-muted-foreground mt-2">
          Lists every VendorRule across all LLCs so seed/test rows can be culled before live data starts flowing. Deletions are logged to your browser console. This tool stays in place for future cleanup needs.
        </p>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm text-muted-foreground">
            {isLoading ? "Loading…" : `${rules.length} total rule${rules.length === 1 ? "" : "s"}`}
            {selectedIds.size > 0 && ` · ${selectedIds.size} selected`}
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => refetch()} className="gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> Reload
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={selectedIds.size === 0 || deleteMutation.isPending}
              onClick={() => setConfirmOpen(true)}
              className="gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Selected ({selectedIds.size})
            </Button>
          </div>
        </div>

        {rules.length === 0 ? (
          <div className="text-center text-sm text-muted-foreground py-8">No VendorRule records found.</div>
        ) : (
          <div className="border rounded-md overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={selectedIds.size === rules.length && rules.length > 0}
                      onCheckedChange={toggleAll}
                      aria-label="Select all"
                    />
                  </TableHead>
                  <TableHead>Vendor / Target</TableHead>
                  <TableHead>LLC</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead className="text-right">Times Used</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="font-mono text-[11px]">ID</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.map(rule => (
                  <TableRow key={rule.id} className={selectedIds.has(rule.id) ? "bg-destructive/5" : ""}>
                    <TableCell>
                      <Checkbox
                        checked={selectedIds.has(rule.id)}
                        onCheckedChange={() => toggleId(rule.id)}
                        aria-label={`Select ${rule.vendor_name || rule.vendor_name_pattern || rule.id}`}
                      />
                    </TableCell>
                    <TableCell className="text-sm">{renderRuleSummary(rule)}</TableCell>
                    <TableCell className="text-xs font-mono">{rule.llc_id || "(global)"}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-[10px] ${rule.is_active === false ? "" : "bg-emerald-50 text-emerald-700 border-emerald-200"}`}>
                        {rule.is_active === false ? "Inactive" : "Active"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right text-xs">{rule.times_used || 0}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {rule.created_date ? format(parseISO(rule.created_date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="font-mono text-[11px] text-muted-foreground">{rule.id}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-destructive" />
              Delete {selectedRules.length} vendor rule{selectedRules.length === 1 ? "" : "s"}?
            </DialogTitle>
            <DialogDescription>
              This cannot be undone. Each deletion is logged to the browser console.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-72 overflow-y-auto border rounded-md p-3 space-y-1.5 text-sm bg-muted/20">
            {selectedRules.map(r => (
              <div key={r.id} className="flex justify-between gap-3">
                <span className="truncate">{renderRuleSummary(r)}</span>
                <span className="text-xs font-mono text-muted-foreground shrink-0">{r.llc_id || "(global)"}</span>
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={deleteMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? "Deleting…" : `Delete ${selectedRules.length}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

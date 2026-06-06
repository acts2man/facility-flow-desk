import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DollarSign, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { startOfMonth, endOfMonth, differenceInDays, format } from "date-fns";
import { formatDateOnly } from "@/lib/timezone";

const STATUS_COLORS = {
  pending: "bg-amber-100 text-amber-700",
  billed: "bg-blue-100 text-blue-700",
  paid: "bg-emerald-100 text-emerald-700",
};

const STATUS_FLOW = { pending: "billed", billed: "paid" };

export default function Revenue() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [generateOpen, setGenerateOpen] = useState(false);
  const [periodStart, setPeriodStart] = useState(format(startOfMonth(new Date()), "yyyy-MM-dd"));
  const [periodEnd, setPeriodEnd] = useState(format(endOfMonth(new Date()), "yyyy-MM-dd"));
  const [filterFacility, setFilterFacility] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");

  const { data: ledger = [], isLoading } = useQuery({
    queryKey: ["revenue-ledger"],
    queryFn: () => base44.entities.RevenueLedger.list("-created_date"),
  });
  const { data: assignments = [] } = useQuery({ queryKey: ["assignments"], queryFn: () => base44.entities.Assignment.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["all-billing-profiles"], queryFn: () => base44.entities.BillingProfile.list() });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const assignmentMap = useMemo(() => Object.fromEntries(assignments.map(a => [a.id, a])), [assignments]);

  // Enrich ledger rows with related data
  const enriched = useMemo(() => ledger.map(entry => {
    const resident = residentMap[entry.resident_id];
    const assignment = assignmentMap[entry.assignment_id];
    const bed = assignment ? bedMap[assignment.bed_id] : null;
    const room = bed ? roomMap[bed.room_id] : null;
    const facility = room ? facilityMap[room.facility_id] : null;
    return { ...entry, resident, assignment, bed, room, facility };
  }), [ledger, residentMap, assignmentMap, bedMap, roomMap, facilityMap]);

  // Filters
  const filtered = useMemo(() => enriched.filter(e => {
    if (filterFacility !== "all" && e.facility?.id !== filterFacility) return false;
    if (filterStatus !== "all" && e.status !== filterStatus) return false;
    return true;
  }), [enriched, filterFacility, filterStatus]);

  const totalAmount = filtered.reduce((sum, e) => sum + (e.amount || 0), 0);

  const generateMutation = useMutation({
    mutationFn: async () => {
      const activeAssignments = assignments.filter(a => a.status === "active");
      if (activeAssignments.length === 0) throw new Error("No active assignments found.");

      const start = new Date(periodStart);
      const end = new Date(periodEnd);
      const days = differenceInDays(end, start) + 1;

      const created = [];
      const skipped = [];

      for (const assignment of activeAssignments) {
        // Find active billing profile
        const profile = billingProfiles.find(
          p => p.resident_id === assignment.resident_id && p.status === "active"
        );
        if (!profile) { skipped.push(assignment.id); continue; }

        // Duplicate check: same assignment + same period
        const existing = ledger.find(
          e => e.assignment_id === assignment.id &&
               e.billing_period_start === periodStart &&
               e.billing_period_end === periodEnd
        );
        if (existing) { skipped.push(assignment.id); continue; }

        const amount = profile.rate_type === "daily"
          ? profile.rate_amount * days
          : profile.rate_amount;

        await base44.entities.RevenueLedger.create({
          resident_id: assignment.resident_id,
          assignment_id: assignment.id,
          billing_profile_id: profile.id,
          amount,
          billing_period_start: periodStart,
          billing_period_end: periodEnd,
          status: "pending",
        });
        created.push(assignment.id);
      }

      return { created: created.length, skipped: skipped.length };
    },
    onSuccess: ({ created, skipped }) => {
      qc.invalidateQueries({ queryKey: ["revenue-ledger"] });
      setGenerateOpen(false);
      toast({
        title: `${created} charge(s) generated`,
        description: skipped > 0 ? `${skipped} skipped (no billing profile or duplicate)` : undefined,
      });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const advanceStatusMutation = useMutation({
    mutationFn: ({ id, nextStatus }) => base44.entities.RevenueLedger.update(id, { status: nextStatus }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["revenue-ledger"] }),
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div>
      <PageHeader title="Revenue" description="Track charges tied to resident occupancy">
        <Button size="sm" onClick={() => setGenerateOpen(true)}>
          <Zap className="w-3.5 h-3.5 mr-1.5" />Generate Charges
        </Button>
      </PageHeader>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <Select value={filterFacility} onValueChange={setFilterFacility}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {facilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="w-32 h-8 text-xs"><SelectValue placeholder="All Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="billed">Billed</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
          </SelectContent>
        </Select>
        {filtered.length > 0 && (
          <div className="ml-auto flex items-center gap-1 text-sm text-muted-foreground">
            Total: <span className="font-semibold text-foreground">${totalAmount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          </div>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : filtered.length === 0 ? (
            <EmptyState icon={DollarSign} title="No revenue entries" description="Generate charges from active assignments to get started." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead className="hidden md:table-cell">Facility</TableHead>
                  <TableHead className="hidden lg:table-cell">Bed</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead className="hidden sm:table-cell">Billing Period</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(entry => (
                  <TableRow key={entry.id}>
                    <TableCell className="text-sm font-medium">
                      {entry.resident ? `${entry.resident.first_name} ${entry.resident.last_name}` : "—"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      {entry.facility?.name || "—"}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-sm text-muted-foreground">
                      {entry.room ? `Rm ${entry.room.room_number}` : ""}
                      {entry.bed ? ` / Bed ${entry.bed.bed_label}` : "—"}
                    </TableCell>
                    <TableCell className="text-sm font-semibold">
                      ${entry.amount?.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                      {formatDateOnly(entry.billing_period_start)} – {formatDateOnly(entry.billing_period_end)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs capitalize ${STATUS_COLORS[entry.status] || ""}`}>
                        {entry.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {STATUS_FLOW[entry.status] && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => advanceStatusMutation.mutate({ id: entry.id, nextStatus: STATUS_FLOW[entry.status] })}
                        >
                          → {STATUS_FLOW[entry.status]}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Generate Charges Dialog */}
      <Dialog open={generateOpen} onOpenChange={setGenerateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Generate Charges</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Creates a pending charge for each active assignment that has an active billing profile. Duplicate periods are skipped.
            </p>
            <div>
              <Label>Billing Period Start</Label>
              <Input type="date" value={periodStart} onChange={e => setPeriodStart(e.target.value)} />
            </div>
            <div>
              <Label>Billing Period End</Label>
              <Input type="date" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGenerateOpen(false)}>Cancel</Button>
            <Button
              onClick={() => generateMutation.mutate()}
              disabled={!periodStart || !periodEnd || generateMutation.isPending}
            >
              {generateMutation.isPending ? "Generating..." : "Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
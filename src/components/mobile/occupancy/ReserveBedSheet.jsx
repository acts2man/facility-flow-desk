import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, User } from "lucide-react";
import { base44 } from "@/api/base44Client";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import { useToast } from "@/components/ui/use-toast";
import DoNotReadmitGuardDialog from "@/components/residents/DoNotReadmitGuardDialog";
import { isDoNotReadmit } from "@/lib/doNotReadmit";

// Reserve-bed bottom sheet — mobile.
//
// IMPORTANT — There is NO `BedReservation` entity in this codebase. Phase 5
// audit confirmed that reservations are represented as an `Assignment` row
// with `status: "reserved"` (see src/pages/Assignments.jsx). The desktop
// `Assignments` page creates them the same way. We follow that pattern.
//
// Per the brief, fields are: resident picker (existing residents or pending
// leads), expected move-in date, payer, notes. "Payer" maps to BillingProfile
// — we don't pre-create one here; the field is captured for the notes and
// any downstream billing workflow.

export default function ReserveBedSheet({ open, onOpenChange, bed, room, facility }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [selectedResident, setSelectedResident] = useState(null);
  const [selectedLead, setSelectedLead] = useState(null);
  const [moveInDate, setMoveInDate] = useState("");
  const [payerHint, setPayerHint] = useState("");
  const [notes, setNotes] = useState("");
  const [dnrGuardOpen, setDnrGuardOpen] = useState(false);

  const { data: residents = [] } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list("-created_date"),
    enabled: open,
  });
  const { data: leads = [] } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date"),
    enabled: open,
  });

  // Lead candidates: not yet placed / not lost — most likely to be reserved.
  const openLeads = useMemo(
    () => leads.filter(l => l.status && !["placed", "closed_lost"].includes(l.status)),
    [leads],
  );

  // Search across residents + open leads simultaneously.
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return { residents: [], leads: [] };
    const matchName = (full) => full.toLowerCase().includes(q);
    const matchedResidents = residents
      .filter(r => matchName(`${r.first_name || ""} ${r.last_name || ""} ${r.full_name || ""}`))
      .slice(0, 5);
    const matchedLeads = openLeads
      .filter(l => matchName(`${l.full_name || ""} ${l.first_name || ""} ${l.last_name || ""}`))
      .slice(0, 5);
    return { residents: matchedResidents, leads: matchedLeads };
  }, [search, residents, openLeads]);

  const pick = (resident, lead) => {
    setSelectedResident(resident || null);
    setSelectedLead(lead || null);
    setSearch(
      resident
        ? (resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim())
        : (lead?.full_name || `${lead?.first_name || ""} ${lead?.last_name || ""}`.trim() || ""),
    );
  };

  const reset = () => {
    setSearch("");
    setSelectedResident(null);
    setSelectedLead(null);
    setMoveInDate("");
    setPayerHint("");
    setNotes("");
    setDnrGuardOpen(false);
  };

  // Warn before reserving a bed for a do-not-readmit resident. Read is
  // defensive → no-op pre-migration.
  const attemptReserve = () => {
    if (isDoNotReadmit(selectedResident)) {
      setDnrGuardOpen(true);
      return;
    }
    reserve.mutate();
  };

  const close = () => {
    reset();
    onOpenChange(false);
  };

  const reserve = useMutation({
    mutationFn: async () => {
      // Build notes payload — captures payer hint + free-form notes + lead link
      // since the Assignment entity itself has no payer / notes fields.
      const payloadNotes = [
        payerHint ? `Payer: ${payerHint}` : null,
        selectedLead ? `From lead: ${selectedLead.id}` : null,
        notes.trim() || null,
      ].filter(Boolean).join("\n");

      // For a lead-only reservation we'd need a Resident first; for Phase 5 we
      // require a Resident pick. Lead-only reservations are a Phase 6+ follow-up.
      if (!selectedResident) {
        throw new Error("Pick a resident to reserve the bed for.");
      }

      const assignment = await base44.entities.Assignment.create({
        resident_id: selectedResident.id,
        bed_id: bed?.id,
        // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
        start_date: moveInDate || new Date().toISOString().slice(0, 10),
        status: "reserved",
        ...(payloadNotes ? { notes: payloadNotes } : {}),
      });
      // Mirror the desktop pattern: update Bed.status to reserved.
      if (bed?.id) {
        try {
          await base44.entities.Bed.update(bed.id, { status: "reserved" });
        } catch (err) {
          // Non-fatal — the Assignment is the source of truth per CLAUDE.md.
          console.warn("Could not update Bed.status to reserved:", err);
        }
      }
      return assignment;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      toast({
        title: "Bed reserved",
        description: selectedResident
          ? `${selectedResident.first_name || ""} ${selectedResident.last_name || ""} → ${facility?.name || ""}`
          : undefined,
      });
      close();
    },
    onError: (err) => toast({ title: "Could not reserve", description: err.message, variant: "destructive" }),
  });

  const footer = (
    <>
      <button
        type="button"
        onClick={close}
        className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={attemptReserve}
        disabled={!selectedResident || reserve.isPending}
        className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
      >
        {reserve.isPending ? "Reserving…" : "Reserve bed"}
      </button>
    </>
  );

  return (
    <>
    <MobileBottomSheet
      open={open}
      onOpenChange={v => (v ? null : close())}
      eyebrow="Reserve bed"
      title={[facility?.name?.replace(/^#\d+\s*/, ""), room?.name, bed?.name].filter(Boolean).join(" · ") || "Bed"}
      footer={footer}
    >
      <div className="space-y-4">
        {/* Resident / lead search */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
              Resident or lead *
            </p>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                value={search}
                onChange={e => { setSearch(e.target.value); setSelectedResident(null); setSelectedLead(null); }}
                placeholder="Search by name…"
                className="w-full h-11 pl-9 pr-3 rounded-md border border-input bg-transparent text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            {search.trim() && !selectedResident && !selectedLead ? (
              <div className="mt-2 bg-card border border-border rounded-md overflow-hidden">
                {searchResults.residents.length === 0 && searchResults.leads.length === 0 ? (
                  <p className="text-xs text-muted-foreground px-3 py-3">No matches.</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {searchResults.residents.map(r => (
                      <li key={`r-${r.id}`}>
                        <button
                          type="button"
                          onClick={() => pick(r, null)}
                          className="w-full min-h-[44px] px-3 py-2 text-left flex items-center gap-2 hover:bg-accent/50"
                        >
                          <User className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                          <span className="flex-1 text-sm truncate">
                            {r.full_name || `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed"}
                          </span>
                          <span className="text-[10px] uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 rounded px-1.5 py-0.5">
                            Resident
                          </span>
                        </button>
                      </li>
                    ))}
                    {searchResults.leads.map(l => (
                      <li key={`l-${l.id}`}>
                        <button
                          type="button"
                          onClick={() => pick(null, l)}
                          className="w-full min-h-[44px] px-3 py-2 text-left flex items-center gap-2 hover:bg-accent/50"
                        >
                          <User className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                          <span className="flex-1 text-sm truncate">
                            {l.full_name || `${l.first_name || ""} ${l.last_name || ""}`.trim() || "Unnamed lead"}
                          </span>
                          <span className="text-[10px] uppercase tracking-wider bg-amber-50 text-amber-700 border border-amber-200 rounded px-1.5 py-0.5">
                            Lead
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
            {selectedLead ? (
              <p className="mt-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 leading-relaxed">
                Lead-only reservations need to be converted to a resident first.
                Convert the lead from the desktop pipeline, then reserve.
              </p>
            ) : null}
          </div>

          {/* Move-in date */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
              Expected move-in
            </p>
            <input
              type="date"
              value={moveInDate}
              onChange={e => setMoveInDate(e.target.value)}
              className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          {/* Payer hint */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
              Payer (optional)
            </p>
            <input
              value={payerHint}
              onChange={e => setPayerHint(e.target.value)}
              placeholder="e.g. Private Pay, MasterCare Recoup"
              className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              The Assignment entity doesn't carry a payer field; this value is
              stored in notes and used by accounting to set up the BillingProfile.
            </p>
          </div>

          {/* Notes */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
              Notes (optional)
            </p>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Any context for accounting / placement"
              className="w-full min-h-[80px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-y focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
      </div>
    </MobileBottomSheet>

    <DoNotReadmitGuardDialog
      open={dnrGuardOpen}
      onOpenChange={setDnrGuardOpen}
      resident={selectedResident}
      proceeding={reserve.isPending}
      actionLabel="Reserve anyway"
      onCancel={() => setDnrGuardOpen(false)}
      onProceed={() => { setDnrGuardOpen(false); reserve.mutate(); }}
    />
    </>
  );
}

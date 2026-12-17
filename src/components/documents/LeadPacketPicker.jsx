// Document Generators > Admission Packet > "For a lead" (owner, 2026-12-15).
//
// Lets the seats that reach Document Generators find an OPEN lead (not placed, not closed, not converted) by name and
// generate its admission packet with the same card the lead page uses (LeadAdmissionPacketCard), so the rules, the
// preview blocker (the home is required; the move-in date is optional) and where the files are saved are identical. Who may
// generate is decided by the edge function (public.can_generate_lead_packet()), not here.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, Search, X } from "lucide-react";
import LeadAdmissionPacketCard from "@/components/leads/LeadAdmissionPacketCard";
import { filterOpenLeads, leadDisplayName } from "@/lib/leadPacketPicker";

export default function LeadPacketPicker() {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(null);

  const leadsQ = useQuery({
    queryKey: ["docgen-open-leads"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("lead")
        .select("*")
        .is("converted_resident_id", null)
        .order("last_name", { ascending: true })
        .limit(500);
      if (error) throw error;
      return data || [];
    },
  });

  const leads = useMemo(() => filterOpenLeads(leadsQ.data, query), [leadsQ.data, query]);
  const selected = (leadsQ.data || []).find((l) => l.id === selectedId) || null;

  if (selected) {
    return (
      <div className="space-y-3">
        <Card>
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs text-gray-600">Lead</p>
              <p className="font-medium">{leadDisplayName(selected)}</p>
            </div>
            <div className="flex items-center gap-2">
              <a href={`/leads/${selected.id}`} target="_blank" rel="noreferrer" className="text-xs text-primary underline">
                Open lead card
              </a>
              <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)} aria-label="Pick another lead">
                <X className="w-4 h-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
        <LeadAdmissionPacketCard leadId={selected.id} lead={selected} />
      </div>
    );
  }

  return (
    <Card>
      <CardContent className="p-4">
        <Label className="text-xs text-gray-600">Select Lead</Label>
        <div className="relative mt-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <Input
            placeholder="Search open leads by name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-10"
          />
        </div>
        <div className="mt-2 max-h-64 overflow-auto border rounded-lg divide-y">
          {leadsQ.isLoading ? (
            <div className="p-3 text-sm text-gray-500 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading leads…
            </div>
          ) : leadsQ.isError ? (
            <div className="p-3 text-sm text-red-600">Could not load leads: {leadsQ.error?.message}</div>
          ) : leads.length === 0 ? (
            <div className="p-3 text-sm text-gray-500">No open leads match.</div>
          ) : (
            leads.map((l) => (
              <button
                key={l.id}
                type="button"
                className="w-full text-left p-3 hover:bg-gray-50 text-sm flex justify-between gap-2"
                onClick={() => setSelectedId(l.id)}
              >
                <span className="font-medium">{leadDisplayName(l)}</span>
                <span className="text-xs text-gray-500">
                  {l.expected_move_in_date ? `Move-in ${l.expected_move_in_date}` : "No move-in date yet"}
                </span>
              </button>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

import React, { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { useToast } from "@/components/ui/use-toast";
import { Cake, Copy, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/lib/AuthContext";
import { canViewBirthdayReport } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";
import {
  nextWeekMonday, mondayOf, isMonday, addDays, weekRangeLabel,
  groupByLlc, llcHeading, birthdayLine, llcBlockText, NO_BIRTHDAYS_TEXT,
} from "@/lib/weeklyBirthdays";

// ── Weekly Birthday Report (/reports/birthdays) ──────────────────────────────
// READ-ONLY. One block per LLC (only LLCs with an active regular home: has a
// home number, not bed lease, not room and board),
// homes by number, each line "Home #12 - Name - October 26th - turning 87".
// No room number, no birth year, nothing else.
//
// Who is listed is decided in the database by public.get_weekly_birthdays():
// active, not soft-deleted, resident not bed lease, placed via Assignment → Bed →
// Room → Facility in a regular numbered home (residents on hold stay under their
// home). Feb 29 shows on Feb 28 in
// non-leap years; a week crossing Dec 31 uses each day's own year.
//
// Default week = the Monday–Sunday AFTER today (Pacific, todayLA()): the list is
// sent on Friday for the following week. ?week=YYYY-MM-DD picks another week
// (snapped to its Monday). The Monday "Send weekly birthday list" task links here.
//
// ACCESS: canViewBirthdayReport (primary functional role). Layout shows Access
// Denied before this mounts; the page re-checks and the RPC refuses (42501) too.

export default function WeeklyBirthdayReport() {
  const { functionalRole } = useAuth();
  const allowed = canViewBirthdayReport(functionalRole);
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const defaultMonday = useMemo(() => nextWeekMonday(todayLA()), []);
  const requested = searchParams.get("week");
  const week = (requested && mondayOf(requested)) || defaultMonday;

  const setWeek = (iso) => {
    const m = mondayOf(iso);
    if (!m) return;
    const next = new URLSearchParams(searchParams);
    if (m === defaultMonday) next.delete("week");
    else next.set("week", m);
    setSearchParams(next, { replace: true });
  };

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["weekly-birthdays", week],
    enabled: allowed && isMonday(week),
    queryFn: async () => {
      const { data, error: rpcError } = await supabase.rpc("get_weekly_birthdays", { p_week_start: week });
      if (rpcError) throw rpcError;
      return Array.isArray(data) ? data : [];
    },
  });

  const blocks = useMemo(() => groupByLlc(rows), [rows]);
  const total = blocks.reduce((n, b) => n + b.rows.length, 0);

  const copyBlock = async (block) => {
    try {
      await navigator.clipboard.writeText(llcBlockText(block, week));
      toast({ title: "Copied", description: `${block.llc_name} birthday list copied.` });
    } catch {
      toast({ title: "Copy failed", description: "Your browser blocked the clipboard. Select the text and copy it instead.", variant: "destructive" });
    }
  };

  if (!allowed) {
    return <p className="text-sm text-muted-foreground">You do not have access to this report.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Weekly Birthday Report"
        description="Active residents of our numbered care homes with a birthday in the week, by LLC and home. Bed lease and room-and-board residents are not included."
      />

      <Card>
        <CardContent className="p-4 flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="bday-week">Week starting (Monday)</Label>
            <Input
              id="bday-week"
              type="date"
              value={week}
              onChange={(e) => setWeek(e.target.value)}
              className="w-44"
            />
          </div>
          <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}>
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <Button variant="outline" size="icon" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}>
            <ChevronRight className="w-4 h-4" />
          </Button>
          {week !== defaultMonday && (
            <Button variant="ghost" onClick={() => setWeek(defaultMonday)}>Back to next week</Button>
          )}
          <p className="text-sm text-muted-foreground sm:ml-auto">
            {weekRangeLabel(week)} · {total} {total === 1 ? "birthday" : "birthdays"}
          </p>
        </CardContent>
      </Card>

      {isLoading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading…
        </div>
      )}
      {error && (
        <p className="text-sm text-destructive">Report failed to load: {error.message}</p>
      )}

      {!isLoading && !error && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {blocks.map((block) => (
            <Card key={block.llc_id} data-testid="birthday-llc-block">
              <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-2">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Cake className="w-4 h-4 text-pink-500 shrink-0" /> {llcHeading(block)}
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-1">Birthdays {weekRangeLabel(week)}</p>
                </div>
                <Button variant="outline" size="sm" className="gap-1 shrink-0" onClick={() => copyBlock(block)}>
                  <Copy className="w-3.5 h-3.5" /> Copy
                </Button>
              </CardHeader>
              <CardContent>
                {block.rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{NO_BIRTHDAYS_TEXT}</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {block.rows.map((r) => (
                      <li key={`${r.home_number}-${r.resident_name}-${r.birthday}`}>{birthdayLine(r)}</li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

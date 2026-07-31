import React, { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, Inbox, AlertTriangle, RefreshCw } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { StatusBadge, PriorityBadge } from "./TicketBadges";
import { categoryLabel, statusLabelForViewer } from "./supportConstants";
import { formatTimestamp } from "@/lib/dates";
import { fetchMyTickets } from "./supportApi";
import { useSupportAdmin } from "./supportAdmin";

export default function MyTicketsList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useSupportAdmin();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchMyTickets(user.id);
      setTickets(rows);
    } catch (err) {
      setError(err?.message || "Failed to load your tickets.");
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    load();
  }, [load]);

  // Archived tickets are hidden from the reporter's list by default (an admin
  // archives resolved/closed tickets to tuck them away).
  const visibleTickets = tickets.filter((t) => !t.archived_at);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="w-5 h-5 mr-2 animate-spin" />
        Loading your tickets…
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-12 text-center">
          <AlertTriangle className="w-8 h-8 text-destructive mb-3" />
          <p className="text-sm text-foreground font-medium mb-1">Couldn't load your tickets</p>
          <p className="text-sm text-muted-foreground mb-4">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>
            <RefreshCw className="w-4 h-4 mr-2" /> Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (visibleTickets.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-14 text-center">
          <Inbox className="w-10 h-10 text-muted-foreground/60 mb-3" />
          <p className="text-sm text-foreground font-medium mb-1">No tickets yet</p>
          <p className="text-sm text-muted-foreground">
            When you open a support ticket, it'll show up here so you can track its progress.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ticket</TableHead>
                <TableHead>Subject</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleTickets.map((t) => (
                <TableRow
                  key={t.id}
                  className="cursor-pointer"
                  onClick={() => navigate(`/support/${t.id}`)}
                >
                  <TableCell className="font-medium whitespace-nowrap">
                    {t.ticket_number || "—"}
                  </TableCell>
                  <TableCell className="max-w-xs truncate">{t.subject}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {categoryLabel(t.category)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      status={t.status}
                      label={statusLabelForViewer(t.status, { isAdmin, isReporter: user?.id === t.reporter_id })}
                    />
                  </TableCell>
                  <TableCell><PriorityBadge priority={t.priority} /></TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatTimestamp(t.updated_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { AlertCircle, Plug, X, RefreshCw, Loader2, CheckCircle2, Building2 } from "lucide-react";
import { format } from "date-fns";

export default function BankConnections() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLlcId, setSelectedLlcId] = useState("");
  const [syncing, setSyncing] = useState(null);
  const [plaidOpen, setPlaidOpen] = useState(false);
  const [linkToken, setLinkToken] = useState(null);
  const [connectingAccountId, setConnectingAccountId] = useState(null);

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list("name"),
  });

  // Resolve the LLC entity id corresponding to the (now canonical) selectedLlcId so
  // we can defensively query legacy records that still store the entity id while
  // the wipe+reimport completes. Mirrors the pattern from PR #37 (reconciliation
  // page) and PR #40 (validateAndCodeTransaction).
  const selectedLlcEntityId = useMemo(
    () => llcs.find(l => (l.llc_id || l.id) === selectedLlcId)?.id || null,
    [llcs, selectedLlcId]
  );

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", selectedLlcId],
    queryFn: async () => {
      if (!selectedLlcId) return [];
      // Try the canonical custom code first. Fall back to entity id for legacy records.
      const byCode = await base44.entities.BankAccount.filter({ llc_id: selectedLlcId });
      if (byCode.length > 0 || !selectedLlcEntityId || selectedLlcEntityId === selectedLlcId) return byCode;
      return await base44.entities.BankAccount.filter({ llc_id: selectedLlcEntityId });
    },
    enabled: !!selectedLlcId,
  });

  const { data: connections = [], refetch: refetchConnections } = useQuery({
    queryKey: ["plaid-connections", selectedLlcId],
    queryFn: async () => {
      if (!selectedLlcId) return [];
      const byCode = await base44.entities.PlaidConnection.filter({ llc_id: selectedLlcId, active: true });
      if (byCode.length > 0 || !selectedLlcEntityId || selectedLlcEntityId === selectedLlcId) return byCode;
      return await base44.entities.PlaidConnection.filter({ llc_id: selectedLlcEntityId, active: true });
    },
    enabled: !!selectedLlcId,
  });

  // Load Plaid Link script
  useEffect(() => {
    const script = document.createElement("script");
    script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
    script.async = true;
    document.head.appendChild(script);
    return () => document.head.removeChild(script);
  }, []);

  const getLinkTokenMutation = useMutation({
    mutationFn: async (bankAccountId) => {
      setConnectingAccountId(bankAccountId);
      const res = await base44.functions.invoke("getPlaidLinkToken", { llc_id: selectedLlcId });
      return res.data.link_token;
    },
    onSuccess: (token) => {
      setLinkToken(token);
      openPlaidLink(token, connectingAccountId);
    },
    onError: (err) => {
      setConnectingAccountId(null);
      toast({ title: "Error getting link token", description: err.message, variant: "destructive" });
    },
  });

  const exchangeMutation = useMutation({
    mutationFn: ({ publicToken, bankAccountId }) =>
      base44.functions.invoke("exchangePlaidToken", {
        public_token: publicToken,
        bank_account_id: bankAccountId,
        llc_id: selectedLlcId,
      }),
    onSuccess: () => {
      refetchConnections();
      qc.invalidateQueries({ queryKey: ["plaid-connections", selectedLlcId] });
      toast({ title: "Bank connected successfully!" });
      setConnectingAccountId(null);
    },
    onError: (err) => {
      toast({ title: "Connection failed", description: err.message, variant: "destructive" });
      setConnectingAccountId(null);
    },
  });

  const openPlaidLink = useCallback((token, bankAccountId) => {
    if (!window.Plaid) {
      toast({ title: "Plaid not loaded", description: "Please refresh and try again.", variant: "destructive" });
      return;
    }
    const handler = window.Plaid.create({
      token,
      onSuccess: (publicToken) => {
        exchangeMutation.mutate({ publicToken, bankAccountId });
        handler.destroy();
      },
      onExit: (err) => {
        if (err) toast({ title: "Plaid exited with error", description: err.display_message || err.error_message, variant: "destructive" });
        setConnectingAccountId(null);
        handler.destroy();
      },
    });
    handler.open();
  }, [exchangeMutation, toast]);

  const syncMutation = useMutation({
    mutationFn: (bankAccountId) => base44.functions.invoke("syncPlaidTransactions", { bank_account_id: bankAccountId }),
    onSuccess: (res, bankAccountId) => {
      setSyncing(null);
      refetchConnections();
      const { imported = 0, skipped = 0 } = res.data || {};
      toast({ title: "Sync complete", description: `${imported} new transactions imported, ${skipped} skipped.` });
    },
    onError: (err) => {
      setSyncing(null);
      toast({ title: "Sync failed", description: err.message, variant: "destructive" });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: (connectionId) =>
      base44.entities.PlaidConnection.update(connectionId, { active: false, sync_status: "disconnected" }),
    onSuccess: () => {
      refetchConnections();
      toast({ title: "Disconnected" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const getConnectionForAccount = (accountId) =>
    connections.find(c => c.bank_account_id === accountId);

  const getStatusBadge = (conn) => {
    if (!conn) return <Badge variant="outline" className="text-xs bg-gray-100 text-gray-600">Not Connected</Badge>;
    if (conn.sync_status === "active") return <Badge className="text-xs bg-emerald-100 text-emerald-800 border-0"><CheckCircle2 className="w-3 h-3 mr-1" />Connected</Badge>;
    if (conn.sync_status === "error") return <Badge className="text-xs bg-red-100 text-red-800 border-0">Sync Error</Badge>;
    return <Badge variant="outline" className="text-xs">Disconnected</Badge>;
  };

  const selectedLlc = llcs.find(l => l.id === selectedLlcId);

  return (
    <div>
      <PageHeader
        title="Bank Connections"
        description="Connect bank accounts via Plaid to auto-import transactions"
      />

      {/* LLC Selector */}
      <Card className="mb-6">
        <CardContent className="pt-5 pb-4">
          <label className="text-sm font-medium mb-2 block">Select LLC</label>
          <Select value={selectedLlcId} onValueChange={setSelectedLlcId}>
            <SelectTrigger className="max-w-xs">
              <SelectValue placeholder="Choose an LLC..." />
            </SelectTrigger>
            <SelectContent>
              {/* Value = canonical custom llc_id (CLAUDE.md §3 rule 3); fallback to entity id only when no canonical exists. */}
              {sortLlcsByLabel(llcs).map(llc => (
                <SelectItem key={llc.id} value={llc.llc_id || llc.id}>{llcShortName(llc)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {selectedLlcId && (
        <>
          {bankAccounts.length === 0 ? (
            <div className="text-center py-12 bg-muted/20 border rounded-lg">
              <Building2 className="w-8 h-8 text-muted-foreground mx-auto mb-2 opacity-40" />
              <p className="text-sm font-medium text-muted-foreground">No bank accounts for this LLC</p>
              <p className="text-xs text-muted-foreground mt-1">Add accounts in <strong>Finance → Bank Accounts</strong> first, then connect them here.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {bankAccounts.map(account => {
                const conn = getConnectionForAccount(account.id);
                const isConnecting = connectingAccountId === account.id && (getLinkTokenMutation.isPending || exchangeMutation.isPending);
                const isSyncing = syncing === account.id;

                return (
                  <Card key={account.id}>
                    <CardHeader className="pb-3 flex flex-row items-start justify-between">
                      <div>
                        <CardTitle className="text-base">{account.account_name}</CardTitle>
                        <p className="text-sm text-muted-foreground mt-0.5">
                          {account.bank_name}{account.account_last4 ? ` ···${account.account_last4}` : ""} · {account.account_type}
                        </p>
                      </div>
                      {getStatusBadge(conn)}
                    </CardHeader>
                    <CardContent className="pt-0">
                      {conn?.last_sync_at && (
                        <p className="text-xs text-muted-foreground mb-3">
                          Last synced: {format(new Date(conn.last_sync_at), "MMM d, yyyy h:mm a")}
                        </p>
                      )}
                      {conn?.sync_status === "error" && (
                        <div className="flex items-center gap-2 p-2 bg-red-50 rounded-md mb-3 text-sm text-red-700">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          Sync error — try reconnecting this account.
                        </div>
                      )}

                      <div className="flex gap-2">
                        {conn ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => { setSyncing(account.id); syncMutation.mutate(account.id); }}
                              disabled={isSyncing || syncMutation.isPending}
                            >
                              {isSyncing ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Syncing...</> : <><RefreshCw className="w-3.5 h-3.5 mr-1.5" />Sync Now</>}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-red-600 hover:text-red-700 hover:border-red-300"
                              onClick={() => disconnectMutation.mutate(conn.id)}
                              disabled={disconnectMutation.isPending}
                            >
                              <X className="w-3.5 h-3.5 mr-1.5" />Disconnect
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => getLinkTokenMutation.mutate(account.id)}
                            disabled={isConnecting}
                          >
                            {isConnecting
                              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Connecting...</>
                              : <><Plug className="w-3.5 h-3.5 mr-1.5" />Connect to Bank</>}
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {!selectedLlcId && (
        <div className="text-center py-16 text-muted-foreground text-sm">
          Select an LLC above to manage its bank connections.
        </div>
      )}
    </div>
  );
}
import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { Users, AlertTriangle, TrendingUp, Clock, Download, Search } from "lucide-react";
import { format, parseISO } from "date-fns";

export default function PTOBalances() {
  const [contractors, setContractors] = useState([]);
  const [balances, setBalances] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedLLC, setSelectedLLC] = useState("all");
  const [llcs, setLLCs] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [contractorData, balanceData, policyData, llcData] = await Promise.all([
          base44.entities.Contractor.filter({ status: "active", pto_eligible: true }),
          base44.entities.ContractorPTOBalance.list(),
          base44.entities.PTOPolicy.filter({ active: true }),
          base44.entities.LLC.filter({ status: "active" })
        ]);
        setContractors(contractorData || []);
        setBalances(balanceData || []);
        setPolicies(policyData || []);
        setLLCs(llcData || []);
      } catch (error) {
        console.error("Error loading PTO data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const lowBalanceCount = balances.filter(b => b.pto_hours_balance <= 8).length;
  const atCapCount = balances.filter(b => b.pto_cap_reached).length;
  const avgBalance = balances.length > 0
    ? (balances.reduce((sum, b) => sum + (b.pto_hours_balance || 0), 0) / balances.length).toFixed(1)
    : 0;

  const filteredBalances = balances
    .map(balance => {
      const contractor = contractors.find(c => c.id === balance.contractor_id);
      const policy = policies.find(p => p.id === balance.policy_id);
      return { ...balance, contractor, policy };
    })
    .filter(item => {
      const contractor = item.contractor;
      if (!contractor) return false;
      if (selectedLLC !== "all" && contractor.llc_id !== selectedLLC) return false;
      if (searchQuery && !`${contractor.name} ${contractor.email}`.toLowerCase().includes(searchQuery.toLowerCase())) return false;
      return true;
    });

  const getStatusBadge = (balance) => {
    if (balance.pto_cap_reached) return { text: "At Cap", color: "bg-green-100 text-green-800" };
    if (balance.pto_hours_balance <= 8) return { text: "Low Balance", color: "bg-amber-100 text-amber-800" };
    return { text: "Active", color: "bg-blue-100 text-blue-800" };
  };

  return (
    <PayrollAccessGuard requireAction="read">
      <PageHeader
        title="PTO Balances"
        description="Track contractor PTO accruals and usage"
      >
        <Button variant="outline" className="gap-2">
          <Download className="w-4 h-4" />
          Export Report
        </Button>
      </PageHeader>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Users className="w-4 h-4" />
              PTO Eligible
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{contractors.length}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-amber-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              Low Balance
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-700">{lowBalanceCount}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-green-700 flex items-center gap-2">
              <TrendingUp className="w-4 h-4" />
              At Cap
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-green-700">{atCapCount}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Avg Balance
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{avgBalance} hrs</p>
          </CardContent>
        </Card>
      </div>

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex gap-4">
            <div className="flex-1 relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search by name or email..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <Select value={selectedLLC} onValueChange={setSelectedLLC}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {llcs.map(llc => (
                  <SelectItem key={llc.id} value={llc.id}>{llc.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Contractor</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Policy</TableHead>
                <TableHead>Balance</TableHead>
                <TableHead>Tenure</TableHead>
                <TableHead>Last Accrual</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredBalances.length === 0 ? (
                <TableRow>
                  <TableCell colSpan="7" className="text-center py-8 text-muted-foreground">
                    No PTO balances found
                  </TableCell>
                </TableRow>
              ) : (
                filteredBalances.map(balance => {
                  const status = getStatusBadge(balance);
                  return (
                    <TableRow key={balance.id}>
                      <TableCell>
                        <div>
                          <p className="font-medium">{balance.contractor?.name}</p>
                          <p className="text-xs text-muted-foreground">{balance.contractor?.email}</p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">
                          {balance.contractor?.department?.replace(/_/g, ' ') || "Unknown"}
                        </Badge>
                      </TableCell>
                      <TableCell>{balance.policy?.name || "No policy"}</TableCell>
                      <TableCell>
                        {balance.pto_hours_balance !== undefined ? (
                          <span className="font-semibold">{balance.pto_hours_balance.toFixed(1)} hrs</span>
                        ) : (
                          <span className="text-muted-foreground text-sm">Not initialized</span>
                        )}
                      </TableCell>
                      <TableCell>{balance.current_tenure_months || 0} months</TableCell>
                      <TableCell>
                        {balance.last_accrual_run_at ? format(parseISO(balance.last_accrual_run_at), 'MMM d, yyyy') : "Never"}
                      </TableCell>
                      <TableCell>
                        <Badge className={status.color + " text-xs"}>{status.text}</Badge>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </Card>
      )}
    </PayrollAccessGuard>
  );
}
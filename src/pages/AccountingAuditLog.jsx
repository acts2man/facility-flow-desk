import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { Eye } from "lucide-react";
import { format, parseISO } from "date-fns";

export default function AccountingAuditLog() {
  const [logs, setLogs] = useState([]);
  const [actionFilter, setActionFilter] = useState("all");
  const [recordTypeFilter, setRecordTypeFilter] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadLogs = async () => {
      try {
        const query = {};
        if (actionFilter !== "all") query.action = actionFilter;
        if (recordTypeFilter !== "all") query.record_type = recordTypeFilter;
        const data = await base44.entities.AccountingAuditLog?.filter(query, "-created_date", 50) || [];
        setLogs(data);
      } catch (error) {
        console.error("Error loading audit logs:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadLogs();
  }, [actionFilter, recordTypeFilter]);

  const filteredLogs = logs.filter(log =>
    !searchTerm || log.user_id?.includes(searchTerm)
  );

  const getActionColor = (action) => {
    if (action === "create") return "bg-green-100 text-green-800";
    if (action === "update") return "bg-blue-100 text-blue-800";
    if (action === "delete") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Audit Log"
        description="Complete audit trail of all accounting operations"
      />

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="text-sm font-medium">Search User</label>
              <Input
                placeholder="User ID..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
            </div>
            <div>
              <label className="text-sm font-medium">Record Type</label>
              <Select value={recordTypeFilter} onValueChange={setRecordTypeFilter}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="invoices">Invoices</SelectItem>
                  <SelectItem value="payments">Payments</SelectItem>
                  <SelectItem value="bills">Bills</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm font-medium">Action</label>
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="create">Create</SelectItem>
                  <SelectItem value="update">Update</SelectItem>
                  <SelectItem value="delete">Delete</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Timestamp</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Record Type</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Record ID</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredLogs.length === 0 ? (
              <TableRow>
                <TableCell colSpan="6" className="text-center py-8 text-muted-foreground">
                  No audit logs found
                </TableCell>
              </TableRow>
            ) : (
              filteredLogs.map((log, idx) => (
                <TableRow key={idx}>
                  <TableCell className="font-mono text-sm">{format(parseISO(log.created_date), "MMM d, yyyy HH:mm:ss")}</TableCell>
                  <TableCell className="text-sm">{log.user_id}</TableCell>
                  <TableCell className="text-sm">{log.record_type}</TableCell>
                  <TableCell>
                    <Badge className={getActionColor(log.action)}>
                      {log.action?.toUpperCase()}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm font-mono">{log.record_id?.substring(0, 8)}...</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon">
                      <Eye className="w-4 h-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
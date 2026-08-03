import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { AlertTriangle, Download, Loader2 } from "lucide-react";
import { format, parseISO } from "date-fns";

export default function ContractorDisbursementExport() {
  const [batches, setBatches] = useState([]);
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [excludeUnpaid, setExcludeUnpaid] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadBatches = async () => {
      try {
        const data = await base44.entities.PayrollBatch?.filter(
          { status: { $in: ['approved', 'exported'] } },
          '-period_start',
          20
        ) || [];
        setBatches(data);
      } catch (error) {
        console.error("Error loading batches:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadBatches();
  }, []);

  const handleExport = async () => {
    if (!selectedBatch) return;
    setIsExporting(true);
    setExportStatus("Generating CSV...");

    try {
      const batch = batches.find(b => b.id === selectedBatch);
      const entries = await base44.entities.PayrollEntry?.filter({ batch_id: selectedBatch }) || [];

      // Build CSV
      const rows = [];
      rows.push(['Contractor Disbursement Export']);
      rows.push([`Exported on ${format(new Date(), 'yyyy-MM-dd HH:mm:ss')}`]);
      rows.push(['']);
      rows.push([
        'Contractor ID', 'Contractor Name', 'Facility', 'LLC ID',
        'Period Start', 'Period End', 'Regular Hours', 'Overage Hours',
        'Pay Basis', 'Base Rate', 'Overage Rate', 'Gross Disbursement',
        'Approval Status', 'Approval Date'
      ]);

      for (const entry of entries) {
        const contractor = await base44.entities.Contractor.get(entry.contractor_id);
        rows.push([
          contractor?.id || '',
          contractor?.name || '',
          entry.facility_id || '',
          batch.llc_id || '',
          format(parseISO(batch.period_start), 'yyyy-MM-dd'),
          format(parseISO(batch.period_end), 'yyyy-MM-dd'),
          entry.regular_hours || 0,
          entry.overtime_hours || 0,
          contractor?.pay_basis || 'hourly',
          entry.base_rate || 0,
          entry.overtime_rate || 0,
          entry.gross_pay || 0,
          batch.status,
          batch.approved_at ? format(parseISO(batch.approved_at), 'yyyy-MM-dd HH:mm:ss') : ''
        ]);
      }

      // Convert to CSV
      const csv = rows.map(row =>
        row.map(cell => {
          const str = String(cell);
          if (str.includes(',') || str.includes('"') || str.includes('\n')) {
            return `"${str.replace(/"/g, '""')}"`;
          }
          return str;
        }).join(',')
      ).join('\n');

      // Download
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `contractor_disbursements_${batch.llc_id}_${format(parseISO(batch.period_start), 'yyyyMMdd')}_${format(parseISO(batch.period_end), 'yyyyMMdd')}.csv`;
      link.click();
      URL.revokeObjectURL(url);

      // Update batch
      await base44.entities.PayrollBatch.update(selectedBatch, {
        exported_to_accounting: true,
        exported_at: new Date().toISOString()
      });

      setExportStatus("");
      setIsExporting(false);
      const updated = await base44.entities.PayrollBatch?.filter(
        { status: { $in: ['approved', 'exported'] } },
        '-period_start',
        20
      ) || [];
      setBatches(updated);
    } catch (error) {
      console.error("Error exporting:", error);
      setExportStatus("Export failed");
      setIsExporting(false);
    }
  };

  const selectedBatchData = batches.find(b => b.id === selectedBatch);

  return (
    <PayrollAccessGuard requireAction="export">
      <PageHeader
        title="Contractor Disbursement Export"
        description="Export contractor payment data for 1099 reporting and accounting"
      />

      <Alert className="mb-6 border-amber-200 bg-amber-50">
        <AlertTriangle className="w-4 h-4 text-amber-600" />
        <AlertDescription className="text-amber-800">
          1099 Export: This export contains gross disbursements only (no tax withholding). Data is formatted for independent contractor (1099) payments.
        </AlertDescription>
      </Alert>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : (
        <>
          <Card className="mb-6">
            <CardHeader>
              <CardTitle>Export Configuration</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label className="text-sm font-medium">Select Batch</label>
                <Select value={selectedBatch || ""} onValueChange={setSelectedBatch}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a payroll batch..." />
                  </SelectTrigger>
                  <SelectContent>
                    {batches.map(batch => (
                      <SelectItem key={batch.id} value={batch.id}>
                        {format(parseISO(batch.period_start), 'MMM d')} - {format(parseISO(batch.period_end), 'MMM d, yyyy')} ({batch.contractor_count} contractors, ${batch.total_gross_pay?.toFixed(0) || 0})
                        {batch.exported_to_accounting && " ✓ Exported"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  checked={excludeUnpaid}
                  onCheckedChange={setExcludeUnpaid}
                  id="exclude-unpaid"
                />
                {/* Relabelled only — "unpaid time off" is leave vocabulary in a
                    1099 disbursement screen, and implies paid days exist. The
                    disbursement calculation is deliberately UNTOUCHED.
                    NOTE: this checkbox is inert — `excludeUnpaid` is read
                    nowhere but here, so it has never affected an export. Worth
                    removing outright once that's confirmed. */}
                <label htmlFor="exclude-unpaid" className="text-sm cursor-pointer">
                  Exclude days not worked
                </label>
              </div>

              <Button
                onClick={handleExport}
                disabled={!selectedBatch || isExporting}
                className="w-full"
                size="lg"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    {exportStatus}
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4 mr-2" />
                    Export Contractor Disbursements
                  </>
                )}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Export Fields Reference</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Field</TableHead>
                    <TableHead>Description</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[
                    { field: 'contractor_id', desc: 'Contractor ID' },
                    { field: 'contractor_name', desc: 'Contractor Name' },
                    { field: 'facility', desc: 'Facility ID' },
                    { field: 'llc_id', desc: 'LLC ID' },
                    { field: 'period_start', desc: 'Period Start (yyyy-MM-dd)' },
                    { field: 'period_end', desc: 'Period End (yyyy-MM-dd)' },
                    { field: 'regular_hours', desc: 'Regular Hours' },
                    { field: 'overage_hours', desc: 'Overtime Hours' },
                    { field: 'pay_basis', desc: 'Pay Basis (hourly, fixed_per_shift, fixed_per_period)' },
                    { field: 'base_rate', desc: 'Base Rate' },
                    { field: 'overage_rate', desc: 'Overtime Rate' },
                    { field: 'gross_disbursement', desc: 'Gross Pay' },
                    { field: 'approval_status', desc: 'Batch Status' },
                    { field: 'approval_date', desc: 'Approval Date' }
                  ].map(row => (
                    <TableRow key={row.field}>
                      <TableCell className="font-medium">{row.field}</TableCell>
                      <TableCell>{row.desc}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </PayrollAccessGuard>
  );
}
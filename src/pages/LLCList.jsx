import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { nextLlcCode } from "@/lib/llcIdGenerator";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { Building2, Search, Plus, Pencil, Trash2, ArchiveRestore, Copy, Upload } from "lucide-react";
import LLCEditDialog from "@/components/llc/LLCEditDialog";
import { llcShortName, llcSearchText } from "@/lib/llcLabel";

export default function LLCList() {
  const { toast } = useToast();
  const fileRef = useRef(null);
  const [llcs, setLlcs] = useState([]);
  const [filteredLlcs, setFilteredLlcs] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [showFormModal, setShowFormModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [editingLlc, setEditingLlc] = useState(null);
  const [formData, setFormData] = useState({ name: "", dba_name: "", ein: "", principal_address: "", remit_to_name: "", remit_to_address: "", remit_instructions: "", licensee: "", ccld: "", default_collector_email: "", status: "active", notes: "" });
  const [isLoading, setIsLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [selectedLlcForEdit, setSelectedLlcForEdit] = useState(null);

  useEffect(() => {
    const loadLLCs = async () => {
      try {
        const data = await base44.entities.LLC?.list("-created_date") || [];
        setLlcs(data);
      } catch (error) {
        console.error("Error loading LLCs:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadLLCs();
  }, []);

  const handleEditLLCClick = (llc) => {
    setSelectedLlcForEdit(llc);
    setShowEditDialog(true);
  };

  const handleEditSuccess = async () => {
    const updated = await base44.entities.LLC?.list("-created_date") || [];
    setLlcs(updated);
  };

  useEffect(() => {
    let filtered = [...llcs];
    if (!showInactive) filtered = filtered.filter(llc => llc.status !== 'inactive');
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(llc =>
        // Matches on EITHER name: llcSearchText covers dba_name + legal name + code.
        llcSearchText(llc).includes(q) ||
        llc.ein?.toLowerCase().includes(q) ||
        llc.principal_address?.toLowerCase().includes(q)
      );
    }
    // Sort by the displayed name (DBA when present, else legal) so the order
    // matches what staff read — nobody scans this list by legal name.
    filtered.sort((a, b) => llcShortName(a).localeCompare(llcShortName(b)));
    setFilteredLlcs(filtered);
  }, [llcs, searchQuery, showInactive]);

  const handleSave = async () => {
    if (!formData.name) {
      alert("LLC name is required");
      return;
    }
    try {
      // A blank DBA is stored as NULL (not ""), so "no DBA" is one value the
      // display helpers fall back on cleanly.
      const payload = { ...formData, dba_name: formData.dba_name?.trim() || null };
      if (editingLlc) {
        await base44.entities.LLC.update(editingLlc.id, payload);
      } else {
        // Auto-assign the next canonical LLC code so new records aren't born with
        // null llc_id (the FU-18 / FU-19 bug pattern). CLAUDE.md §3 rule 3:
        // LLC.llc_id is the canonical key for all finance. Sequence is computed
        // off the current snapshot; the single-admin write pattern makes
        // races negligible (see FU note in PR description).
        const currentLlcs = await base44.entities.LLC?.list("-created_date") || [];
        const generatedCode = nextLlcCode(currentLlcs);
        await base44.entities.LLC.create({ ...payload, llc_id: generatedCode });
      }
      const updated = await base44.entities.LLC?.list("-created_date") || [];
      setLlcs(updated);
      setShowFormModal(false);
      setEditingLlc(null);
      setFormData({ name: "", dba_name: "", ein: "", principal_address: "", remit_to_name: "", remit_to_address: "", remit_instructions: "", licensee: "", ccld: "", default_collector_email: "", status: "active", notes: "" });
    } catch (error) {
      console.error("Error saving LLC:", error);
      toast({ title: 'Error saving LLC', description: error.message, variant: 'destructive' });
    }
  };

  const handleArchive = async (id, isInactive) => {
    try {
      const newStatus = isInactive ? 'active' : 'inactive';
      await base44.entities.LLC.update(id, { status: newStatus });
      const updated = await base44.entities.LLC?.list("-created_date") || [];
      setLlcs(updated);
    } catch (error) {
      console.error("Error updating LLC:", error);
      toast({ title: 'Error updating LLC', description: error.message, variant: 'destructive' });
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Delete this LLC? This cannot be undone.")) return;
    try {
      await base44.entities.LLC.delete(id);
      const updated = await base44.entities.LLC?.list("-created_date") || [];
      setLlcs(updated);
      toast({ title: 'LLC deleted' });
    } catch (error) {
      console.error("Error deleting LLC:", error);
      toast({ title: 'Error deleting LLC', description: error.message, variant: 'destructive' });
    }
  };

  const handleImportCSV = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImporting(true);
    try {
      const csvText = await file.text();
      const res = await base44.functions.invoke('importLLCDirectory', { csvText });
      
      if (res.data.success) {
        toast({
          title: 'Import successful',
          description: `Created ${res.data.llcsCreated} LLCs and ${res.data.facilitiesCreated} facilities`,
        });
        const updated = await base44.entities.LLC?.list("-created_date") || [];
        setLlcs(updated);
        setShowImportModal(false);
      } else {
        toast({
          title: 'Import failed',
          description: res.data.error,
          variant: 'destructive',
        });
      }
    } catch (err) {
      toast({
        title: 'Import failed',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setImporting(false);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="LLC Directory"
        description="Manage your legal entities and business structures"
      >
        <div className="flex gap-2">
          <Button onClick={() => setShowImportModal(true)} variant="outline" className="gap-2">
            <Upload className="w-4 h-4" />
            Import CSV
          </Button>
          <Button onClick={() => { setEditingLlc(null); setFormData({ name: "", dba_name: "", ein: "", principal_address: "", remit_to_name: "", remit_to_address: "", remit_instructions: "", licensee: "", ccld: "", default_collector_email: "", status: "active", notes: "" }); setShowFormModal(true); }} className="gap-2">
            <Plus className="w-4 h-4" />
            Add New LLC
          </Button>
        </div>
      </PageHeader>

      <Alert className="mb-6 bg-blue-50 border-blue-200">
        <AlertDescription className="text-blue-800">
          LLCs are the parent companies that own facilities. Each LLC has a legal name, FEIN, and business address.
        </AlertDescription>
      </Alert>

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex gap-4">
            <div className="flex-1 relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search by DBA, legal name, FEIN, or principal address..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <Button variant="outline" onClick={() => setShowInactive(!showInactive)}>
              {showInactive ? "Showing All" : "Show Active Only"}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filteredLlcs.length} of {llcs.length} LLC(s)
          </p>
        </CardContent>
      </Card>

      {filteredLlcs.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <Building2 className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">No LLCs Yet</p>
          <Button onClick={() => setShowFormModal(true)}>Add Your First LLC</Button>
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>DBA Name</TableHead>
                <TableHead>Legal Name</TableHead>
                <TableHead>LLC ID</TableHead>
                <TableHead>FEIN</TableHead>
                <TableHead>Licensee</TableHead>
                <TableHead>Principal Address</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredLlcs.map(llc => (
                <TableRow key={llc.id}>
                  <TableCell className="font-medium">{llc.dba_name?.trim() || <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="text-sm">{llc.name}</TableCell>
                  <TableCell className="font-mono text-sm text-muted-foreground">{llc.llc_id || "—"}</TableCell>
                  <TableCell className="font-mono text-sm">{llc.ein || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{llc.licensee || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground max-w-xs truncate">{llc.principal_address || "—"}</TableCell>
                  <TableCell>
                    <Badge className={llc.status === 'active' ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                      {llc.status === 'active' ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell className="space-x-2">
                    <Button variant="ghost" size="icon" onClick={() => handleEditLLCClick(llc)}>
                      <Pencil className="w-4 h-4" />
                    </Button>
                    {llc.status === 'active' ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleDelete(llc.id)}
                      >
                        <Trash2 className="w-4 h-4 text-red-600" />
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleArchive(llc.id, true)}
                      >
                        <ArchiveRestore className="w-4 h-4 text-green-600" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showImportModal} onOpenChange={setShowImportModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import LLCs from CSV</DialogTitle>
            <DialogDescription>Upload a CSV file with LLC and facility data</DialogDescription>
          </DialogHeader>
          <div className="border-2 border-dashed border-border rounded-lg p-8 text-center">
            <input
              ref={fileRef}
              type="file"
              accept=".csv"
              onChange={handleImportCSV}
              disabled={importing}
              className="hidden"
            />
            <Button
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={importing}
              className="gap-2"
            >
              <Upload className="w-4 h-4" />
              {importing ? 'Importing...' : 'Select CSV File'}
            </Button>
            <p className="text-xs text-muted-foreground mt-3">
              Required columns: LLC, DBA/Facility, FEIN, Principal Address, Licensee, CCLD, CAPACITY, Home #, FULL SITE ADDRESS, CARE HOME LICENSE #
            </p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showFormModal} onOpenChange={setShowFormModal}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingLlc ? "Edit LLC" : "Create New LLC"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {!editingLlc && (
              <Alert className="bg-blue-50 border-blue-200">
                <AlertDescription className="text-xs text-blue-900">
                  Will be assigned LLC code: <span className="font-mono font-semibold">{nextLlcCode(llcs)}</span>
                </AlertDescription>
              </Alert>
            )}
            <div>
              <label className="text-sm font-medium">LLC Legal Name *</label>
              <Input
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder="Official, registered legal name"
              />
            </div>
            <div>
              <label className="text-sm font-medium">DBA / Operating Name</label>
              <Input
                value={formData.dba_name}
                onChange={e => setFormData({ ...formData, dba_name: e.target.value })}
                placeholder="The name the business is actually known by (e.g. Abundant Peace)"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Optional. Shown across the app in place of the legal name; the legal name still appears on invoices, statements and exports. Leave blank if there is no DBA.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">FEIN</label>
              <Input
                value={formData.ein}
                onChange={e => setFormData({ ...formData, ein: e.target.value })}
                placeholder="XX-XXXXXXX"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Principal Address</label>
              <textarea
                value={formData.principal_address}
                onChange={e => setFormData({ ...formData, principal_address: e.target.value })}
                placeholder="Principal business address of the LLC entity"
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>
            {/* Remit-to block — printed on invoice PDFs. Deliberately separate
                from Principal Address, which is the licensee/legal address and
                is a private residence for several LLCs. Never used for remit. */}
            <div>
              <label className="text-sm font-medium">Remit-To Name (payee on checks)</label>
              <Input
                value={formData.remit_to_name}
                onChange={e => setFormData({ ...formData, remit_to_name: e.target.value })}
                placeholder="Payee name printed on the invoice"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Remit-To Address (where checks are mailed)</label>
              <textarea
                rows={2}
                value={formData.remit_to_address}
                onChange={e => setFormData({ ...formData, remit_to_address: e.target.value })}
                placeholder="Mailing address for check payments"
                className="w-full border rounded-md p-2 text-sm"
              />
              <p className="text-xs text-muted-foreground mt-1">
                This is where payers mail checks. It is separate from the principal/licensee address.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">Payment Instructions (optional)</label>
              <Input
                value={formData.remit_instructions}
                onChange={e => setFormData({ ...formData, remit_instructions: e.target.value })}
                placeholder="e.g. Include invoice number on the memo line"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Licensee</label>
                <Input
                  value={formData.licensee}
                  onChange={e => setFormData({ ...formData, licensee: e.target.value })}
                  placeholder="Licensee name"
                />
              </div>
              <div>
                <label className="text-sm font-medium">CCLD</label>
                <Input
                  value={formData.ccld}
                  onChange={e => setFormData({ ...formData, ccld: e.target.value })}
                  placeholder="CCLD identifier"
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Default Collector Email</label>
              <Input
                type="email"
                value={formData.default_collector_email}
                onChange={e => setFormData({ ...formData, default_collector_email: e.target.value })}
                placeholder="optional"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Status</label>
                <select
                  value={formData.status || 'active'}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Internal notes"
                className="w-full h-16 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setShowFormModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingLlc ? "Save Changes" : "Create LLC"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <LLCEditDialog
        open={showEditDialog}
        onOpenChange={setShowEditDialog}
        llc={selectedLlcForEdit}
        onSuccess={handleEditSuccess}
      />
    </>
  );
}
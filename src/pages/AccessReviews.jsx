import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { ClipboardList, Plus, Search } from "lucide-react";
import { logSecurityChange } from "@/lib/securityAudit";
import AccessReportCard from "@/components/security/AccessReportCard";

const STATUSES = ["planned", "in_progress", "completed", "overdue"];
const STATUS_FILTERS = ["All", "planned", "in_progress", "completed", "overdue"];
const STATUS_BADGE = {
  planned:     "bg-blue-100 text-blue-800",
  in_progress: "bg-amber-100 text-amber-800",
  completed:   "bg-emerald-100 text-emerald-800",
  overdue:     "bg-red-100 text-red-800",
};

function pretty(s) {
  return (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
function todayISO() {
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return new Date().toISOString().slice(0, 10);
}
function currentQuarter() {
  return Math.floor(new Date().getMonth() / 3) + 1;
}

// Read-time computation: a planned/in_progress review with a past next_review_due
// is displayed as overdue without mutating the stored value.
export function effectiveReviewStatus(review) {
  const stored = review?.status;
  if (stored === "completed" || stored === "overdue") return stored;
  if (!review?.next_review_due) return stored || "planned";
  const due = Date.parse(review.next_review_due);
  if (!Number.isNaN(due) && due < Date.now()) return "overdue";
  return stored || "planned";
}

const EMPTY_FORM = {
  review_quarter: currentQuarter(),
  review_year: new Date().getFullYear(),
  start_date: "",
  completed_date: "",
  reviewer_name: "",
  reviewer_email: "",
  scope: "",
  status: "planned",
  users_reviewed_count: 0,
  accounts_revoked_count: 0,
  accounts_modified_count: 0,
  accounts_extended_count: 0,
  findings: "",
  recommendations: "",
  next_review_due: "",
  attestation_signed: false,
  document_url: "",
  notes: "",
};

export default function AccessReviews() {
  const { toast } = useToast();
  const [reviews, setReviews] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingReview, setEditingReview] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [currentUser, setCurrentUser] = useState(null);

  const refresh = async () => {
    try {
      const data = await base44.entities.AccessReview?.list("-created_date", 200) || [];
      setReviews(data);
    } catch (error) {
      console.error("Error loading access reviews:", error);
      toast({ title: "Couldn't load reviews", description: error.message, variant: "destructive" });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await base44.auth.me();
        if (!cancelled) setCurrentUser(me || null);
      } catch { /* noop */ }
      await refresh();
      if (!cancelled) setIsLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    let list = [...reviews];
    if (statusFilter !== "All") {
      list = list.filter(r => effectiveReviewStatus(r) === statusFilter);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      list = list.filter(r =>
        r.reviewer_name?.toLowerCase().includes(q) ||
        r.reviewer_email?.toLowerCase().includes(q) ||
        r.scope?.toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      const yearDiff = (b.review_year || 0) - (a.review_year || 0);
      if (yearDiff !== 0) return yearDiff;
      return (b.review_quarter || 0) - (a.review_quarter || 0);
    });
    return list;
  }, [reviews, statusFilter, searchQuery]);

  const openCreate = () => {
    setEditingReview(null);
    const today = todayISO();
    const reviewerName = currentUser ? [currentUser.first_name, currentUser.last_name].filter(Boolean).join(" ") : "";
    setFormData({
      ...EMPTY_FORM,
      start_date: today,
      reviewer_name: reviewerName,
      reviewer_email: currentUser?.email || "",
    });
    setShowFormModal(true);
  };
  const openEdit = (review) => {
    setEditingReview(review);
    setFormData({
      ...EMPTY_FORM,
      ...review,
      attestation_signed: !!review.attestation_signed,
    });
    setShowFormModal(true);
  };

  const validate = () => {
    if (!formData.review_quarter || formData.review_quarter < 1 || formData.review_quarter > 4) return "Review quarter must be 1-4";
    if (!formData.review_year) return "Review year is required";
    if (!formData.start_date) return "Start date is required";
    if (!formData.reviewer_name.trim()) return "Reviewer name is required";
    if (!formData.reviewer_email.trim()) return "Reviewer email is required";
    if (!formData.scope.trim()) return "Scope is required";
    if (!formData.next_review_due) return "Next review due is required";
    return null;
  };

  const handleSave = async () => {
    const err = validate();
    if (err) {
      toast({ title: "Missing required fields", description: err, variant: "destructive" });
      return;
    }
    try {
      const payload = { ...formData };
      if (!payload.completed_date) delete payload.completed_date;
      if (editingReview) {
        const wasCompleted = editingReview.status === "completed";
        const isCompleted = payload.status === "completed";
        if (!wasCompleted && isCompleted && !payload.completed_date) {
          payload.completed_date = todayISO();
        }
      }
      let savedId;
      let mode;
      if (editingReview) {
        await base44.entities.AccessReview.update(editingReview.id, payload);
        savedId = editingReview.id;
        mode = "update";
      } else {
        const created = await base44.entities.AccessReview.create(payload);
        savedId = created?.id || created?.data?.id;
        mode = "create";
      }
      logSecurityChange({
        entity_type: "AccessReview",
        entity_id: savedId,
        mode,
        description: `Q${payload.review_quarter} ${payload.review_year} · ${payload.reviewer_name} · ${pretty(payload.status)}`,
      });
      await refresh();
      setShowFormModal(false);
      setEditingReview(null);
      setFormData(EMPTY_FORM);
      toast({ title: editingReview ? "Review updated" : "Review created" });
    } catch (error) {
      console.error("Error saving review:", error);
      toast({ title: "Couldn't save review", description: error.message, variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Access Reviews"
        description="User access review and attestation log"
      >
        <Button onClick={openCreate} className="gap-2">
          <Plus className="w-4 h-4" /> New Review
        </Button>
      </PageHeader>

      <AccessReportCard />

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex gap-4 items-center flex-wrap">
            <div className="flex-1 relative min-w-[240px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search reviewer or scope…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex gap-2 flex-wrap">
              {STATUS_FILTERS.map(s => (
                <Button
                  key={s}
                  variant={statusFilter === s ? "default" : "outline"}
                  size="sm"
                  onClick={() => setStatusFilter(s)}
                >
                  {s === "All" ? "All" : pretty(s)}
                </Button>
              ))}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {reviews.length} review(s)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <ClipboardList className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">
            {reviews.length === 0 ? "No Access Reviews Yet" : "No reviews match this filter"}
          </p>
          {reviews.length === 0 && (
            <Button onClick={openCreate} className="mt-2">Schedule Your First Review</Button>
          )}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Reviewer</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Users Reviewed</TableHead>
                <TableHead>Started</TableHead>
                <TableHead>Next Due</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(r => {
                const eff = effectiveReviewStatus(r);
                return (
                  <TableRow key={r.id} className="cursor-pointer hover:bg-muted/40" onClick={() => openEdit(r)}>
                    <TableCell className="font-medium">Q{r.review_quarter} {r.review_year}</TableCell>
                    <TableCell>
                      <div className="font-medium">{r.reviewer_name}</div>
                      <div className="text-xs text-muted-foreground font-mono">{r.reviewer_email}</div>
                    </TableCell>
                    <TableCell>
                      <Badge className={STATUS_BADGE[eff] || "bg-slate-100 text-slate-700"}>
                        {pretty(eff)}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm">{r.users_reviewed_count ?? 0}</TableCell>
                    <TableCell className="font-mono text-sm">{r.start_date || "—"}</TableCell>
                    <TableCell className="font-mono text-sm">{r.next_review_due || "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showFormModal} onOpenChange={setShowFormModal}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingReview ? "Edit Access Review" : "New Access Review"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-medium">Quarter *</label>
                <select
                  value={formData.review_quarter}
                  onChange={e => setFormData({ ...formData, review_quarter: Number(e.target.value) })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {[1, 2, 3, 4].map(q => <option key={q} value={q}>Q{q}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Year *</label>
                <Input
                  type="number"
                  value={formData.review_year}
                  onChange={e => setFormData({ ...formData, review_year: Number(e.target.value) })}
                  min={2024}
                  max={2099}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Status *</label>
                <select
                  value={formData.status}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {STATUSES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Reviewer Name *</label>
                <Input
                  value={formData.reviewer_name}
                  onChange={e => setFormData({ ...formData, reviewer_name: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Reviewer Email *</label>
                <Input
                  type="email"
                  value={formData.reviewer_email}
                  onChange={e => setFormData({ ...formData, reviewer_email: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Scope *</label>
              <textarea
                value={formData.scope}
                onChange={e => setFormData({ ...formData, scope: e.target.value })}
                placeholder="Roles, facilities, departments included in this review"
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-3 max-md:grid-cols-2">
              <div>
                <label className="text-sm font-medium">Start Date *</label>
                <Input
                  type="date"
                  value={formData.start_date}
                  onChange={e => setFormData({ ...formData, start_date: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Completed Date</label>
                <Input
                  type="date"
                  value={formData.completed_date || ""}
                  onChange={e => setFormData({ ...formData, completed_date: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Next Review Due *</label>
                <Input
                  type="date"
                  value={formData.next_review_due}
                  onChange={e => setFormData({ ...formData, next_review_due: e.target.value })}
                />
              </div>
            </div>

            {editingReview && (
              <div className="border-t pt-4 space-y-3">
                <div className="text-xs font-semibold tracking-[0.12em] text-slate-500 uppercase">
                  Review Outcomes
                </div>
                <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
                  <div>
                    <label className="text-sm font-medium">Reviewed</label>
                    <Input
                      type="number"
                      min={0}
                      value={formData.users_reviewed_count}
                      onChange={e => setFormData({ ...formData, users_reviewed_count: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium">Revoked</label>
                    <Input
                      type="number"
                      min={0}
                      value={formData.accounts_revoked_count}
                      onChange={e => setFormData({ ...formData, accounts_revoked_count: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium">Modified</label>
                    <Input
                      type="number"
                      min={0}
                      value={formData.accounts_modified_count}
                      onChange={e => setFormData({ ...formData, accounts_modified_count: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium">Extended</label>
                    <Input
                      type="number"
                      min={0}
                      value={formData.accounts_extended_count}
                      onChange={e => setFormData({ ...formData, accounts_extended_count: Number(e.target.value) })}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium">Findings</label>
                  <textarea
                    value={formData.findings}
                    onChange={e => setFormData({ ...formData, findings: e.target.value })}
                    className="w-full h-24 border rounded-md p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Recommendations</label>
                  <textarea
                    value={formData.recommendations}
                    onChange={e => setFormData({ ...formData, recommendations: e.target.value })}
                    className="w-full h-20 border rounded-md p-2 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex items-center gap-2 text-sm pt-6">
                    <input
                      type="checkbox"
                      checked={formData.attestation_signed}
                      onChange={e => setFormData({ ...formData, attestation_signed: e.target.checked })}
                    />
                    Reviewer attestation signed
                  </label>
                  <div>
                    <label className="text-sm font-medium">Document URL</label>
                    <Input
                      value={formData.document_url}
                      onChange={e => setFormData({ ...formData, document_url: e.target.value })}
                      placeholder="https://… link to full review"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>

            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setShowFormModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingReview ? "Save Changes" : "Create Review"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

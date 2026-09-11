import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { Link, useParams, useNavigate, useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { isKbAdmin } from "@/lib/kbRoles";
import { roleDisplayName } from "@/lib/permissions";
import { myKbRoles, canSeeArticle, articleLocations } from "@/lib/kbVisibility";
import MarkdownView from "@/components/teamhub/MarkdownView";
import ArticleEditorDialog from "@/components/teamhub/ArticleEditorDialog";
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import {
  ArrowLeft, CheckCircle2, Pencil, ChevronDown, ChevronRight, Loader2, AlertTriangle, Users,
  Archive, ArchiveRestore, Trash2, Pin,
} from "lucide-react";

const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };
const fmtDateTime = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy h:mm a") : "—"; } catch { return d || "—"; } };

const userName = (u) => {
  if (!u) return "Unknown user";
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
  return name || u.email || "Unknown user";
};

export default function TeamHubArticle() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // The list link that brought the reader here passes ?from=<categoryId> so the
  // breadcrumb reflects the location they arrived through (an article can live in
  // several). Falls back to the primary category when absent.
  const fromId = searchParams.get("from");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole, additionalRoles } = useAuth();
  const admin = isKbAdmin(functionalRole, additionalRoles);
  const myRoles = myKbRoles({ functionalRole, additionalRoles });

  const [editorOpen, setEditorOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [acking, setAcking] = useState(false);
  const [busy, setBusy] = useState(false);

  const { data: article, isLoading } = useQuery({
    queryKey: ["kb-article", slug],
    queryFn: async () => {
      const rows = await base44.entities.KbArticle.filter({ slug }, null, 1);
      return rows?.[0] || null;
    },
    staleTime: 15000,
  });

  const { data: categories = [], isLoading: categoriesLoading } = useQuery({
    queryKey: ["kb-categories"],
    queryFn: () => base44.entities.KbCategory.list("sort_order", 200),
    staleTime: 60000,
  });
  const categoriesById = useMemo(
    () => Object.fromEntries((categories || []).map((c) => [c.id, c])),
    [categories],
  );
  const category = useMemo(
    () => (categories || []).find((c) => c.id === article?.category_id) || null,
    [categories, article],
  );
  // The category the breadcrumb walks: the ?from location when it resolves to a
  // real category, otherwise the article's primary category. Its parent (when the
  // location is a box) becomes the middle breadcrumb crumb.
  const breadcrumbCategory = useMemo(
    () => (fromId && categoriesById[fromId]) || category,
    [fromId, categoriesById, category],
  );
  const breadcrumbParent = useMemo(
    () => (breadcrumbCategory?.parent_id ? categoriesById[breadcrumbCategory.parent_id] || null : null),
    [breadcrumbCategory, categoriesById],
  );

  // A non-admin who reaches an article they cannot see gets the same "not found"
  // wall as a bad slug. Wait until categories load before deciding, so a
  // categorized article does not flash "not found" mid-load. The database
  // enforces the same rule; this is the client mirror against the effective role.
  const hiddenForViewer =
    !!article && !admin && !categoriesLoading && !canSeeArticle(article, categoriesById, myRoles, admin);

  // Admin "Visible to" line: one entry per location the article lives in, each
  // "<location> (<roles>)" where roles combine that location's visible_roles, its
  // parent's, and the article's target_roles. No roles anywhere → "(Everyone)".
  // e.g. "Caregiver (Caregivers) · Team Lead (Team Leads)".
  const visibleToLines = useMemo(() => {
    if (!article) return [];
    return articleLocations(article)
      .map((id) => {
        const c = categoriesById[id];
        if (!c) return null;
        const parent = c.parent_id ? categoriesById[c.parent_id] : null;
        const roles = [...new Set([
          ...(Array.isArray(c.visible_roles) ? c.visible_roles : []),
          ...(Array.isArray(parent?.visible_roles) ? parent.visible_roles : []),
          ...(Array.isArray(article.target_roles) ? article.target_roles : []),
        ])];
        const audience = roles.length ? roles.map(roleDisplayName).join(", ") : "Everyone";
        return `${c.name} (${audience})`;
      })
      .filter(Boolean);
  }, [article, categoriesById]);

  // The current user's acknowledgments for THIS article (any version).
  const { data: myAcks = [] } = useQuery({
    queryKey: ["kb-article-myacks", article?.id, user?.id],
    queryFn: () => base44.entities.KbAcknowledgment.filter({ article_id: article.id, user_id: user.id }),
    enabled: !!article?.id && !!user?.id,
    staleTime: 15000,
  });

  // Admin roster: everyone who acknowledged the CURRENT version.
  const { data: versionAcks = [] } = useQuery({
    queryKey: ["kb-article-acks", article?.id, article?.version],
    queryFn: () => filterAll("KbAcknowledgment", { article_id: article.id, article_version: article.version }, "-acknowledged_at"),
    enabled: admin && !!article?.id,
    staleTime: 15000,
  });

  const { data: allUsers = [] } = useQuery({
    queryKey: ["kb-users"],
    queryFn: () => listAll("User", null),
    enabled: admin,
    staleTime: 300000,
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["kb-assignments"],
    queryFn: () => listAll("FunctionalAssignment", null),
    enabled: admin,
    staleTime: 300000,
  });

  const myAckThisVersion = useMemo(
    () => (myAcks || []).some((a) => a.article_version === article?.version),
    [myAcks, article],
  );
  const myPriorAck = useMemo(
    () => (myAcks || []).some((a) => a.article_version !== article?.version),
    [myAcks, article],
  );
  const myAckRecord = useMemo(
    () => (myAcks || []).find((a) => a.article_version === article?.version),
    [myAcks, article],
  );

  const usersById = useMemo(
    () => Object.fromEntries((allUsers || []).map((u) => [u.id, u])),
    [allUsers],
  );

  // Target audience for "X of Y": active users whose functional role (primary or
  // additional) intersects the article's target_roles. Empty target_roles → all
  // active users. Functional roles live on functional_assignment (keyed by email).
  const audienceCount = useMemo(() => {
    if (!article || !admin) return 0;
    const rolesByEmail = {};
    (assignments || []).forEach((a) => {
      if (!a.user_email) return;
      rolesByEmail[a.user_email.toLowerCase()] = [a.assigned_role, ...(a.additional_roles || [])].filter(Boolean);
    });
    const targets = Array.isArray(article.target_roles) ? article.target_roles : [];
    const activeUsers = (allUsers || []).filter((u) => u.is_active !== false);
    if (targets.length === 0) return activeUsers.length;
    return activeUsers.filter((u) => {
      const roles = rolesByEmail[(u.email || "").toLowerCase()] || [];
      return roles.some((r) => targets.includes(r));
    }).length;
  }, [article, admin, assignments, allUsers]);

  const distinctAckUsers = useMemo(() => {
    const seen = new Set();
    const out = [];
    (versionAcks || []).forEach((a) => {
      if (seen.has(a.user_id)) return;
      seen.add(a.user_id);
      out.push(a);
    });
    return out;
  }, [versionAcks]);

  const handleAcknowledge = async () => {
    if (!article || !user?.id) return;
    setAcking(true);
    try {
      await base44.entities.KbAcknowledgment.create({
        article_id: article.id,
        user_id: user.id,
        article_version: article.version,
      });
      toast({ title: "Acknowledged", description: "Thanks — recorded that you've read this." });
      qc.invalidateQueries({ queryKey: ["kb-article-myacks", article.id, user.id] });
      qc.invalidateQueries({ queryKey: ["kb-article-acks", article.id] });
      qc.invalidateQueries({ queryKey: ["kb-my-acks", user.id] });
    } catch (err) {
      toast({ title: "Could not record acknowledgment", description: err.message, variant: "destructive" });
    } finally {
      setAcking(false);
    }
  };

  const onSaved = (saved) => {
    // Version changed on edit → invalidate everything keyed on the article.
    qc.invalidateQueries({ queryKey: ["kb-article", saved?.slug || slug] });
    qc.invalidateQueries({ queryKey: ["kb-articles"] });
    qc.invalidateQueries({ queryKey: ["kb-article-acks", article?.id] });
    qc.invalidateQueries({ queryKey: ["kb-article-myacks", article?.id] });
  };

  // Archive: hide the article from staff without deleting it. Writes ONLY status +
  // editor stamp — deliberately NOT the version, so archiving never triggers a
  // re-acknowledgment when the article is later restored.
  const handleArchive = async () => {
    if (!article) return;
    setBusy(true);
    try {
      await base44.entities.KbArticle.update(article.id, {
        status: "archived",
        updated_by: user?.id,
        updated_at: new Date().toISOString(),
      });
      toast({ title: "Article archived" });
      qc.invalidateQueries({ queryKey: ["kb-articles"] });
      navigate("/team-hub");
    } catch (err) {
      toast({ title: "Could not archive article", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  // Restore an archived article back to published. Like archive, this does NOT
  // bump the version. Stays on the page and refreshes the article.
  const handleRestore = async () => {
    if (!article) return;
    setBusy(true);
    try {
      await base44.entities.KbArticle.update(article.id, {
        status: "published",
        updated_by: user?.id,
        updated_at: new Date().toISOString(),
      });
      toast({ title: "Article restored" });
      qc.invalidateQueries({ queryKey: ["kb-articles"] });
      qc.invalidateQueries({ queryKey: ["kb-article", slug] });
    } catch (err) {
      toast({ title: "Could not restore article", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  // Permanently delete the article row. The database cascades kb_acknowledgment
  // rows, so we do NOT delete read receipts manually here.
  const handleDelete = async () => {
    if (!article) return;
    setBusy(true);
    try {
      await base44.entities.KbArticle.delete(article.id);
      toast({ title: "Article deleted" });
      qc.invalidateQueries({ queryKey: ["kb-articles"] });
      navigate("/team-hub");
    } catch (err) {
      toast({ title: "Could not delete article", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  // Pin / unpin the article. Writes ONLY pinned + editor stamp — no version bump —
  // and stays on the page. Pinned articles surface in the Team Hub "Pinned" band.
  const handleTogglePin = async () => {
    if (!article) return;
    const nextPinned = !article.pinned;
    setBusy(true);
    try {
      await base44.entities.KbArticle.update(article.id, {
        pinned: nextPinned,
        updated_by: user?.id,
        updated_at: new Date().toISOString(),
      });
      toast({ title: nextPinned ? "Pinned" : "Unpinned" });
      qc.invalidateQueries({ queryKey: ["kb-articles"] });
      qc.invalidateQueries({ queryKey: ["kb-article", slug] });
    } catch (err) {
      toast({ title: "Could not update pin", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) {
    return <div className="p-6 flex items-center justify-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading…</div>;
  }

  if (!article || hiddenForViewer) {
    return (
      <div className="p-6 max-w-3xl mx-auto text-center">
        <p className="text-muted-foreground mb-4">Article not found.</p>
        <Button asChild variant="outline"><Link to="/team-hub"><ArrowLeft className="w-4 h-4 mr-1" /> Back to Team Hub</Link></Button>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-3xl mx-auto">
      {/* Breadcrumb: Team Hub › Parent › Box (or just the category), following the
          location the reader arrived through (?from), else the primary category. */}
      <div className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground mb-3">
        <Link to="/team-hub" className="hover:text-foreground transition-colors">Team Hub</Link>
        {breadcrumbParent && (
          <>
            <ChevronRight className="w-3.5 h-3.5" />
            <Link to={`/team-hub?cat=${breadcrumbParent.id}`} className="hover:text-foreground transition-colors">
              {breadcrumbParent.name}
            </Link>
          </>
        )}
        {breadcrumbCategory && (
          <>
            <ChevronRight className="w-3.5 h-3.5" />
            <Link
              to={breadcrumbParent
                ? `/team-hub?cat=${breadcrumbParent.id}&box=${breadcrumbCategory.id}`
                : `/team-hub?cat=${breadcrumbCategory.id}`}
              className="hover:text-foreground transition-colors"
            >
              {breadcrumbCategory.name}
            </Link>
          </>
        )}
      </div>

      <div className="flex items-center justify-between mb-4">
        <Button asChild variant="ghost" size="sm">
          <Link to="/team-hub"><ArrowLeft className="w-4 h-4 mr-1" /> Team Hub</Link>
        </Button>
        {admin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditorOpen(true)}>
              <Pencil className="w-4 h-4 mr-1" /> Edit
            </Button>

            <Button variant="outline" size="sm" disabled={busy} onClick={handleTogglePin}>
              <Pin className="w-4 h-4 mr-1" /> {article.pinned ? "Unpin" : "Pin"}
            </Button>

            {(article.status === "published" || article.status === "draft") && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" size="sm" disabled={busy}>
                    <Archive className="w-4 h-4 mr-1" /> Archive
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Archive this article?</AlertDialogTitle>
                    <AlertDialogDescription>
                      It will be hidden from staff. You can restore it any time from Drafts &amp; Archived.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={handleArchive} disabled={busy}>Archive</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}

            {article.status === "archived" && (
              <Button variant="outline" size="sm" disabled={busy} onClick={handleRestore}>
                <ArchiveRestore className="w-4 h-4 mr-1" /> Restore
              </Button>
            )}

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={busy}>
                  <Trash2 className="w-4 h-4 mr-1" /> Delete
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this article permanently?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the article and its read receipts and cannot be undone. To hide it but keep the record, use Archive instead.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={handleDelete}
                    disabled={busy}
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  >
                    Delete
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </div>

      {/* Metadata row */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-4">
        {category && <Badge variant="secondary">{category.name}</Badge>}
        {article.status !== "published" && <Badge variant="outline" className="capitalize">{article.status}</Badge>}
        <span>Version {article.version}</span>
        <span>·</span>
        <span>Last updated {fmtDate(article.updated_at)}</span>
        {admin && (
          <span>
            · Visible to {visibleToLines.length === 0 ? "Everyone" : visibleToLines.join(" · ")}
          </span>
        )}
      </div>

      {/* Body */}
      <Card>
        <CardContent className="pt-6">
          <MarkdownView>{article.body_markdown}</MarkdownView>
        </CardContent>
      </Card>

      {/* Acknowledgment */}
      {article.requires_acknowledgment && (
        <div className="mt-6">
          {myAckThisVersion ? (
            <div className="flex items-center gap-2 rounded-lg border border-green-500/40 bg-green-500/10 px-4 py-3">
              <CheckCircle2 className="w-5 h-5 text-green-600" />
              <span className="text-sm font-medium text-green-700 dark:text-green-400">
                Acknowledged on {fmtDateTime(myAckRecord?.acknowledged_at)}
              </span>
            </div>
          ) : (
            <div className="rounded-lg border border-border p-4">
              {myPriorAck && (
                <div className="flex items-center gap-2 mb-3 text-sm text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-4 h-4" />
                  Updated since you last read — please re-acknowledge.
                </div>
              )}
              <Button onClick={handleAcknowledge} disabled={acking}>
                {acking ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-1" />}
                Mark as read &amp; understood
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Admin acknowledgment roster */}
      {admin && article.requires_acknowledgment && (
        <div className="mt-4">
          <button
            className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
            onClick={() => setRosterOpen((o) => !o)}
          >
            {rosterOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            <Users className="w-4 h-4" />
            {distinctAckUsers.length} of {audienceCount} acknowledged
            <span className="text-xs">(v{article.version})</span>
          </button>
          {rosterOpen && (
            <div className="mt-2 rounded-lg border border-border divide-y divide-border">
              {distinctAckUsers.length === 0 && (
                <p className="text-sm text-muted-foreground p-3">No one has acknowledged this version yet.</p>
              )}
              {distinctAckUsers.map((a) => (
                <div key={a.id} className="flex items-center justify-between p-3 text-sm">
                  <span className="text-foreground">{userName(usersById[a.user_id])}</span>
                  <span className="text-xs text-muted-foreground">{fmtDateTime(a.acknowledged_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {admin && (
        <ArticleEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          article={article}
          categories={categories}
          userId={user?.id}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

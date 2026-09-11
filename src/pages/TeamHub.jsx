import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip, TooltipTrigger, TooltipContent, TooltipProvider,
} from "@/components/ui/tooltip";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/lib/AuthContext";
import { isKbAdmin } from "@/lib/kbRoles";
import { roleDisplayName } from "@/lib/permissions";
import { myKbRoles, canSeeCategory, canSeeArticle, articleLocations } from "@/lib/kbVisibility";
import ArticleEditorDialog from "@/components/teamhub/ArticleEditorDialog";
import CategoryDialog from "@/components/teamhub/CategoryDialog";
import {
  Search, Pin, GraduationCap, Plus, FileText, FolderOpen, Lock, UserCog, ArrowLeft, ChevronRight, Settings,
} from "lucide-react";

// Priority of an article for the current user: role-targeted → 0, everyone
// (empty target_roles) → 1. Articles targeted only at OTHER roles are filtered
// out entirely for non-admins by canSeeArticle, so there is no separate tier for
// them here (admins, who see everything, sort them alongside "everyone").
// Nothing is hidden by this function; it only controls sort order.
function rolePriority(article, myRoles) {
  const targets = Array.isArray(article.target_roles) ? article.target_roles : [];
  if (targets.length === 0) return 1;
  if (targets.some((r) => myRoles.includes(r))) return 0;
  return 1;
}

// Admin-only lock indicator for a restricted card or article row. Tooltip lists
// the role display names that gate it.
function LockBadge({ roles }) {
  const list = Array.isArray(roles) ? roles : [];
  if (list.length === 0) return null;
  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0" onClick={(e) => e.preventDefault()}>
            <Lock className="w-3.5 h-3.5 text-muted-foreground" />
          </span>
        </TooltipTrigger>
        <TooltipContent>
          Restricted to {list.map(roleDisplayName).join(", ")}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default function TeamHub() {
  const qc = useQueryClient();
  const { user, functionalRole, additionalRoles } = useAuth();
  const admin = isKbAdmin(functionalRole, additionalRoles);
  const myRoles = myKbRoles({ functionalRole, additionalRoles });

  const [search, setSearch] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  // { open, mode: "edit"|"create", category, parentId }
  const [catDialog, setCatDialog] = useState({ open: false, mode: "edit", category: null, parentId: null });

  // Selected view is driven by URL query params so breadcrumbs can link back to
  // a specific view: ?cat=<top-level id> shows that category (box grid or its
  // article list); ?cat=<id>&box=<box id> shows a box's articles; neither → all.
  const [searchParams, setSearchParams] = useSearchParams();
  const catParam = searchParams.get("cat") || null;
  const boxParam = searchParams.get("box") || null;

  const goAll = () => setSearchParams({});
  const goCategory = (catId) => setSearchParams({ cat: catId });
  const goBox = (catId, boxId) => setSearchParams({ cat: catId, box: boxId });

  const { data: categories = [] } = useQuery({
    queryKey: ["kb-categories"],
    queryFn: () => base44.entities.KbCategory.list("sort_order", 200),
    staleTime: 60000,
  });

  // Admins load every status so drafts/archived stay reachable for editing;
  // everyone else only sees published articles.
  const { data: articles = [] } = useQuery({
    queryKey: ["kb-articles", admin ? "all" : "published"],
    queryFn: () => (admin
      ? listAll("KbArticle", "-updated_date")
      : filterAll("KbArticle", { status: "published" }, "-updated_date")),
    staleTime: 30000,
  });

  const { data: myAcks = [] } = useQuery({
    queryKey: ["kb-my-acks", user?.id],
    queryFn: () => filterAll("KbAcknowledgment", { user_id: user.id }, "-acknowledged_at"),
    enabled: !!user?.id,
    staleTime: 30000,
  });

  // article_id -> Set(acknowledged versions)
  const ackedVersions = useMemo(() => {
    const map = new Map();
    (myAcks || []).forEach((a) => {
      if (!map.has(a.article_id)) map.set(a.article_id, new Set());
      map.get(a.article_id).add(a.article_version);
    });
    return map;
  }, [myAcks]);

  const isUnacked = (article) =>
    article.requires_acknowledgment && !(ackedVersions.get(article.id)?.has(article.version));

  const categoryById = useMemo(
    () => Object.fromEntries((categories || []).map((c) => [c.id, c])),
    [categories],
  );

  const published = useMemo(
    () => (articles || []).filter((a) => a.status === "published"),
    [articles],
  );

  // The single visibility gate reused everywhere (search, pinned, counts, lists).
  const canSee = useMemo(
    () => (a) => canSeeArticle(a, categoryById, myRoles, admin),
    [categoryById, myRoles, admin],
  );

  // Top-level categories (no parent) and, per parent, its child boxes. Categories
  // arrive pre-sorted by sort_order, so the derived lists keep that order.
  const topCategories = useMemo(
    () => (categories || []).filter((c) => !c.parent_id),
    [categories],
  );
  const childBoxes = useMemo(() => {
    const map = new Map();
    (categories || []).forEach((c) => {
      if (!c.parent_id) return;
      if (!map.has(c.parent_id)) map.set(c.parent_id, []);
      map.get(c.parent_id).push(c);
    });
    return map;
  }, [categories]);
  const boxesOf = (catId) => childBoxes.get(catId) || [];

  // An article belongs to a category if that category is one of its locations
  // (primary category_id OR any also_in_category_ids).
  const inCategory = (article, catId) => articleLocations(article).includes(catId);

  // Count of visible articles that live in one category/box.
  const countDirect = (catId) => published.filter((a) => inCategory(a, catId) && canSee(a)).length;
  // A top-level category's count includes the articles in its boxes, counted
  // DISTINCTLY — an article filed in two boxes under the same parent counts once.
  const countForTop = (catId) => {
    const ids = new Set([catId, ...boxesOf(catId).map((b) => b.id)]);
    const seen = new Set();
    published.forEach((a) => {
      if (canSee(a) && articleLocations(a).some((loc) => ids.has(loc))) seen.add(a.id);
    });
    return seen.size;
  };

  // Boxes an admin sees all of; a non-admin sees only visible, non-empty ones.
  const visibleBoxesOf = (catId) => {
    const boxes = boxesOf(catId);
    if (admin) return boxes;
    return boxes.filter((b) => canSeeCategory(b, categoryById, myRoles, admin) && countDirect(b.id) > 0);
  };

  // Top cards a non-admin sees: visible AND non-empty. Admins see them all.
  const visibleTopCategories = useMemo(
    () => (admin ? topCategories : topCategories.filter((c) => canSeeCategory(c, categoryById, myRoles, admin) && countForTop(c.id) > 0)),
    [admin, topCategories, categoryById, myRoles, published],
  );

  const nextSortOrder = useMemo(
    () => (categories || []).reduce((m, c) => Math.max(m, Number(c.sort_order) || 0), 0) + 1,
    [categories],
  );

  // Resolve the active category/box objects from the URL params (guarding
  // against ids that no longer exist).
  const activeTopCat = catParam ? categoryById[catParam] : null;
  const activeBoxCat = boxParam ? categoryById[boxParam] : null;

  const activeBoxes = activeTopCat ? visibleBoxesOf(activeTopCat.id) : [];
  // View mode: a box's articles, a box grid, or a flat article list (all / leaf).
  const viewMode = activeBoxCat ? "box" : (activeTopCat && activeBoxes.length > 0 ? "grid" : "list");

  // Client-side search across title + body of visible published articles.
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    return published
      .filter((a) => canSee(a) && `${a.title} ${a.body_markdown}`.toLowerCase().includes(q))
      .sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title));
  }, [search, published, myRoles, canSee]);

  const pinned = useMemo(
    () => published
      .filter((a) => a.pinned && canSee(a))
      .sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title)),
    [published, myRoles, canSee],
  );

  // The article list for the current view (box / leaf category / all).
  const listArticles = useMemo(() => {
    let list;
    if (viewMode === "box") list = published.filter((a) => articleLocations(a).includes(activeBoxCat.id));
    else if (viewMode === "list" && activeTopCat) list = published.filter((a) => articleLocations(a).includes(activeTopCat.id));
    else list = published; // all
    return list
      .filter(canSee)
      .sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title));
  }, [published, viewMode, activeBoxCat, activeTopCat, myRoles, canSee]);

  const draftsAndArchived = useMemo(
    () => (articles || []).filter((a) => a.status !== "published"),
    [articles],
  );

  const onArticleSaved = () => {
    qc.invalidateQueries({ queryKey: ["kb-articles"] });
  };
  const onCategorySaved = () => {
    qc.invalidateQueries({ queryKey: ["kb-categories"] });
  };

  const openCategoryAccess = (category) =>
    setCatDialog({ open: true, mode: "edit", category, parentId: null });
  const openAddBox = (parentId) =>
    setCatDialog({ open: true, mode: "create", category: null, parentId });

  // Clicking a top-level card: a non-admin who can see exactly one box jumps
  // straight into it; otherwise show the category (box grid, or its article list
  // when it has no boxes).
  const onSelectTop = (catId) => {
    const boxes = visibleBoxesOf(catId);
    if (!admin && boxes.length === 1) goBox(catId, boxes[0].id);
    else goCategory(catId);
  };

  const ArticleRow = ({ article, fromCategoryId }) => {
    const cat = categoryById[article.category_id];
    const unacked = isUnacked(article);
    const restricted = Array.isArray(article.target_roles) && article.target_roles.length > 0;
    // Carry the list's category as ?from so the article's breadcrumb reflects the
    // location the reader arrived through (an article can live in several).
    const to = fromCategoryId
      ? `/team-hub/article/${article.slug}?from=${fromCategoryId}`
      : `/team-hub/article/${article.slug}`;
    return (
      <Link
        to={to}
        className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 hover:bg-muted/50 transition-colors"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {article.pinned && <Pin className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
            <span className="font-medium text-foreground truncate">{article.title}</span>
            {admin && restricted && <LockBadge roles={article.target_roles} />}
            {article.status !== "published" && (
              <Badge variant="outline" className="capitalize shrink-0">{article.status}</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">{cat?.name || "Uncategorized"} · v{article.version}</p>
        </div>
        <div className="shrink-0">
          {unacked
            ? <Badge variant="destructive">Unread</Badge>
            : article.requires_acknowledgment
              ? <Badge variant="secondary">Read</Badge>
              : null}
        </div>
      </Link>
    );
  };

  // A category / box card. `icon` differentiates top-level (folder) from box
  // (role) cards. `count` is the visible article count. Admins get a gear button
  // and, when restricted, a lock badge.
  const CategoryCard = ({ category, icon: Icon, count, selected, onOpen }) => {
    const restricted = Array.isArray(category.visible_roles) && category.visible_roles.length > 0;
    return (
      <Card
        className={`cursor-pointer transition-colors relative ${selected ? "ring-2 ring-primary" : "hover:bg-muted/40"}`}
        onClick={onOpen}
      >
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2 pr-7">
            <Icon className="w-4 h-4 shrink-0" />
            <span className="truncate">{category.name}</span>
            {admin && restricted && <LockBadge roles={category.visible_roles} />}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground line-clamp-2 min-h-[2rem]">{category.description || "—"}</p>
          <p className="text-2xl font-semibold mt-1">{count}</p>
        </CardContent>
        {admin && (
          <button
            type="button"
            className="absolute top-2 right-2 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="Category access"
            onClick={(e) => { e.stopPropagation(); openCategoryAccess(category); }}
          >
            <Settings className="w-4 h-4" />
          </button>
        )}
      </Card>
    );
  };

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Team Hub"
        description={admin
          ? "Quick-reference guides and SOPs. Read them, then mark them acknowledged."
          : "Open Your Role to see the guides for your job. General has guides for everyone."}
      >
        {admin && (
          <Button onClick={() => setEditorOpen(true)}>
            <Plus className="w-4 h-4 mr-1" /> New Article
          </Button>
        )}
      </PageHeader>

      {/* Search */}
      <div className="relative mb-6">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search articles by title or content…"
          className="pl-9"
        />
      </div>

      {searchResults ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground mb-2">
            {searchResults.length} result{searchResults.length === 1 ? "" : "s"} for “{search}”
          </p>
          {searchResults.length === 0 && (
            <div className="text-center text-muted-foreground py-12">No matching articles.</div>
          )}
          {searchResults.map((a) => <ArticleRow key={a.id} article={a} />)}
        </div>
      ) : (
        <>
          {/* Pinned */}
          {pinned.length > 0 && (
            <div className="mb-8">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground mb-3">
                <Pin className="w-4 h-4 text-amber-500" /> Pinned
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {pinned.map((a) => <ArticleRow key={a.id} article={a} />)}
              </div>
            </div>
          )}

          {viewMode === "box" ? (
            /* ── A box's articles ─────────────────────────────────────────── */
            <>
              <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                <button className="hover:text-foreground transition-colors" onClick={goAll}>Team Hub</button>
                <ChevronRight className="w-3.5 h-3.5" />
                {activeTopCat && (
                  <>
                    <button className="hover:text-foreground transition-colors" onClick={() => goCategory(activeTopCat.id)}>
                      {activeTopCat.name}
                    </button>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </>
                )}
                <span className="text-foreground font-medium">{activeBoxCat.name}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="mb-3 -ml-2"
                onClick={() => (activeTopCat ? goCategory(activeTopCat.id) : goAll())}
              >
                <ArrowLeft className="w-4 h-4 mr-1" /> Back
              </Button>
              <div className="space-y-2">
                {listArticles.length === 0 && (
                  <div className="text-center text-muted-foreground py-12">No published articles here yet.</div>
                )}
                {listArticles.map((a) => <ArticleRow key={a.id} article={a} fromCategoryId={activeBoxCat.id} />)}
              </div>
            </>
          ) : viewMode === "grid" ? (
            /* ── A top-level category's box grid ──────────────────────────── */
            <>
              <div className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
                <button className="hover:text-foreground transition-colors" onClick={goAll}>Team Hub</button>
                <ChevronRight className="w-3.5 h-3.5" />
                <span className="text-foreground font-medium">{activeTopCat.name}</span>
              </div>
              <Button variant="ghost" size="sm" className="mb-3 -ml-2" onClick={goAll}>
                <ArrowLeft className="w-4 h-4 mr-1" /> Back
              </Button>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {activeBoxes.map((box) => (
                  <CategoryCard
                    key={box.id}
                    category={box}
                    icon={UserCog}
                    count={countDirect(box.id)}
                    selected={false}
                    onOpen={() => goBox(activeTopCat.id, box.id)}
                  />
                ))}
                {admin && (
                  <Card
                    className="cursor-pointer border-dashed transition-colors hover:bg-muted/40 flex items-center justify-center min-h-[8rem]"
                    onClick={() => openAddBox(activeTopCat.id)}
                  >
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Plus className="w-4 h-4" /> Add box
                    </div>
                  </Card>
                )}
              </div>
            </>
          ) : (
            /* ── All articles, or a leaf category's articles ──────────────── */
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-8">
                {/* "All articles" is an admin-only view; staff navigate by role/box. */}
                {admin && (
                  <Card
                    className={`cursor-pointer transition-colors ${!activeTopCat ? "ring-2 ring-primary" : "hover:bg-muted/40"}`}
                    onClick={goAll}
                  >
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base flex items-center gap-2">
                        <GraduationCap className="w-4 h-4" /> All articles
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-xs text-muted-foreground">Everything in the Team Hub</p>
                      <p className="text-2xl font-semibold mt-1">{published.filter(canSee).length}</p>
                    </CardContent>
                  </Card>
                )}
                {visibleTopCategories.map((c) => (
                  <CategoryCard
                    key={c.id}
                    category={c}
                    icon={FolderOpen}
                    count={countForTop(c.id)}
                    selected={activeTopCat?.id === c.id}
                    onOpen={() => onSelectTop(c.id)}
                  />
                ))}
              </div>

              {/* Article list for the active leaf category, or (admins only) all
                  articles. A non-admin with nothing selected sees only the cards
                  above — there is no flat "all articles" list for staff. */}
              {(admin || activeTopCat) && (
                <div className="space-y-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground mb-1">
                    <FileText className="w-4 h-4" />
                    {activeTopCat ? activeTopCat.name : "All articles"}
                  </h2>
                  {listArticles.length === 0 && (
                    <div className="text-center text-muted-foreground py-12">No published articles here yet.</div>
                  )}
                  {listArticles.map((a) => <ArticleRow key={a.id} article={a} fromCategoryId={activeTopCat?.id} />)}
                </div>
              )}
            </>
          )}

          {/* Admin-only: drafts & archived so they stay editable */}
          {admin && draftsAndArchived.length > 0 && (
            <div className="mt-10">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground mb-3">
                <Lock className="w-4 h-4" /> Drafts &amp; Archived <span className="text-xs font-normal text-muted-foreground">(admins only)</span>
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {draftsAndArchived.map((a) => <ArticleRow key={a.id} article={a} />)}
              </div>
            </div>
          )}
        </>
      )}

      {admin && (
        <ArticleEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          article={null}
          categories={categories}
          userId={user?.id}
          onSaved={onArticleSaved}
        />
      )}

      {admin && (
        <CategoryDialog
          open={catDialog.open}
          onOpenChange={(open) => setCatDialog((s) => ({ ...s, open }))}
          mode={catDialog.mode}
          category={catDialog.category}
          parentId={catDialog.parentId}
          nextSortOrder={nextSortOrder}
          articleCount={catDialog.category
            ? articles.filter((a) => articleLocations(a).includes(catDialog.category.id)).length
            : 0}
          onSaved={onCategorySaved}
        />
      )}
    </div>
  );
}

import React, { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/lib/AuthContext";
import { isKbAdmin } from "@/lib/kbRoles";
import ArticleEditorDialog from "@/components/teamhub/ArticleEditorDialog";
import { Search, Pin, GraduationCap, Plus, FileText, FolderOpen, Lock } from "lucide-react";

// Priority of an article for the current user: role-targeted → 0, everyone
// (empty target_roles) → 1, targeted at OTHER roles → 2. Nothing is hidden; this
// only controls sort order (relevant-to-me first).
function rolePriority(article, myRoles) {
  const targets = Array.isArray(article.target_roles) ? article.target_roles : [];
  if (targets.length === 0) return 1;
  if (targets.some((r) => myRoles.includes(r))) return 0;
  return 2;
}

export default function TeamHub() {
  const qc = useQueryClient();
  const { user, functionalRole, additionalRoles } = useAuth();
  const admin = isKbAdmin(functionalRole, additionalRoles);
  const myRoles = [functionalRole, ...(additionalRoles || [])].filter(Boolean);

  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState(null); // null = all
  const [editorOpen, setEditorOpen] = useState(false);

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
      ? base44.entities.KbArticle.list("-updated_date", 1000)
      : base44.entities.KbArticle.filter({ status: "published" }, "-updated_date", 1000)),
    staleTime: 30000,
  });

  const { data: myAcks = [] } = useQuery({
    queryKey: ["kb-my-acks", user?.id],
    queryFn: () => base44.entities.KbAcknowledgment.filter({ user_id: user.id }, "-acknowledged_at", 2000),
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

  // Client-side search across title + body of published articles.
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    return published
      .filter((a) => `${a.title} ${a.body_markdown}`.toLowerCase().includes(q))
      .sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title));
  }, [search, published, myRoles]);

  const pinned = useMemo(
    () => published
      .filter((a) => a.pinned)
      .sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title)),
    [published, myRoles],
  );

  const visibleArticles = useMemo(() => {
    const list = activeCategory
      ? published.filter((a) => a.category_id === activeCategory)
      : published;
    return [...list].sort((a, b) => rolePriority(a, myRoles) - rolePriority(b, myRoles) || a.title.localeCompare(b.title));
  }, [published, activeCategory, myRoles]);

  const draftsAndArchived = useMemo(
    () => (articles || []).filter((a) => a.status !== "published"),
    [articles],
  );

  const countForCategory = (catId) => published.filter((a) => a.category_id === catId).length;

  const onSaved = () => {
    qc.invalidateQueries({ queryKey: ["kb-articles"] });
  };

  const ArticleRow = ({ article }) => {
    const cat = categoryById[article.category_id];
    const unacked = isUnacked(article);
    return (
      <Link
        to={`/team-hub/article/${article.slug}`}
        className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 hover:bg-muted/50 transition-colors"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {article.pinned && <Pin className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
            <span className="font-medium text-foreground truncate">{article.title}</span>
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

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Team Hub"
        description="Quick-reference guides and SOPs. Read them, then mark them acknowledged."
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

          {/* Category cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-8">
            <Card
              className={`cursor-pointer transition-colors ${activeCategory === null ? "ring-2 ring-primary" : "hover:bg-muted/40"}`}
              onClick={() => setActiveCategory(null)}
            >
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <GraduationCap className="w-4 h-4" /> All articles
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs text-muted-foreground">Everything in the Team Hub</p>
                <p className="text-2xl font-semibold mt-1">{published.length}</p>
              </CardContent>
            </Card>
            {categories.map((c) => (
              <Card
                key={c.id}
                className={`cursor-pointer transition-colors ${activeCategory === c.id ? "ring-2 ring-primary" : "hover:bg-muted/40"}`}
                onClick={() => setActiveCategory(c.id)}
              >
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <FolderOpen className="w-4 h-4" /> {c.name}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-xs text-muted-foreground line-clamp-2 min-h-[2rem]">{c.description || "—"}</p>
                  <p className="text-2xl font-semibold mt-1">{countForCategory(c.id)}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Article list for the active category (or all) */}
          <div className="space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground mb-1">
              <FileText className="w-4 h-4" />
              {activeCategory ? (categoryById[activeCategory]?.name || "Category") : "All articles"}
            </h2>
            {visibleArticles.length === 0 && (
              <div className="text-center text-muted-foreground py-12">No published articles here yet.</div>
            )}
            {visibleArticles.map((a) => <ArticleRow key={a.id} article={a} />)}
          </div>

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
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

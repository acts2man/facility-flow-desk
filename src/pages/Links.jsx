import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/lib/AuthContext";
import {
  isLinkAdmin,
  groupLinksByCategory,
  isSafeHttpUrl,
  normalizeUrl,
  linkHost,
} from "@/lib/externalLinks";
import { roleDisplayName } from "@/lib/permissions";
import LinkEditorDialog from "@/components/links/LinkEditorDialog";
import { Search, ExternalLink as ExternalLinkIcon, Plus, Pencil, LinkIcon } from "lucide-react";

/**
 * /links — the role-gated directory of outside documents (Google Sheets and the
 * like) that used to be passed around by URL.
 *
 * The ROUTE is open to every authenticated role. The GATE is RLS on
 * external_link: a seat only ever receives the rows whose allowed_roles contain
 * its functional role (the exec tier receives all of them, active or not). This
 * page therefore does NO visibility filtering of its own — anything in `links`
 * is something the database already decided this user may see. The only role
 * check here is `admin`, which decides whether the management controls render;
 * the INSERT/UPDATE policies reject a non-exec write regardless.
 */
export default function Links() {
  const qc = useQueryClient();
  const { user, functionalRole } = useAuth();
  const admin = isLinkAdmin(functionalRole);

  const [search, setSearch] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const { data: links = [], isLoading } = useQuery({
    queryKey: ["external-links"],
    queryFn: () => base44.entities.ExternalLink.list("title", 500),
    staleTime: 30000,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["external-links"] });

  const categories = useMemo(
    () => [...new Set(links.map((l) => (l.category || "").trim()).filter(Boolean))].sort(),
    [links],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return links;
    return links.filter((l) =>
      [l.title, l.description, l.category].some((f) => (f || "").toLowerCase().includes(q)),
    );
  }, [links, search]);

  const sections = useMemo(() => groupLinksByCategory(filtered), [filtered]);

  const openCreate = () => { setEditing(null); setEditorOpen(true); };
  const openEdit = (link) => { setEditing(link); setEditorOpen(true); };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Links"
        description="Shared documents and sheets, gated by role. You only see the ones your seat is allowed to open."
      >
        {admin && (
          <Button onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1" />
            Add link
          </Button>
        )}
      </PageHeader>

      <div className="relative mb-6 max-w-md">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search links"
          className="pl-9"
        />
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading links…</p>}

      {!isLoading && links.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center">
            <LinkIcon className="w-8 h-8 mx-auto mb-3 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              {admin
                ? "No links yet. Use Add link to publish the first one."
                : "No links have been shared with your role yet."}
            </p>
          </CardContent>
        </Card>
      )}

      {!isLoading && links.length > 0 && filtered.length === 0 && (
        <p className="text-sm text-muted-foreground">No links match “{search.trim()}”.</p>
      )}

      {sections.map((section) => (
        <section key={section.category} className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">
            {section.category}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {section.links.map((link) => {
              const safe = isSafeHttpUrl(link.url);
              const inactive = link.is_active === false;
              return (
                <Card key={link.id} className={inactive ? "opacity-60" : undefined}>
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="text-base leading-snug">{link.title}</CardTitle>
                      {inactive && <Badge variant="secondary" className="shrink-0">Inactive</Badge>}
                    </div>
                    {linkHost(link.url) && (
                      <p className="text-xs text-muted-foreground truncate">{linkHost(link.url)}</p>
                    )}
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    {link.description && (
                      <p className="text-sm text-muted-foreground whitespace-pre-line">{link.description}</p>
                    )}

                    {/* Exec-only: who this link is published to. Everyone else
                        already knows the answer — they can see it. */}
                    {admin && (
                      <div className="flex flex-wrap gap-1">
                        {(link.allowed_roles || []).length === 0 ? (
                          <Badge variant="outline" className="text-[0.65rem]">Exec tier only</Badge>
                        ) : (
                          (link.allowed_roles || []).map((r) => (
                            <Badge key={r} variant="outline" className="text-[0.65rem]">
                              {roleDisplayName(r)}
                            </Badge>
                          ))
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-2 mt-auto">
                      {/* rel="noopener noreferrer" is required with target=_blank:
                          without it the opened page can reach back through
                          window.opener. isSafeHttpUrl blocks a saved
                          javascript:/data: URL from ever becoming an href — and
                          when it fails we render a real disabled <button>, not
                          an <a>, because `disabled` on an anchor does nothing. */}
                      {safe ? (
                        <Button asChild size="sm">
                          <a href={normalizeUrl(link.url)} target="_blank" rel="noopener noreferrer">
                            <ExternalLinkIcon className="w-4 h-4 mr-1" />
                            Open
                          </a>
                        </Button>
                      ) : (
                        <>
                          <Button size="sm" disabled>
                            <ExternalLinkIcon className="w-4 h-4 mr-1" />
                            Open
                          </Button>
                          <span className="text-xs text-destructive">Invalid URL</span>
                        </>
                      )}
                      {admin && (
                        <Button variant="outline" size="sm" onClick={() => openEdit(link)}>
                          <Pencil className="w-4 h-4 mr-1" />
                          Edit
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      ))}

      {admin && (
        <LinkEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          link={editing}
          categories={categories}
          userId={user?.id}
          onSaved={refresh}
        />
      )}
    </div>
  );
}

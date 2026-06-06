import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Image, ExternalLink, Search, AlertCircle, CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import EmptyState from "@/components/EmptyState";

const SECTION_ICONS = {
  "residents": "👤",
  "staff": "👔",
  "facility-licensing": "📋",
  "facility-information": "🏠",
  "staff-association": "🤝",
  "timecards": "🕐",
  "blank-forms": "📄",
  "photos-activities": "📷",
  "weekly-walkthrough": "🚶",
};

function FileRow({ file }) {
  const isImage = file.file_type?.startsWith("image/");
  return (
    <a
      href={file.file_url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-3 p-2 rounded-md hover:bg-accent group transition-colors"
    >
      {isImage
        ? <Image className="w-4 h-4 text-blue-500 shrink-0" />
        : <FileText className="w-4 h-4 text-red-500 shrink-0" />}
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate group-hover:text-primary">{file.file_name}</p>
        {file.primary_entity_name && (
          <p className="text-xs text-muted-foreground">{file.primary_entity_name}</p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {file.review_status === "needs-review"
          ? <AlertCircle className="w-3.5 h-3.5 text-amber-500" title="Needs Review" />
          : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" title="Classified" />}
        <ExternalLink className="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" />
      </div>
    </a>
  );
}

function SectionGroup({ sectionSlug, sectionName, files }) {
  const [open, setOpen] = useState(true);
  const emoji = SECTION_ICONS[sectionSlug] || "📁";
  return (
    <Card className="mb-4">
      <CardHeader className="pb-2 pt-3 px-4 cursor-pointer" onClick={() => setOpen(o => !o)}>
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <span>{emoji}</span> {sectionName}
            <Badge variant="outline" className="text-xs ml-1">{files.length}</Badge>
          </CardTitle>
          {open ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
        </div>
      </CardHeader>
      {open && (
        <CardContent className="px-4 pb-3 pt-0">
          <div className="space-y-0.5">
            {files.map(f => <FileRow key={f.id} file={f} />)}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

export default function CareHomeDocumentsTab({ careHome }) {
  const [search, setSearch] = useState("");

  // Derive slug from care home name
  const slug = careHome?.name
    ? careHome.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    : null;

  const { data: files = [], isLoading } = useQuery({
    queryKey: ["care-home-files-all", slug],
    queryFn: () => base44.entities.CareHomeFile.filter({ care_home_slug: slug }),
    enabled: !!slug,
  });

  const filtered = files.filter(f => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      f.file_name?.toLowerCase().includes(q) ||
      f.section_name?.toLowerCase().includes(q) ||
      f.primary_entity_name?.toLowerCase().includes(q) ||
      f.card_title_or_source_group?.toLowerCase().includes(q)
    );
  });

  // Group by section
  const sections = {};
  filtered.forEach(f => {
    const key = f.section_slug || "other";
    if (!sections[key]) sections[key] = { name: f.section_name || key, files: [] };
    sections[key].files.push(f);
  });

  const needsReviewCount = files.filter(f => f.review_status === "needs-review").length;

  if (isLoading) {
    return <div className="flex justify-center py-12"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search files…"
            className="pl-9"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <span className="text-sm text-muted-foreground">{files.length} total files</span>
        {needsReviewCount > 0 && (
          <Badge className="bg-amber-100 text-amber-700 border-0 text-xs">
            <AlertCircle className="w-3 h-3 mr-1" />{needsReviewCount} need review
          </Badge>
        )}
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={FileText} title="No documents found" description="Migrated files will appear here once classified." />
      ) : (
        Object.entries(sections).map(([slug, { name, files: sectionFiles }]) => (
          <SectionGroup key={slug} sectionSlug={slug} sectionName={name} files={sectionFiles} />
        ))
      )}
    </div>
  );
}
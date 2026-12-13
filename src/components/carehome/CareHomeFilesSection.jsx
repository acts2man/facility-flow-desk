import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Image, ExternalLink, ChevronDown, ChevronUp, Paperclip } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import StorageLink from "@/components/ui/StorageLink";

function FileIcon({ fileType }) {
  if (fileType?.startsWith("image/")) return <Image className="w-4 h-4 text-blue-500 shrink-0" />;
  return <FileText className="w-4 h-4 text-red-500 shrink-0" />;
}

export default function CareHomeFilesSection({ careHome, sectionSlug }) {
  const [expanded, setExpanded] = useState(true);

  // Derive slug from care home name if not stored directly
  const slug = careHome?.name
    ? careHome.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    : null;

  const { data: files = [], isLoading } = useQuery({
    queryKey: ["care-home-files", slug, sectionSlug],
    queryFn: () =>
      base44.entities.CareHomeFile.filter({
        care_home_slug: slug,
        section_slug: sectionSlug,
      }),
    enabled: !!slug && !!sectionSlug,
  });

  if (isLoading) return null;
  if (files.length === 0) return null;

  // Group by subfolder (card_title_or_source_group or file subfolder)
  const groups = {};
  files.forEach(f => {
    const group = f.card_title_or_source_group || "Documents";
    if (!groups[group]) groups[group] = [];
    groups[group].push(f);
  });

  return (
    <Card className="border-primary/20 bg-primary/5">
      <CardHeader className="pb-2 pt-3 px-4">
        <button
          className="flex items-center justify-between w-full"
          onClick={() => setExpanded(e => !e)}
        >
          <div className="flex items-center gap-2">
            <Paperclip className="w-4 h-4 text-primary" />
            <CardTitle className="text-sm text-primary">
              Uploaded Files ({files.length})
            </CardTitle>
          </div>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-primary" />
          ) : (
            <ChevronDown className="w-4 h-4 text-primary" />
          )}
        </button>
      </CardHeader>

      {expanded && (
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          {Object.entries(groups).map(([groupName, groupFiles]) => (
            <div key={groupName}>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
                {groupName}
              </p>
              <div className="space-y-1">
                {groupFiles.map(f => (
                  <StorageLink
                    key={f.id}
                    value={f.file_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 p-2 rounded-md hover:bg-white/60 transition-colors group"
                  >
                    <FileIcon fileType={f.file_type} />
                    <span className="text-xs text-foreground group-hover:text-primary flex-1 min-w-0 truncate">
                      {f.file_name}
                    </span>
                    <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                  </StorageLink>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}
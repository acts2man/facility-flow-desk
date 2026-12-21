import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import MarkdownView from "@/components/teamhub/MarkdownView";
import { getSopArticle, ADMIN_CERT_SOP_SLUG } from "@/lib/adminCertificatesData";
import { ADMIN_CERT_KEY } from "@/hooks/useAdminCertData";

/** Read-only SOP section. It shows the Team Hub article (one source of truth); edit it in Team Hub. */
export default function SopTab() {
  const { data: article, isLoading } = useQuery({ queryKey: [ADMIN_CERT_KEY, "sop"], queryFn: getSopArticle });
  return (
    <Card data-testid="sop-tab">
      <CardContent className="p-6">
        <h2 className="text-lg font-semibold mb-2">Standard operating procedure</h2>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && !article && <p className="text-sm text-muted-foreground">Nothing has been added here yet.</p>}
        {article && (
          <>
            <p className="text-xs text-muted-foreground mb-3">
              This is the Team Hub article. It is edited in Team Hub: <Link className="underline" to={`/team-hub/article/${ADMIN_CERT_SOP_SLUG}`}>open it there</Link>.
            </p>
            <MarkdownView>{article.body_markdown}</MarkdownView>
          </>
        )}
      </CardContent>
    </Card>
  );
}

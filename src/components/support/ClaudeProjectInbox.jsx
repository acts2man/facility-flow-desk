import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

const FIELDS = "id,source,source_id,source_url,title,chat_status,area,owner_label,last_active,verified_on,verified_how,scope,built,outstanding,next_step,updated_at";
const toRow = (item) => ({
  source: item.source, source_id: item.source_id, source_url: item.source_url,
  title: item.title, chat_status: item.status, area: item.area, owner_label: item.owner_label,
  last_active: item.last_active, verified_on: item.verified_on, verified_how: item.verified_how,
  scope: item.scope, built: item.built, outstanding: item.outstanding, next_step: item.next_step,
});

export default function ClaudeProjectInbox({ selectedProjects = [], onPrepareAssignment }) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [message, setMessage] = useState("");
  const { data: projects = [], isLoading, error } = useQuery({
    queryKey: ["ai-developer-claude-project-inbox"],
    queryFn: async () => {
      const response = await supabase.from("ai_developer_project_intake").select(FIELDS)
        .order("updated_at", { ascending: false }).limit(500);
      if (response.error) throw response.error;
      return response.data || [];
    },
    staleTime: 30000,
    retry: false,
  });

  const save = async () => {
    if (!selectedProjects.length || saving) return;
    if (!window.confirm("Save " + selectedProjects.length + " selected Claude project summaries to the administrator-only CRM inbox? Confirm that the contents contain no private resident information, financial details or secrets. No engineering tasks will be started.")) return;
    setSaving(true); setSaveError(""); setMessage("");
    try {
      // Read-before-write avoids browser UPSERT updating immutable identity columns.
      // Unique (source,source_id) enforces idempotency under concurrent imports.
      for (const item of selectedProjects) {
        const row = toRow(item);
        const { data: existing, error: readError } = await supabase
          .from("ai_developer_project_intake").select("id")
          .eq("source", item.source).eq("source_id", item.source_id).maybeSingle();
        if (readError) throw readError;
        const { source, source_id, ...summary } = row;
        const write = existing
          ? await supabase.from("ai_developer_project_intake").update(summary)
              .eq("source", source).eq("source_id", source_id)
          : await supabase.from("ai_developer_project_intake").insert(row);
        if (write.error?.code === "23505" && !existing) {
          // Another authorized import inserted the same identity concurrently.
          const retry = await supabase.from("ai_developer_project_intake").update(summary)
            .eq("source", source).eq("source_id", source_id);
          if (retry.error) throw retry.error;
        } else if (write.error) throw write.error;
      }
      setMessage(selectedProjects.length + " project summaries saved to the inbox.");
    } catch (e) {
      setSaveError("Could not finish saving: " + (e?.message || "unknown error") + ". Previously saved rows remain safe; retry uses the same IDs.");
    } finally {
      setSaving(false);
      await qc.invalidateQueries({ queryKey: ["ai-developer-claude-project-inbox"] });
    }
  };

  return <div className="space-y-3 border-t pt-3">
    <h3 className="text-sm font-semibold">Saved Claude project inbox</h3>
    <p className="text-xs text-muted-foreground">Only reviewed project summaries are stored. They do not authorize coding, ticket dispatch, merges or deployments.</p>
    <button type="button" onClick={save} disabled={!selectedProjects.length || saving || Boolean(error)}
      className="rounded-md border border-slate-600 px-3 py-2 text-sm disabled:opacity-50">
      {saving ? "Saving..." : "Save selected to CRM inbox (" + selectedProjects.length + ")"}
    </button>
    {message && <p role="status" className="text-sm">{message}</p>}
    {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
    {error && <p role="alert" className="text-sm text-destructive">Inbox unavailable: {error.message}. The reviewed database migration may not be deployed yet.</p>}
    {isLoading && <p className="text-sm text-muted-foreground">Loading saved projects...</p>}
    {!isLoading && !error && projects.length === 0 && <p className="text-sm text-muted-foreground">No saved projects yet.</p>}
    {!error && projects.length > 0 && <div className="max-h-80 overflow-auto space-y-2" aria-label="Saved Claude projects">
      {projects.map(project => <div key={project.id} className="flex items-center justify-between gap-3 rounded-md border p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{project.title}</p>
          <p className="text-xs text-muted-foreground">{project.area} · {project.chat_status} · Updated {new Date(project.updated_at).toLocaleDateString()}</p>
        </div>
        <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-xs" onClick={() =>
          onPrepareAssignment?.({
            ...project, status: project.chat_status, requires_human_triage: true,
            approved_for_implementation: false, source: "claude_chat_tracker",
          })}>
          Prepare assignment
        </button>
      </div>)}
    </div>}
  </div>;
}

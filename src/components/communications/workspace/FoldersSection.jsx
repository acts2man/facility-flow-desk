import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Folder, Plus, Trash2, FolderInput } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { getAccessibleDepartments } from "@/lib/threadAccess";
import { getDepartmentLabel } from "@/lib/departmentColors";
import { adoptPersonalFolder, SHARED_FOLDERS_KEY, SHARED_FILINGS_KEY } from "@/lib/sharedFoldersApi";
import { useThreadDropTarget } from "./useThreadDropTarget";

// Signature accent shared across the comms workspace (selected/active states).
const GOLD = "#d4a23b";

/**
 * Shared "Folders" section for all three nav variants (regular / supervisor /
 * multi-dept). Folders come from the CommunicationFolder registry, so the
 * header renders ALWAYS — even with zero folders — and exposes a quiet "+" to
 * create one. Each row reveals a trash affordance on hover to delete it (its
 * threads return to the inbox). Selection is delegated to onSelectFolder so the
 * existing access-gated view switching is unchanged.
 */
function FoldersHeader({ onCreateFolder }) {
  return (
    <div className="px-3 pt-4 pb-1 first:pt-2 flex items-center justify-between">
      <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90">
        My folders
        <span className="normal-case tracking-normal font-normal"> (only you see these)</span>
      </span>
      <button
        onClick={() => {
          const name = window.prompt("New PERSONAL folder name (only you will see it)");
          if (name) onCreateFolder?.(name);
        }}
        title="New personal folder (only you see it). To make a folder for a whole inbox, use New folder under that inbox."
        aria-label="New personal folder"
        className="w-5 h-5 flex items-center justify-center rounded text-muted-foreground
          hover:text-foreground hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function FolderRowItem({ id, name, active, onSelect, onDelete, onDropThreads }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
  const qc = useQueryClient();
  const { user, functionalRole } = useAuth();
  const [menu, setMenu] = useState(false);
  const inboxes = getAccessibleDepartments(user, functionalRole).filter((d) => d !== "workforce");
  const moveTo = async (dept) => {
    setMenu(false);
    try {
      const r = await adoptPersonalFolder(id, dept);
      toast.success(`"${name}" is now a ${getDepartmentLabel(dept)} folder (${r?.moved ?? 0} email${r?.moved === 1 ? "" : "s"} moved${r?.left_in_personal ? `; ${r.left_in_personal} from other inboxes stay in your personal folder` : ""}).`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: SHARED_FOLDERS_KEY }),
        qc.invalidateQueries({ queryKey: SHARED_FILINGS_KEY }),
        qc.invalidateQueries({ queryKey: ["communication-folders"] }),
        qc.invalidateQueries({ queryKey: ["communication-thread-folders"] }),
      ]);
    } catch (e) { toast.error(e?.message || "Could not move the folder"); }
  };
  return (
    <div
      {...dropProps}
      className={`group relative w-full flex items-center rounded-md transition-[box-shadow,transform] duration-150 motion-reduce:transition-none
        ${dragOver ? "scale-[0.99] ring-2 ring-inset ring-[#d4a23b] bg-primary/10" : ""}`}
      style={dragOver ? { boxShadow: "var(--comms-glow-gold)" } : undefined}
    >
      <button
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className={`relative flex-1 min-w-0 h-8 flex items-center gap-2.5 pl-3.5 pr-8 rounded-md text-left text-[13px]
          cursor-pointer transition-colors duration-150 motion-reduce:transition-none
          ${active
            ? "bg-primary/10 text-primary font-semibold"
            : "text-foreground font-medium hover:bg-muted/60"}`}
      >
        <span
          aria-hidden
          className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full transition-[background,box-shadow] duration-150 motion-reduce:transition-none"
          style={{ background: active ? GOLD : "transparent", boxShadow: active ? "var(--comms-glow-gold)" : undefined }}
        />
        <Folder className={`w-[15px] h-[15px] shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
        <span className="flex-1 truncate">{name}</span>
      </button>
      {inboxes.length > 0 && (
        <div className="absolute right-8 top-1/2 -translate-y-1/2">
          <button
            onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }}
            title={`Move "${name}" under an inbox (everyone on that inbox will see it)`}
            aria-label={`Move "${name}" under an inbox`}
            className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-muted hover:text-foreground"
          ><FolderInput className="w-3.5 h-3.5" /></button>
          {menu && (
            <div className="absolute right-0 top-7 z-50 w-48 rounded-md border border-border bg-popover text-popover-foreground shadow-lg py-1" role="menu">
              <div className="px-2 py-1 text-[11px] text-muted-foreground">Move under inbox, with its emails:</div>
              {inboxes.map((d) => (
                <button key={d} role="menuitem" onClick={() => moveTo(d)} className="w-full text-left px-2 py-1 text-[13px] hover:bg-muted">{getDepartmentLabel(d)}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          if (window.confirm(`Delete folder "${name}"? Its threads return to the inbox.`)) {
            onDelete?.();
          }
        }}
        title={`Delete folder "${name}"`}
        aria-label={`Delete folder "${name}"`}
        className="absolute right-1 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-md
          text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100
          hover:bg-muted hover:text-foreground transition-opacity duration-150 motion-reduce:transition-none"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export default function FoldersSection({
  folders = [],
  activeFolderId,
  activeViewType,
  onSelectFolder,
  onCreateFolder,
  onDeleteFolder,
  onDropThreads,
}) {
  return (
    <>
      <FoldersHeader onCreateFolder={onCreateFolder} />
      {folders.filter((f) => !f.shared).length === 0 ? (
        <div className="px-3.5 py-1 text-[12px] italic text-muted-foreground/70">No personal folders yet</div>
      ) : (
        folders.filter((f) => !f.shared).map((f) => (
          <FolderRowItem
            key={f.id}
            id={f.id}
            name={f.name}
            active={activeViewType === "folder" && activeFolderId === f.id}
            onSelect={() => onSelectFolder?.(f)}
            onDelete={() => onDeleteFolder?.(f.id)}
            onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "folder", id: f.id }, ids) : undefined}
          />
        ))
      )}
    </>
  );
}

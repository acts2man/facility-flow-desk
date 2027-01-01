import React from "react";
import { Folder, Plus, Trash2 } from "lucide-react";
import { useThreadDropTarget } from "./useThreadDropTarget";
import SharedFoldersSection from "./SharedFoldersSection";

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
        Folders
      </span>
      <button
        onClick={() => {
          const name = window.prompt("New folder name");
          if (name) onCreateFolder?.(name);
        }}
        title="New folder"
        aria-label="New folder"
        className="w-5 h-5 flex items-center justify-center rounded text-muted-foreground
          hover:text-foreground hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function FolderRowItem({ name, active, onSelect, onDelete, onDropThreads }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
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
        <div className="px-3.5 py-1 text-[12px] italic text-muted-foreground/70">No folders yet</div>
      ) : (
        folders.filter((f) => !f.shared).map((f) => (
          <FolderRowItem
            key={f.id}
            name={f.name}
            active={activeViewType === "folder" && activeFolderId === f.id}
            onSelect={() => onSelectFolder?.(f)}
            onDelete={() => onDeleteFolder?.(f.id)}
            onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "folder", id: f.id }, ids) : undefined}
          />
        ))
      )}
      <SharedFoldersSection
        activeFolderId={activeFolderId}
        activeViewType={activeViewType}
        onSelectFolder={onSelectFolder}
        onDropThreads={onDropThreads}
      />
    </>
  );
}

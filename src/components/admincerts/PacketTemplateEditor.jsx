import React, { useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { addPacketTemplateItem, updatePacketTemplateItem } from "@/lib/adminCertificatesData";
import { TEMPLATE_KIND_BY_LIST, PACKET_LISTS, moveItemUpdates, validateItemLabel } from "@/lib/adminCertificates";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";

/**
 * Executive-only editor for the packet checklist: add, rename, reorder, hide and unhide, separately for each list.
 * There is no delete: "remove" means hide, and a hidden item keeps every old tick. Renaming changes the label only (the
 * item's key is made by the database and never changes, and is not shown anywhere). The parent renders this only for an
 * executive, and the database refuses anyone else.
 *
 * `lists` is listsFromTemplate(rows, { includeHidden: true }).
 */
function ListEditor({ list, def }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({}); // id -> label being typed
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState(null);

  const run = async (fn, okTitle) => {
    setBusy(true); setError(null);
    try { await fn(); if (okTitle) toast({ title: okTitle }); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); invalidate(); }
  };

  const rename = (item) => {
    const label = draft[item.id];
    if (label === undefined || label.trim() === item.label) return;
    const problem = validateItemLabel(label);
    if (problem) { setError(problem); return; }
    run(() => updatePacketTemplateItem(item.id, { label }), "Item renamed").then(() => setDraft((d) => { const n = { ...d }; delete n[item.id]; return n; }));
  };
  const move = (index, dir) => {
    const updates = moveItemUpdates(def.items, index, dir);
    if (!updates) return;
    run(async () => { for (const u of updates) await updatePacketTemplateItem(u.id, { sort_order: u.sort_order }); });
  };
  const add = () => {
    const problem = validateItemLabel(newLabel);
    if (problem) { setError(problem); return; }
    run(() => addPacketTemplateItem(TEMPLATE_KIND_BY_LIST[list], newLabel), "Item added").then(() => setNewLabel(""));
  };

  return (
    <div className="rounded-md border p-3 min-w-0" data-testid={`editor-${list}`}>
      <h4 className="text-sm font-semibold mb-2">{PACKET_LISTS[list].title}</h4>
      <ul className="space-y-1.5">
        {def.items.map((item, index) => (
          <li key={item.id} className={`flex items-center gap-1.5 ${item.hidden ? "opacity-60" : ""}`}>
            <input
              className="h-8 flex-1 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
              value={draft[item.id] ?? item.label}
              maxLength={120}
              onChange={(e) => setDraft({ ...draft, [item.id]: e.target.value })}
              onBlur={() => rename(item)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              aria-label={`Name of checklist item: ${item.label}`}
            />
            {item.hidden && <span className="text-[11px] text-muted-foreground">Hidden</span>}
            <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Move up: ${item.label}`}><ArrowUp className="w-3.5 h-3.5" /></Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy || index === def.items.length - 1} onClick={() => move(index, 1)} aria-label={`Move down: ${item.label}`}><ArrowDown className="w-3.5 h-3.5" /></Button>
            <Button
              size="icon" variant="ghost" className="h-8 w-8" disabled={busy}
              onClick={() => run(() => updatePacketTemplateItem(item.id, { hidden: !item.hidden }), item.hidden ? "Item shown again" : "Item hidden")}
              aria-label={`${item.hidden ? "Show" : "Hide"}: ${item.label}`}
            >
              {item.hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input
          className="h-8 flex-1 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
          placeholder="New item"
          value={newLabel}
          maxLength={120}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") add(); }}
          aria-label={`New checklist item for ${PACKET_LISTS[list].title}`}
        />
        <Button size="sm" disabled={busy || !newLabel.trim()} onClick={add}>Add item</Button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-800">{error}</p>}
    </div>
  );
}

export default function PacketTemplateEditor({ lists, onDone }) {
  return (
    <div className="space-y-3" data-testid="packet-template-editor">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Hidden items disappear for everyone but you. Ticks already saved on certificates are kept.
        </p>
        <Button size="sm" variant="outline" onClick={onDone}>Done editing</Button>
      </div>
      <div className="grid gap-3 grid-cols-1 md:grid-cols-2">
        <ListEditor list="new" def={lists.new} />
        <ListEditor list="renewal" def={lists.renewal} />
      </div>
    </div>
  );
}

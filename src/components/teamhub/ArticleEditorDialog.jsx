import React, { useState, useRef, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, Paperclip } from "lucide-react";
import { uploadKbFile } from "@/lib/supabaseStorageClient";
import { KB_ROLE_OPTIONS, slugifyTitle, SOP_TEMPLATE } from "@/lib/kbRoles";
import MarkdownView from "@/components/teamhub/MarkdownView";

const STATUS_OPTIONS = ["draft", "published", "archived"];

// Non-image document types the editor accepts (in addition to any image/*).
// The kb-images bucket has no MIME restriction, so this list is the only gate.
const ALLOWED_DOC_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
  "application/msword", // .doc
  "text/markdown",
  "text/plain",
];

// The `accept` attribute for the file input: images plus the doc types above,
// with a few extensions as a fallback for browsers that report empty MIME types.
const FILE_ACCEPT = ["image/*", ...ALLOWED_DOC_TYPES, ".pdf", ".doc", ".docx", ".md", ".txt"].join(",");

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

// Ensure a slug is unique among kb_article rows (excluding the row being edited).
async function uniqueSlug(base, currentId) {
  let slug = base || "article";
  for (let i = 0; i < 25; i += 1) {
    const candidate = i === 0 ? slug : `${slug}-${i + 1}`;
    // eslint-disable-next-line no-await-in-loop
    const existing = await base44.entities.KbArticle.filter({ slug: candidate }, null, 1);
    const clash = (existing || []).some((a) => a.id !== currentId);
    if (!clash) return candidate;
  }
  return `${slug}-${Date.now().toString(36).slice(-4)}`;
}

/**
 * Create / edit dialog for KB articles.
 * @param {object}  props
 * @param {boolean} props.open
 * @param {(open:boolean)=>void} props.onOpenChange
 * @param {object|null} props.article  existing article to edit, or null to create
 * @param {Array}   props.categories   kb_category rows for the category select
 * @param {string}  props.userId       current user id (created_by / updated_by)
 * @param {(saved:object)=>void} props.onSaved  called after a successful save
 */
export default function ArticleEditorDialog({ open, onOpenChange, article, categories, userId, onSaved }) {
  const { toast } = useToast();
  const isEdit = !!article;
  const bodyRef = useRef(null);

  const [title, setTitle] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("published");
  const [pinned, setPinned] = useState(false);
  const [requiresAck, setRequiresAck] = useState(true);
  const [targetRoles, setTargetRoles] = useState([]);
  const [alsoIn, setAlsoIn] = useState([]);
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Tracks which article the form was last seeded for during the current open
  // ("__new__" for the create form). Guards the effect below so it seeds the
  // fields exactly ONCE per open — never re-applying the stored record over the
  // author's live edits. Without this, a background refetch of the article query
  // (refetchOnWindowFocus is on) hands back a new `article` object mid-edit and
  // clobbers the textarea with the saved body, making deletions/replacements
  // appear to revert. Reset to null on close so the next open re-seeds.
  const seededForRef = useRef(null);

  // Seed the form ONCE when the dialog opens (to the edited article's values, or
  // to new-article defaults with the SOP scaffold). Intentionally keyed on the
  // article id, not object identity, so query refetches that return an equal
  // record do not re-run the body reset and wipe in-progress edits.
  useEffect(() => {
    if (!open) {
      seededForRef.current = null;
      return;
    }
    const key = article ? article.id : "__new__";
    if (seededForRef.current === key) return;
    seededForRef.current = key;
    if (article) {
      setTitle(article.title || "");
      setCategoryId(article.category_id || "");
      setStatus(article.status || "published");
      setPinned(!!article.pinned);
      setRequiresAck(article.requires_acknowledgment !== false);
      setTargetRoles(Array.isArray(article.target_roles) ? article.target_roles : []);
      setAlsoIn(Array.isArray(article.also_in_category_ids) ? article.also_in_category_ids : []);
      setBody(article.body_markdown || "");
    } else {
      setTitle("");
      setCategoryId("");
      setStatus("published");
      setPinned(false);
      setRequiresAck(true);
      setTargetRoles([]);
      setAlsoIn([]);
      setBody(SOP_TEMPLATE);
    }
  }, [open, article]);

  // For a NEW article, default the category once the list loads. Kept separate
  // from the seed effect so it can never disturb the body or any other field the
  // author is already editing; only fills the select when it is still empty.
  useEffect(() => {
    if (!open || isEdit || categoryId) return;
    const first = categories?.[0]?.id;
    if (first) setCategoryId(first);
  }, [open, isEdit, categoryId, categories]);

  const toggleRole = (value) => {
    setTargetRoles((prev) => (prev.includes(value) ? prev.filter((r) => r !== value) : [...prev, value]));
  };

  const toggleAlso = (value) => {
    setAlsoIn((prev) => (prev.includes(value) ? prev.filter((id) => id !== value) : [...prev, value]));
  };

  // Flat, ordered category options for the select: each top-level category,
  // followed by its child boxes labelled "Parent › Box" (e.g. "Your Role ›
  // Accountant"), so boxes read as nested even in a flat <Select>. Orphan boxes
  // (parent missing) fall back to their own name.
  const categoryOptions = useMemo(() => {
    const list = Array.isArray(categories) ? categories : [];
    const tops = list.filter((c) => !c.parent_id);
    const topIds = new Set(tops.map((t) => t.id));
    const opts = [];
    tops.forEach((top) => {
      opts.push({ id: top.id, label: top.name });
      list
        .filter((c) => c.parent_id === top.id)
        .forEach((box) => opts.push({ id: box.id, label: `${top.name} › ${box.name}` }));
    });
    // Boxes whose parent isn't a known top-level category — list them plainly so
    // they stay selectable rather than disappearing from the picker.
    list
      .filter((c) => c.parent_id && !topIds.has(c.parent_id))
      .forEach((box) => opts.push({ id: box.id, label: box.name }));
    return opts;
  }, [categories]);

  const insertAtCursor = (text) => {
    const el = bodyRef.current;
    if (!el) { setBody((b) => b + text); return; }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + text + body.slice(end);
    setBody(next);
    // Restore caret just after the inserted text on the next tick.
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + text.length;
      el.setSelectionRange(pos, pos);
    });
  };

  // Accept images (embedded inline) plus PDF/Word/Markdown/text documents
  // (inserted as a titled download link). Extension fallback covers browsers
  // that report an empty or generic MIME type for .md/.txt/.doc files.
  const isAllowedFile = (file) => {
    const type = file.type || "";
    if (type.startsWith("image/")) return true;
    if (ALLOWED_DOC_TYPES.includes(type)) return true;
    return /\.(pdf|docx?|md|txt)$/i.test(file.name || "");
  };

  const handleFiles = async (files) => {
    const file = files && files[0];
    if (!file) return;
    if (!isAllowedFile(file)) {
      toast({
        title: "Unsupported file type",
        description: "Upload an image, PDF, Word document, Markdown, or text file.",
        variant: "destructive",
      });
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast({
        title: "File too large",
        description: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 10 MB.`,
        variant: "destructive",
      });
      return;
    }
    const isImage = (file.type || "").startsWith("image/");
    setUploading(true);
    try {
      const { url } = await uploadKbFile(file);
      if (isImage) {
        // Images embed inline; use the file name (sans extension) as alt text.
        insertAtCursor(`\n![${file.name.replace(/\.[^.]+$/, "")}](${url})\n`);
        toast({ title: "Image inserted" });
      } else {
        // Documents insert as a titled download link using the full file name.
        insertAtCursor(`\n[${file.name}](${url})\n`);
        toast({ title: "File attached" });
      }
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      toast({ title: "Title required", variant: "destructive" });
      return;
    }
    if (!categoryId) {
      toast({ title: "Main location required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      let saved;
      if (isEdit) {
        // Only a CONTENT change (title or body) bumps the version and drives
        // re-acknowledgment. Metadata-only edits (status, pinned, category,
        // target roles, requires_acknowledgment) keep the same version so readers
        // are not re-prompted. Slug is intentionally NOT changed so links stay valid.
        const contentChanged =
          title.trim() !== (article.title || "") || body !== (article.body_markdown || "");
        const nextVersion = contentChanged ? (article.version || 1) + 1 : (article.version || 1);
        saved = await base44.entities.KbArticle.update(article.id, {
          title: title.trim(),
          category_id: categoryId,
          also_in_category_ids: alsoIn.filter((id) => id !== categoryId),
          status,
          pinned,
          requires_acknowledgment: requiresAck,
          target_roles: targetRoles,
          body_markdown: body,
          version: nextVersion,
          updated_by: userId,
          updated_at: new Date().toISOString(),
        });
        toast({
          title: "Article updated",
          description: contentChanged ? `Now version ${saved.version}.` : undefined,
        });
      } else {
        const slug = await uniqueSlug(slugifyTitle(title), null);
        saved = await base44.entities.KbArticle.create({
          title: title.trim(),
          slug,
          category_id: categoryId,
          also_in_category_ids: alsoIn.filter((id) => id !== categoryId),
          status,
          pinned,
          requires_acknowledgment: requiresAck,
          target_roles: targetRoles,
          body_markdown: body,
          version: 1,
          created_by: userId,
          updated_by: userId,
        });
        toast({ title: "Article created" });
      }
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Article" : "New Article"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Saving increments the version; readers who acknowledged an older version are asked to re-acknowledge."
              : "Author a quick-reference guide or SOP for the Team Hub."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-4">
          {/* Title + category + status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <Label htmlFor="kb-title">Title</Label>
              <Input id="kb-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Expense Coding Quick Reference" />
            </div>
            <div>
              <Label>Main location</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger><SelectValue placeholder="Select a main location" /></SelectTrigger>
                <SelectContent>
                  {categoryOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Also show in — additional categories/boxes beyond the main location */}
          <div>
            <Label>Also show in</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Optional. The article also appears in every category or box you check here, on top of
              its main location.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {categoryOptions
                .filter((c) => c.id !== categoryId)
                .map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox checked={alsoIn.includes(c.id)} onCheckedChange={() => toggleAlso(c.id)} />
                    <span>{c.label}</span>
                  </label>
                ))}
              {categoryOptions.filter((c) => c.id !== categoryId).length === 0 && (
                <p className="text-xs text-muted-foreground">No other categories yet.</p>
              )}
            </div>
          </div>

          {/* Toggles */}
          <div className="flex flex-wrap gap-6">
            <div className="flex items-center gap-2">
              <Switch id="kb-pinned" checked={pinned} onCheckedChange={setPinned} />
              <Label htmlFor="kb-pinned" className="cursor-pointer">Pinned</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="kb-ack" checked={requiresAck} onCheckedChange={setRequiresAck} />
              <Label htmlFor="kb-ack" className="cursor-pointer">Requires acknowledgment</Label>
            </div>
          </div>

          {/* Who can see this */}
          <div>
            <Label>Who can see this</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Leave all unchecked and everyone who can see this category can see it. Check roles to limit it further.
              Executives and the Home Director always see everything.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {KB_ROLE_OPTIONS.map((role) => (
                <label key={role.value} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox checked={targetRoles.includes(role.value)} onCheckedChange={() => toggleRole(role.value)} />
                  <span>{role.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Body editor + live preview */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <Label>Body (Markdown)</Label>
              <div>
                <input
                  type="file"
                  accept={FILE_ACCEPT}
                  id="kb-image-input"
                  className="hidden"
                  onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploading}
                  onClick={() => document.getElementById("kb-image-input")?.click()}
                >
                  {uploading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Paperclip className="w-4 h-4 mr-1" />}
                  Insert image or file
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <Textarea
                ref={bodyRef}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onDrop={(e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); }}
                onDragOver={(e) => e.preventDefault()}
                rows={22}
                className="font-mono text-xs"
                placeholder="Write the article in Markdown. Drag an image or file here or use Insert image or file."
              />
              <div className="border border-border rounded-md p-4 overflow-y-auto max-h-[32rem] bg-background">
                <p className="text-[0.65rem] uppercase tracking-wide text-muted-foreground mb-2">Live preview</p>
                <MarkdownView>{body}</MarkdownView>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            {isEdit ? "Save changes" : "Create article"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

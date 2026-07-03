import React, { useState, useRef, useEffect } from "react";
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
import { Loader2, ImagePlus } from "lucide-react";
import { uploadKbImage } from "@/lib/supabaseStorageClient";
import { KB_ROLE_OPTIONS, slugifyTitle, SOP_TEMPLATE } from "@/lib/kbRoles";
import MarkdownView from "@/components/teamhub/MarkdownView";

const STATUS_OPTIONS = ["draft", "published", "archived"];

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
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Reset the form each time the dialog opens (either to the edited article's
  // values, or to sensible new-article defaults with the SOP scaffold).
  useEffect(() => {
    if (!open) return;
    if (article) {
      setTitle(article.title || "");
      setCategoryId(article.category_id || "");
      setStatus(article.status || "published");
      setPinned(!!article.pinned);
      setRequiresAck(article.requires_acknowledgment !== false);
      setTargetRoles(Array.isArray(article.target_roles) ? article.target_roles : []);
      setBody(article.body_markdown || "");
    } else {
      setTitle("");
      setCategoryId(categories?.[0]?.id || "");
      setStatus("published");
      setPinned(false);
      setRequiresAck(true);
      setTargetRoles([]);
      setBody(SOP_TEMPLATE);
    }
  }, [open, article, categories]);

  const toggleRole = (value) => {
    setTargetRoles((prev) => (prev.includes(value) ? prev.filter((r) => r !== value) : [...prev, value]));
  };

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

  const handleImageFiles = async (files) => {
    const file = files && files[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Not an image", description: "Only image files can be uploaded here.", variant: "destructive" });
      return;
    }
    setUploading(true);
    try {
      const { url } = await uploadKbImage(file);
      insertAtCursor(`\n![${file.name.replace(/\.[^.]+$/, "")}](${url})\n`);
      toast({ title: "Image inserted" });
    } catch (err) {
      toast({ title: "Image upload failed", description: err.message, variant: "destructive" });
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
      toast({ title: "Category required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      let saved;
      if (isEdit) {
        // Editing bumps the version (drives re-acknowledgment) and stamps the
        // editor. Slug is intentionally NOT changed so existing links stay valid.
        saved = await base44.entities.KbArticle.update(article.id, {
          title: title.trim(),
          category_id: categoryId,
          status,
          pinned,
          requires_acknowledgment: requiresAck,
          target_roles: targetRoles,
          body_markdown: body,
          version: (article.version || 1) + 1,
          updated_by: userId,
          updated_at: new Date().toISOString(),
        });
        toast({ title: "Article updated", description: `Now version ${saved.version}.` });
      } else {
        const slug = await uniqueSlug(slugifyTitle(title), null);
        saved = await base44.entities.KbArticle.create({
          title: title.trim(),
          slug,
          category_id: categoryId,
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
              <Label>Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger><SelectValue placeholder="Select a category" /></SelectTrigger>
                <SelectContent>
                  {(categories || []).map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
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

          {/* Target roles */}
          <div>
            <Label>Target roles</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Leave all unchecked to prioritize this article for everyone. Checked roles see it sorted first.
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
                  accept="image/*"
                  id="kb-image-input"
                  className="hidden"
                  onChange={(e) => { handleImageFiles(e.target.files); e.target.value = ""; }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploading}
                  onClick={() => document.getElementById("kb-image-input")?.click()}
                >
                  {uploading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <ImagePlus className="w-4 h-4 mr-1" />}
                  Insert image
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <Textarea
                ref={bodyRef}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onDrop={(e) => { e.preventDefault(); handleImageFiles(e.dataTransfer.files); }}
                onDragOver={(e) => e.preventDefault()}
                rows={22}
                className="font-mono text-xs"
                placeholder="Write the article in Markdown. Drag an image here or use Insert image."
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

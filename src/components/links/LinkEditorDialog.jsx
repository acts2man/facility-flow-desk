import React, { useState, useEffect, useRef } from "react";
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
import { useToast } from "@/components/ui/use-toast";
import { Loader2 } from "lucide-react";
import { LINK_ROLE_OPTIONS, normalizeUrl, isSafeHttpUrl } from "@/lib/externalLinks";

/**
 * Create / edit dialog for an external_link row.
 *
 * Only the exec tier ever renders this — /links hides the controls for everyone
 * else, and the external_link INSERT/UPDATE policies reject them at the database
 * regardless, so a stale client cannot write.
 *
 * @param {object}  props
 * @param {boolean} props.open
 * @param {(open:boolean)=>void} props.onOpenChange
 * @param {object|null} props.link  existing link to edit, or null to create
 * @param {string[]} props.categories  categories already in use (datalist suggestions)
 * @param {string}  props.userId  current user id (created_by)
 * @param {()=>void} props.onSaved  called after a successful save
 */
export default function LinkEditorDialog({ open, onOpenChange, link, categories, userId, onSaved }) {
  const { toast } = useToast();
  const isEdit = !!link;

  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [allowedRoles, setAllowedRoles] = useState([]);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  // Seed the form ONCE per open ("__new__" for the create form), so a background
  // refetch of the links query cannot clobber fields the author is editing.
  // Same guard, and for the same reason, as ArticleEditorDialog's seededForRef.
  const seededForRef = useRef(null);

  useEffect(() => {
    if (!open) {
      seededForRef.current = null;
      return;
    }
    const key = link ? link.id : "__new__";
    if (seededForRef.current === key) return;
    seededForRef.current = key;
    if (link) {
      setTitle(link.title || "");
      setUrl(link.url || "");
      setDescription(link.description || "");
      setCategory(link.category || "");
      setAllowedRoles(Array.isArray(link.allowed_roles) ? link.allowed_roles : []);
      setIsActive(link.is_active !== false);
    } else {
      setTitle("");
      setUrl("");
      setDescription("");
      setCategory("");
      setAllowedRoles([]);
      setIsActive(true);
    }
  }, [open, link]);

  const toggleRole = (value) => {
    setAllowedRoles((prev) => (prev.includes(value) ? prev.filter((r) => r !== value) : [...prev, value]));
  };

  const handleSave = async () => {
    if (!title.trim()) {
      toast({ title: "Title required", variant: "destructive" });
      return;
    }
    const cleanUrl = normalizeUrl(url);
    if (!cleanUrl || !isSafeHttpUrl(cleanUrl)) {
      toast({
        title: "Enter a valid web address",
        description: "Links must be an http:// or https:// URL.",
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        url: cleanUrl,
        description: description.trim() || null,
        category: category.trim() || null,
        allowed_roles: allowedRoles,
        is_active: isActive,
      };
      if (isEdit) {
        // updated_at is stamped by the external_link_set_updated_at trigger.
        await base44.entities.ExternalLink.update(link.id, payload);
        toast({ title: "Link updated" });
      } else {
        await base44.entities.ExternalLink.create({ ...payload, created_by: userId || null });
        toast({ title: "Link added" });
      }
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit link" : "Add link"}</DialogTitle>
          <DialogDescription>
            Links are gated in the database: a role sees this link only if it is checked below.
            Executive Director and App Manager always see every link.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-4">
          <div>
            <Label htmlFor="link-title">Title</Label>
            <Input
              id="link-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Caregiver Shift Coverage Sheet"
            />
          </div>

          <div>
            <Label htmlFor="link-url">URL</Label>
            <Input
              id="link-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/…"
            />
          </div>

          <div>
            <Label htmlFor="link-category">Category</Label>
            <Input
              id="link-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              list="link-category-suggestions"
              placeholder="e.g. Scheduling — groups the cards on the page"
            />
            <datalist id="link-category-suggestions">
              {(categories || []).map((c) => <option key={c} value={c} />)}
            </datalist>
          </div>

          <div>
            <Label htmlFor="link-description">Description</Label>
            <Textarea
              id="link-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder="What this sheet is for, and who keeps it up to date."
            />
          </div>

          <div className="flex items-center gap-2">
            <Switch id="link-active" checked={isActive} onCheckedChange={setIsActive} />
            <Label htmlFor="link-active" className="cursor-pointer">Active</Label>
            <span className="text-xs text-muted-foreground">
              Turning this off hides the link from everyone except the exec tier.
            </span>
          </div>

          <div>
            <Label>Who can see this link</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Check every role that should see it. Leaving all of them unchecked means only
              Executive Director and App Manager can see it.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {LINK_ROLE_OPTIONS.map((role) => (
                <label key={role.value} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={allowedRoles.includes(role.value)}
                    onCheckedChange={() => toggleRole(role.value)}
                  />
                  <span>{role.label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            {isEdit ? "Save changes" : "Add link"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

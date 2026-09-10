import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, Trash2 } from "lucide-react";
import { KB_ROLE_OPTIONS } from "@/lib/kbRoles";

/**
 * Admin dialog for Team Hub categories and boxes.
 *
 *  • mode "edit"   — "Category access" for an existing top-level category or box.
 *                    Edits name, description, and visible_roles ONLY. A box (one
 *                    with a parent) can also be deleted here, but only when it
 *                    holds no articles.
 *  • mode "create" — "Add box" — creates a child category (parent_id set) under
 *                    the given parent with name, description, and access roles.
 *
 * @param {object}  props
 * @param {boolean} props.open
 * @param {(open:boolean)=>void} props.onOpenChange
 * @param {"edit"|"create"} props.mode
 * @param {object|null} props.category      the category being edited (edit mode)
 * @param {string|null} props.parentId      parent category id (create mode)
 * @param {number} props.nextSortOrder      sort_order to assign a newly created box
 * @param {number} props.articleCount       # of articles in this box (edit mode, gates delete)
 * @param {(saved:object|null)=>void} props.onSaved  called after save/delete
 */
export default function CategoryDialog({
  open, onOpenChange, mode, category, parentId, nextSortOrder = 0, articleCount = 0, onSaved,
}) {
  const { toast } = useToast();
  const isEdit = mode === "edit";
  const isBox = isEdit ? !!category?.parent_id : true; // create mode always makes a box

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibleRoles, setVisibleRoles] = useState([]);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);

  // Seed the fields whenever the dialog opens (to the edited row's values, or to
  // empty for a new box).
  useEffect(() => {
    if (!open) return;
    if (isEdit && category) {
      setName(category.name || "");
      setDescription(category.description || "");
      setVisibleRoles(Array.isArray(category.visible_roles) ? category.visible_roles : []);
    } else {
      setName("");
      setDescription("");
      setVisibleRoles([]);
    }
  }, [open, isEdit, category]);

  const toggleRole = (value) => {
    setVisibleRoles((prev) => (prev.includes(value) ? prev.filter((r) => r !== value) : [...prev, value]));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast({ title: "Name required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      let saved;
      if (isEdit) {
        // Save updates ONLY name, description, and visible_roles.
        saved = await base44.entities.KbCategory.update(category.id, {
          name: name.trim(),
          description: description.trim() || null,
          visible_roles: visibleRoles,
        });
        toast({ title: "Category updated" });
      } else {
        saved = await base44.entities.KbCategory.create({
          name: name.trim(),
          description: description.trim() || null,
          visible_roles: visibleRoles,
          parent_id: parentId,
          sort_order: nextSortOrder,
        });
        toast({ title: "Box created" });
      }
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!category) return;
    setBusy(true);
    try {
      await base44.entities.KbCategory.delete(category.id);
      toast({ title: "Box deleted" });
      onSaved?.(null);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Could not delete box", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Category access" : "Add box"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Rename this category, edit its description, and control who can see it."
              : "Create a box under this category and control who can see it."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-4">
          <div>
            <Label htmlFor="kb-cat-name">Name</Label>
            <Input
              id="kb-cat-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Accountant"
            />
          </div>
          <div>
            <Label htmlFor="kb-cat-desc">Description</Label>
            <Textarea
              id="kb-cat-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="A short line describing what this holds."
            />
          </div>

          <div>
            <Label>Who can see it</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Leave all unchecked and everyone can see it. Check roles to limit it to those roles.
              Executives and the Home Director always see everything.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {KB_ROLE_OPTIONS.map((role) => (
                <label key={role.value} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={visibleRoles.includes(role.value)}
                    onCheckedChange={() => toggleRole(role.value)}
                  />
                  <span>{role.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Delete — boxes only, and only when empty. */}
          {isEdit && isBox && (
            <div className="border-t border-border pt-4">
              {articleCount > 0 ? (
                <p className="text-xs text-muted-foreground">
                  This box has {articleCount} article{articleCount === 1 ? "" : "s"}. Move or delete its articles first.
                </p>
              ) : (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" size="sm" disabled={busy}>
                      <Trash2 className="w-4 h-4 mr-1" /> Delete box
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this box?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This removes the box. It has no articles, so nothing is lost. This cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={handleDelete}
                        disabled={busy}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      >
                        Delete
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            {isEdit ? "Save changes" : "Create box"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

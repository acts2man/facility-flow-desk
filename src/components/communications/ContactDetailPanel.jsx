import React from "react";
import { Mail, Phone, Building2, Briefcase, Tag, FileText, Pencil, Trash2, MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";

function Row({ icon: Icon, label, value }) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2.5 py-2">
      <Icon className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-sm text-foreground break-all">{value}</p>
      </div>
    </div>
  );
}

const AVATAR_COLORS = [
  "bg-blue-500","bg-green-500","bg-purple-500","bg-amber-500",
  "bg-rose-500","bg-cyan-500","bg-indigo-500","bg-teal-500"
];
function avatarColor(id = "") {
  let n = 0; for (const c of id) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

export default function ContactDetailPanel({ contact, onEdit, onDelete, onViewConversations }) {
  const fullName = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Unknown";
  const initials = ((contact.first_name?.[0] || "") + (contact.last_name?.[0] || "")).toUpperCase() || "?";

  return (
    <div className="flex flex-col h-full">
      {/* Avatar + name */}
      <div className="px-4 py-5 text-center border-b border-border">
        <div className={`w-14 h-14 rounded-full ${avatarColor(contact.id)} text-white text-lg font-bold flex items-center justify-center mx-auto mb-3`}>
          {initials}
        </div>
        <p className="font-semibold text-foreground text-base">{fullName}</p>
        {contact.title && <p className="text-xs text-muted-foreground mt-0.5">{contact.title}</p>}
        {contact.company && <p className="text-xs text-muted-foreground">{contact.company}</p>}
      </div>

      {/* Details */}
      <div className="px-4 py-3 flex-1 space-y-0 divide-y divide-border/50">
        <Row icon={Mail} label="Email" value={contact.email} />
        <Row icon={Phone} label="Phone" value={contact.phone} />
        <Row icon={Building2} label="Company" value={contact.company} />
        <Row icon={Briefcase} label="Title" value={contact.title} />

        {(contact.tags || []).length > 0 && (
          <div className="flex items-start gap-2.5 py-2">
            <Tag className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground mb-1">Tags</p>
              <div className="flex flex-wrap gap-1">
                {contact.tags.map(t => (
                  <Badge key={t} variant="secondary" className="text-xs px-1.5 py-0">{t}</Badge>
                ))}
              </div>
            </div>
          </div>
        )}

        {contact.notes && (
          <div className="flex items-start gap-2.5 py-2">
            <FileText className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground mb-1">Notes</p>
              <p className="text-sm text-foreground whitespace-pre-wrap">{contact.notes}</p>
            </div>
          </div>
        )}

        {contact.created_date && (
          <div className="py-2">
            <p className="text-xs text-muted-foreground">Created {format(new Date(contact.created_date), "MMM d, yyyy")}</p>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="px-4 py-3 border-t border-border flex flex-col gap-2">
        {onViewConversations && (contact.thread_ids?.length > 0) && (
          <Button size="sm" onClick={onViewConversations} className="w-full gap-1.5">
            <MessageSquare className="w-3.5 h-3.5" />
            View Conversations ({contact.thread_ids.length})
          </Button>
        )}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onEdit} className="flex-1 gap-1.5">
            <Pencil className="w-3.5 h-3.5" /> Edit
          </Button>
          <Button variant="outline" size="sm" onClick={onDelete} className="text-destructive hover:text-destructive border-destructive/30 hover:border-destructive">
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { Phone, Mail, Tag, X, ChevronDown, ChevronRight, User, MessageSquare, Calendar, CheckCircle, AtSign, Link, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";
import { residentSearchText } from "@/lib/residentName";

const STATUSES = [
  { value: "new_lead",  label: "New Lead",  color: "bg-blue-100 text-blue-700 border-blue-200" },
  { value: "active",    label: "Active",    color: "bg-emerald-100 text-emerald-700 border-emerald-200" },
  { value: "waiting",   label: "Waiting",   color: "bg-amber-100 text-amber-700 border-amber-200" },
  { value: "closed",    label: "Closed",    color: "bg-gray-100 text-gray-500 border-gray-200" },
];

const MOCK_USERS = [
  { id: "u1", name: "Sarah M." },
  { id: "u2", name: "James R." },
  { id: "u3", name: "Linda K." },
  { id: "u4", name: "Unassigned" },
];

const TAG_SUGGESTIONS = ["Family", "Primary Contact", "Caseworker", "Power of Attorney", "Billing", "Medical", "Urgent"];

const ACTIVITY_ICONS = {
  sms: { Icon: MessageSquare, color: "text-blue-500 bg-blue-50" },
  email: { Icon: Mail, color: "text-amber-500 bg-amber-50" },
  appointment: { Icon: Calendar, color: "text-purple-500 bg-purple-50" },
  resolved: { Icon: CheckCircle, color: "text-emerald-500 bg-emerald-50" },
  note: { Icon: AtSign, color: "text-yellow-600 bg-yellow-50" },
};

function Section({ title, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-border">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide hover:text-foreground transition-colors"
      >
        {title}
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && <div className="px-4 pb-4">{children}</div>}
    </div>
  );
}

export default function ContactSidebar({ conversation, onUpdateContact }) {
  const contact = conversation?.contact;
  const messages = conversation?.messages || [];

  const [tags, setTags] = useState(contact?.tags || []);
  const [tagInput, setTagInput] = useState("");
  const [showTagSuggestions, setShowTagSuggestions] = useState(false);
  const [assignedUser, setAssignedUser] = useState(MOCK_USERS[0]);
  const [showAssignDropdown, setShowAssignDropdown] = useState(false);
  const [status, setStatus] = useState("new_lead");
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);

  // Linked record state
  const [linkedType, setLinkedType] = useState(null); // 'resident' | 'lead' | null
  const [linkedRecord, setLinkedRecord] = useState(null);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkResults, setLinkResults] = useState([]);
  const [linkSearching, setLinkSearching] = useState(false);
  const [showLinkSearch, setShowLinkSearch] = useState(false);

  useEffect(() => {
    if (!linkSearch.trim() || !linkedType) { setLinkResults([]); return; }
    const timer = setTimeout(async () => {
      setLinkSearching(true);
      const q = linkSearch.toLowerCase();
      if (linkedType === "resident") {
        const results = await base44.entities.Resident.list("-created_date", 200);
        setLinkResults(results.filter(r =>
          residentSearchText(r).includes(q)
        ).slice(0, 6));
      } else {
        const results = await base44.entities.Lead.list("-created_date", 200);
        setLinkResults(results.filter(r =>
          residentSearchText(r).includes(q)
        ).slice(0, 6));
      }
      setLinkSearching(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [linkSearch, linkedType]);

  if (!contact) return null;

  function addTag(tag) {
    const t = tag.trim();
    if (t && !tags.includes(t)) setTags(prev => [...prev, t]);
    setTagInput("");
    setShowTagSuggestions(false);
  }

  function removeTag(tag) {
    setTags(prev => prev.filter(t => t !== tag));
  }

  function handleTagKeyDown(e) {
    if (e.key === "Enter" && tagInput.trim()) { e.preventDefault(); addTag(tagInput); }
    if (e.key === "Escape") { setShowTagSuggestions(false); setTagInput(""); }
  }

  // Build activity from messages
  const activity = [...messages]
    .map(m => ({
      id: m.id,
      type: m.type,
      at: new Date(m.sent_at || m.created_date),
      label: m.type === "note"
        ? "Internal note added"
        : m.direction === "inbound"
          ? `${m.type.toUpperCase()} received`
          : `${m.type.toUpperCase()} sent`,
    }))
    .filter(m => !isNaN(m.at))
    .sort((a, b) => b.at - a.at);

  const filteredSuggestions = TAG_SUGGESTIONS.filter(
    s => !tags.includes(s) && s.toLowerCase().includes(tagInput.toLowerCase())
  );

  return (
    <div className="flex flex-col overflow-y-auto h-full">

      {/* ── Status Label ── */}
      <div className="px-4 py-3 border-b border-border">
        <div className="relative">
          <button
            onClick={() => setShowStatusDropdown(v => !v)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${STATUSES.find(s => s.value === status)?.color}`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />
            {STATUSES.find(s => s.value === status)?.label}
            <ChevronDown className="w-3 h-3 ml-0.5 opacity-70" />
          </button>
          {showStatusDropdown && (
            <div className="absolute top-full mt-1 left-0 z-30 bg-popover border border-border rounded-lg shadow-md overflow-hidden min-w-[140px]">
              {STATUSES.map(s => (
                <button
                  key={s.value}
                  onClick={() => { setStatus(s.value); setShowStatusDropdown(false); }}
                  className={`w-full text-left flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors hover:bg-muted ${s.value === status ? "bg-muted/60" : ""}`}
                >
                  <span className={`w-2 h-2 rounded-full border ${s.color}`} />
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Contact Info ── */}
      <Section title="Contact Info">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-primary/10 text-primary font-bold flex items-center justify-center text-base shrink-0">
            {contact.name.split(" ").map(n => n[0]).join("").slice(0, 2)}
          </div>
          <div>
            <p className="text-sm font-semibold leading-tight">{contact.name}</p>
          </div>
        </div>
        <div className="space-y-2">
          {contact.phone && (
            <a
              href={`tel:${contact.phone}`}
              className="flex items-center gap-2.5 text-sm text-foreground hover:text-primary transition-colors group"
            >
              <span className="w-7 h-7 rounded-md bg-blue-50 text-blue-500 flex items-center justify-center shrink-0 group-hover:bg-blue-100 transition-colors">
                <Phone className="w-3.5 h-3.5" />
              </span>
              {contact.phone}
            </a>
          )}
          {contact.email && (
            <a
              href={`mailto:${contact.email}`}
              className="flex items-center gap-2.5 text-sm text-foreground hover:text-primary transition-colors group"
            >
              <span className="w-7 h-7 rounded-md bg-amber-50 text-amber-500 flex items-center justify-center shrink-0 group-hover:bg-amber-100 transition-colors">
                <Mail className="w-3.5 h-3.5" />
              </span>
              <span className="truncate">{contact.email}</span>
            </a>
          )}
        </div>
      </Section>

      {/* ── Tags ── */}
      <Section title="Tags">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {tags.map(t => (
            <span
              key={t}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs font-medium"
            >
              {t}
              <button onClick={() => removeTag(t)} className="hover:text-destructive transition-colors ml-0.5">
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="relative">
          <div className="flex items-center gap-1.5 border border-border rounded-md px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-ring bg-background">
            <Tag className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <input
              value={tagInput}
              onChange={e => { setTagInput(e.target.value); setShowTagSuggestions(true); }}
              onKeyDown={handleTagKeyDown}
              onFocus={() => setShowTagSuggestions(true)}
              onBlur={() => setTimeout(() => setShowTagSuggestions(false), 150)}
              placeholder="Add tag…"
              className="text-xs flex-1 outline-none bg-transparent placeholder:text-muted-foreground"
            />
          </div>
          {showTagSuggestions && filteredSuggestions.length > 0 && (
            <div className="absolute top-full mt-1 left-0 right-0 z-20 bg-popover border border-border rounded-md shadow-md overflow-hidden">
              {filteredSuggestions.map(s => (
                <button
                  key={s}
                  onMouseDown={() => addTag(s)}
                  className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted transition-colors"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
      </Section>

      {/* ── Assignment ── */}
      <Section title="Assignment">
        <div className="relative">
          <button
            onClick={() => setShowAssignDropdown(v => !v)}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-border hover:bg-muted/50 transition-colors text-sm"
          >
            <span className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <User className="w-3.5 h-3.5" />
            </span>
            <span className="flex-1 text-left font-medium">{assignedUser.name}</span>
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
          {showAssignDropdown && (
            <div className="absolute top-full mt-1 left-0 right-0 z-20 bg-popover border border-border rounded-md shadow-md overflow-hidden">
              {MOCK_USERS.map(u => (
                <button
                  key={u.id}
                  onClick={() => { setAssignedUser(u); setShowAssignDropdown(false); }}
                  className={`w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors ${u.id === assignedUser.id ? "bg-primary/5 text-primary font-medium" : ""}`}
                >
                  <User className="w-3.5 h-3.5 shrink-0" />
                  {u.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </Section>

      {/* ── Linked Record ── */}
      <Section title="Linked Record">
        {linkedRecord ? (
          <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-primary/5 border border-primary/20">
            <div>
              <p className="text-xs font-semibold text-foreground">
                {linkedRecord.first_name} {linkedRecord.last_name}
              </p>
              <p className="text-xs text-muted-foreground capitalize">{linkedType}</p>
            </div>
            <div className="flex items-center gap-1">
              <a
                href={linkedType === "resident" ? `/residents/${linkedRecord.id}` : `/leads/${linkedRecord.id}`}
                target="_blank"
                rel="noreferrer"
                className="p-1.5 rounded hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <button onClick={() => { setLinkedRecord(null); setLinkedType(null); }} className="p-1.5 rounded hover:bg-muted transition-colors text-muted-foreground hover:text-destructive">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <div>
            {!showLinkSearch ? (
              <div className="flex gap-2">
                <button onClick={() => { setLinkedType("resident"); setShowLinkSearch(true); }}
                  className="flex-1 py-1.5 rounded border border-dashed border-border text-xs text-muted-foreground hover:border-primary hover:text-primary transition-colors">
                  + Resident
                </button>
                <button onClick={() => { setLinkedType("lead"); setShowLinkSearch(true); }}
                  className="flex-1 py-1.5 rounded border border-dashed border-border text-xs text-muted-foreground hover:border-primary hover:text-primary transition-colors">
                  + Lead
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="text-xs text-muted-foreground">Search {linkedType}s:</span>
                  <button onClick={() => { setShowLinkSearch(false); setLinkSearch(""); setLinkResults([]); }} className="ml-auto text-xs text-muted-foreground hover:text-foreground">
                    <X className="w-3 h-3" />
                  </button>
                </div>
                <input
                  autoFocus
                  value={linkSearch}
                  onChange={e => setLinkSearch(e.target.value)}
                  placeholder={`Search by name…`}
                  className="w-full px-2.5 py-1.5 text-xs border border-border rounded-md outline-none focus:ring-1 focus:ring-ring bg-background"
                />
                {linkSearching && <p className="text-xs text-muted-foreground mt-1">Searching…</p>}
                {linkResults.length > 0 && (
                  <div className="mt-1 border border-border rounded-md overflow-hidden">
                    {linkResults.map(r => (
                      <button
                        key={r.id}
                        onClick={() => { setLinkedRecord(r); setShowLinkSearch(false); setLinkSearch(""); setLinkResults([]); }}
                        className="w-full text-left px-2.5 py-1.5 text-xs hover:bg-muted transition-colors border-b border-border last:border-0"
                      >
                        {r.first_name} {r.last_name}
                        {r.status && <span className="ml-1 text-muted-foreground">· {r.status.replace(/_/g, " ")}</span>}
                      </button>
                    ))}
                  </div>
                )}
                {!linkSearching && linkSearch.trim() && linkResults.length === 0 && (
                  <p className="text-xs text-muted-foreground mt-1">No results found</p>
                )}
              </div>
            )}
          </div>
        )}
      </Section>

      {/* ── Activity Timeline ── */}
      <Section title="Activity Timeline">
        {activity.length === 0 ? (
          <p className="text-xs text-muted-foreground">No activity yet.</p>
        ) : (
          <div className="relative">
            {/* vertical line */}
            <div className="absolute left-3.5 top-2 bottom-2 w-px bg-border" />
            <div className="space-y-3">
              {activity.map((item, i) => {
                const cfg = ACTIVITY_ICONS[item.type] || ACTIVITY_ICONS.sms;
                return (
                  <div key={item.id} className="flex items-start gap-3 relative">
                    <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 z-10 border-2 border-background ${cfg.color}`}>
                      <cfg.Icon className="w-3 h-3" />
                    </span>
                    <div className="pt-0.5">
                      <p className="text-xs font-medium text-foreground leading-snug">{item.label}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{format(item.at, "MMM d, h:mm a")}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
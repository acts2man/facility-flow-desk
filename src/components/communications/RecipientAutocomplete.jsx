import React, { useState, useMemo, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { User as UserIcon, Mail, Briefcase, Heart, CreditCard, History } from "lucide-react";
import { makeUserVisibility } from "@/lib/userVisibility";
import {
  currentToken, replaceCurrentToken, mergeSuggestions, serverRowToCandidate,
  SERVER_SUGGEST_MIN_CHARS,
} from "@/lib/emailRecipients";
import { fetchRecipientSuggestions } from "@/lib/emailRecipientsApi";

/**
 * Recipient autocomplete for the To / CC / BCC fields (Compose and Reply).
 *
 * Suggestions, best first:
 *   1. public.email_recipient_suggestions(): addresses from past emails in
 *      threads this user can open (the database applies the inbox access
 *      rules) plus saved contacts, ranked by typed-prefix match, then recent
 *      and frequent use. Asked from SERVER_SUGGEST_MIN_CHARS typed characters.
 *   2. The browser-side directories: team members' inbox addresses,
 *      CommunicationContact, ResidentContact and BillingContact (unchanged).
 * Free-form input is always allowed.
 *
 * With `multiple`, the field holds comma-separated addresses: suggestions are
 * for the address being typed (after the last comma) and a pick replaces only
 * that part.
 *
 * Props:
 *   value         — current email string
 *   onChange      — (email: string, matched: object|null) => void
 *                   `matched` is the raw record (with id/source) when a
 *                   suggestion was selected, null when the user typed.
 *   onBlur        — optional, fires on blur
 *   inputStyle    — passed to the underlying input
 *   onPick        — optional (candidate) => void, fires when a suggestion is chosen
 *   multiple      — comma-separated list field (CC / BCC / Reply To)
 *   placeholder
 *   autoFocus
 */
export default function RecipientAutocomplete({
  value,
  onChange,
  onBlur,
  inputStyle,
  placeholder = "recipient@example.com",
  autoFocus = false,
  onPick,
  multiple = false,
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapperRef = useRef(null);

  // The address currently being typed (whole value for a single field).
  const token = multiple ? currentToken(value).token : (value || "").trim();
  const q = token.toLowerCase();

  // Server suggestions, debounced so a burst of keystrokes is one request.
  const [debouncedQ, setDebouncedQ] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data: serverRows = [] } = useQuery({
    queryKey: ["email-recipient-suggestions", debouncedQ],
    queryFn: () => fetchRecipientSuggestions(debouncedQ, 8).catch(() => []),
    enabled: open && debouncedQ.length >= SERVER_SUGGEST_MIN_CHARS,
    staleTime: 60 * 1000,
  });

  // Pull all four directories. They're cached for the whole session and
  // reused by the resolver elsewhere — no extra round trips.
  const { data: users = [] } = useQuery({
    queryKey: ["resolution-users-all"],
    queryFn: () => base44.entities.User.list("-created_date", 200).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: commContacts = [] } = useQuery({
    queryKey: ["resolution-comm-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: residentContacts = [] } = useQuery({
    queryKey: ["resolution-resident-contacts"],
    queryFn: () => base44.entities.ResidentContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: billingContacts = [] } = useQuery({
    queryKey: ["resolution-billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  // functional_assignment rows → case-insensitive role join used to hide system
  // users (app_manager / it_department) from the recipient suggestions.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const vis = useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);

  // Flat candidate list with a uniform shape, deduped by lowercased email.
  const candidates = useMemo(() => {
    const out = [];
    const seen = new Set();
    function add(rec) {
      if (!rec.email) return;
      const k = rec.email.toLowerCase().trim();
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(rec);
    }
    for (const u of users) {
      // System users (app builder / IT) are infrastructure identities — never
      // surface them as email recipients in operator-facing UI.
      if (vis.isSystemUser(u)) continue;
      const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email;
      // Only show inbox_email for team members if they have one; otherwise skip them
      // (we don't want to expose personal login emails in the To field)
      if (u.inbox_email && u.inbox_email !== u.email) {
        add({
          source: "user",
          id: u.id,
          name,
          email: u.inbox_email,
          secondary: null,
          sublabel: "Team Member",
        });
      }
    }
    for (const c of commContacts) {
      const n = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email;
      add({
        source: "communication_contact",
        id: c.id,
        name: n,
        email: c.email,
        secondary: c.company || null,
        sublabel: "Contact",
      });
    }
    for (const c of residentContacts) {
      add({
        source: "resident_contact",
        id: c.id,
        name: c.name || c.email,
        email: c.email,
        secondary: c.relationship || null,
        sublabel: "Resident Contact",
      });
    }
    for (const c of billingContacts) {
      add({
        source: "billing_contact",
        id: c.id,
        name: c.name || c.email,
        email: c.email,
        secondary: null,
        sublabel: "Billing Contact",
      });
    }
    return out;
  }, [users, commContacts, residentContacts, billingContacts, vis]);

  const matches = useMemo(() => {
    if (!q) return [];
    const out = candidates.filter(
      c =>
        c.email.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.secondary || "").toLowerCase().includes(q),
    );
    // Prefer exact matches first.
    out.sort((a, b) => {
      const ae = a.email.toLowerCase() === q ? 0 : 1;
      const be = b.email.toLowerCase() === q ? 0 : 1;
      if (ae !== be) return ae - be;
      const an = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bn = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return an - bn;
    });
    // Server rows are only used while they answer what is typed now.
    const fromServer = debouncedQ === q && q.length >= SERVER_SUGGEST_MIN_CHARS
      ? serverRows.map(serverRowToCandidate)
      : [];
    return mergeSuggestions(fromServer, out, 8);
  }, [q, debouncedQ, serverRows, candidates]);

  // Close on outside click.
  useEffect(() => {
    function handle(e) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  // The list is drawn with position: fixed under the input so a parent with
  // overflow: hidden (the reply composer) can't clip it.
  const [anchor, setAnchor] = useState(null);
  const showList = open && matches.length > 0;
  useEffect(() => {
    if (!showList) return undefined;
    function place() {
      const r = wrapperRef.current?.getBoundingClientRect();
      if (r) setAnchor({ top: r.bottom + 4, left: r.left, width: r.width });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [showList, value]);

  // Reset highlight when matches change.
  useEffect(() => {
    setHighlight(0);
  }, [value]);

  function pick(c) {
    onChange(replaceCurrentToken(value, c.email, { multiple }), c);
    if (onPick) onPick(c);
    setOpen(false);
  }

  function handleKeyDown(e) {
    if (!open || matches.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight(h => Math.min(h + 1, matches.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight(h => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      const m = matches[highlight];
      if (m) {
        e.preventDefault();
        pick(m);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  function iconFor(source) {
    if (source === "user") return Briefcase;
    if (source === "resident_contact") return Heart;
    if (source === "billing_contact") return CreditCard;
    if (source === "history") return History;
    return UserIcon;
  }

  return (
    <div ref={wrapperRef} style={{ position: "relative", flex: 1, minWidth: 0 }}>
      <input
        autoFocus={autoFocus}
        type="text"
        value={value}
        onChange={e => {
          onChange(e.target.value, null);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => onBlur && onBlur()}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        style={inputStyle}
        autoComplete="off"
        spellCheck={false}
      />

      {showList && anchor && (
        <div
          style={{
            position: "fixed", top: anchor.top, left: anchor.left,
            width: Math.max(anchor.width, 260),
            background: "hsl(var(--background))",
            border: "1px solid hsl(var(--border))",
            borderRadius: "0.5rem",
            boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
            zIndex: 1000,
            maxHeight: "280px", overflowY: "auto",
            padding: "0.25rem",
          }}
        >
          {matches.map((m, i) => {
            const Icon = iconFor(m.source);
            const initials = m.name
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .map(p => p[0]?.toUpperCase() || "")
              .join("") || "?";
            const isHl = i === highlight;
            return (
              <button
                key={`${m.source}-${m.id}-${m.email}`}
                type="button"
                onMouseDown={e => { e.preventDefault(); pick(m); }}
                onMouseEnter={() => setHighlight(i)}
                style={{
                  display: "flex", alignItems: "center", gap: "0.625rem",
                  width: "100%", padding: "0.5rem 0.625rem",
                  borderRadius: "0.375rem",
                  background: isHl ? "hsl(var(--muted))" : "transparent",
                  border: "none", cursor: "pointer", textAlign: "left",
                }}
              >
                <div style={{
                  width: "1.75rem", height: "1.75rem", borderRadius: "9999px",
                  background: "hsl(var(--muted))",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontSize: "0.6875rem", fontWeight: "700",
                  color: "hsl(var(--foreground))", flexShrink: 0,
                }}>
                  {initials}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{
                    display: "flex", alignItems: "center", gap: "0.4rem",
                  }}>
                    <span style={{
                      fontSize: "0.8125rem", fontWeight: "600",
                      color: "hsl(var(--foreground))",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    }}>
                      {m.name}
                    </span>
                  </div>
                  <div style={{
                    display: "flex", alignItems: "center", gap: "0.4rem",
                    fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                  }}>
                    <Mail style={{ width: "0.6875rem", height: "0.6875rem", flexShrink: 0 }} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {m.email}
                    </span>
                    <span style={{ flexShrink: 0, opacity: 0.5 }}>·</span>
                    <Icon style={{ width: "0.6875rem", height: "0.6875rem", flexShrink: 0 }} />
                    <span style={{ flexShrink: 0 }}>{m.sublabel}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
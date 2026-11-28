import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserCog, Check, ChevronRight, Search, Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { displayRoleFor } from "@/lib/permissions";
import { useRoleLabelOverrides } from "@/hooks/useRoleLabelOverrides";
import SignedImage from "@/components/ui/SignedImage";

function Avatar({ user, size = 28 }) {
  const initial = (user?.first_name?.[0] || user?.email?.[0] || "?").toUpperCase();
  if (user?.profile_picture_url) {
    return (
      <SignedImage
        src={user.profile_picture_url}
        alt={user.first_name || user.email || "user"}
        style={{ width: size, height: size, borderRadius: "9999px", objectFit: "cover", flexShrink: 0 }}
      />
    );
  }
  return (
    <div
      style={{
        width: size, height: size, borderRadius: "9999px",
        background: "rgba(59,130,246,0.18)", color: "#3B82F6",
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: size <= 24 ? "0.625rem" : "0.75rem", fontWeight: 700, flexShrink: 0,
      }}
    >
      {initial}
    </div>
  );
}

function userDisplayName(u) {
  if (!u) return "";
  if (u.first_name && u.last_name) return `${u.first_name} ${u.last_name}`;
  return u.first_name || u.last_name || u.full_name || u.email || u.id;
}

export default function ViewAsPicker() {
  const { actualUser, viewAsUser, isImpersonating, canViewAs, startViewAs, stopViewAs } = useAuth();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);

  // Fetched via a backend function (rather than `entities.User.list()`)
  // because Base44's row-level security only returns rows the calling
  // platform user can see. App Managers usually have platform role "admin"
  // so the direct entity call worked for them, but Executive Directors run
  // as platform role "user" and got back only themselves — which surfaced as
  // an empty picker. The backend re-checks the same canImpersonate predicate
  // and uses asServiceRole to enumerate.
  const { data: allUsers = [], isLoading, error: loadError } = useQuery({
    queryKey: ["users-for-view-as"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listImpersonationCandidates", {});
      return res?.data?.users || [];
    },
    enabled: open && !!canViewAs,
    staleTime: 60_000,
  });

  const roleLabelOverrideFor = useRoleLabelOverrides({ enabled: open && !!canViewAs });

  // Functional role is already attached server-side. Build a lookup so the
  // existing render code can keep using roleByEmail.
  const roleByEmail = useMemo(() => {
    const m = new Map();
    for (const u of allUsers) {
      if (u?.email && u?.functional_role) m.set(u.email, u.functional_role);
    }
    return m;
  }, [allUsers]);

  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Backend already excludes the caller, but re-applying the filter here is
    // cheap insurance against any ID/email mismatch in odd cases.
    return (allUsers || [])
      .filter(u => u.id !== actualUser?.id)
      .filter(u => {
        if (!q) return true;
        const name = userDisplayName(u).toLowerCase();
        return name.includes(q) ||
               (u.email || "").toLowerCase().includes(q) ||
               (u.department || "").toLowerCase().includes(q);
      })
      .sort((a, b) => userDisplayName(a).localeCompare(userDisplayName(b)));
  }, [allUsers, actualUser?.id, search]);

  if (!canViewAs || !actualUser) return null;

  // Narrow invalidation to identity-dependent caches. A blanket
  // queryClient.invalidateQueries() previously refetched EVERY mounted query
  // simultaneously, which under load reliably tripped 429 rate-limits. The
  // identity swap only changes what identity-keyed queries (alerts, threads,
  // inbox routing, contacts) return; the unscoped entity caches don't need to
  // refetch on impersonation since the server returns the same rows and the
  // re-render against new AuthContext state handles client-side filters.
  const IDENTITY_KEY_PREFIXES = [
    "system-alerts",
    "system-alerts-full",
    "system-alerts-mobile-home",
    "finance-alerts",
    "communication-threads-all",
    "comm-threads-main",
    "comm-threads-personal",
    "comm-threads-team",
    "inbox-contacts",
    "communication-contacts",
    "comm-contact",
    "resolution-users",
    "resolution-users-all",
    "all-users-reassign",
  ];
  const invalidateIdentityScoped = () => {
    queryClient.invalidateQueries({
      predicate: (q) => {
        const head = q.queryKey?.[0];
        return typeof head === "string" && IDENTITY_KEY_PREFIXES.includes(head);
      },
    });
  };

  const handlePick = async (targetId) => {
    setError(null);
    setBusyId(targetId);
    try {
      await startViewAs(targetId);
      invalidateIdentityScoped();
      setOpen(false);
    } catch (e) {
      setError(e?.message || "Failed to start view-as session");
    } finally {
      setBusyId(null);
    }
  };

  const handleStop = async () => {
    setError(null);
    try {
      await stopViewAs();
      invalidateIdentityScoped();
      setOpen(false);
    } catch (e) {
      setError(e?.message || "Failed to exit view-as session");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={isImpersonating ? "Viewing as another user" : "View as user"}
          aria-label="View as user"
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: "1.75rem", height: "1.75rem", borderRadius: "0.375rem",
            background: isImpersonating ? "rgba(59,130,246,0.18)" : "rgba(255,255,255,0.06)",
            border: isImpersonating ? "1px solid rgba(59,130,246,0.55)" : "1px solid rgba(255,255,255,0.1)",
            color: isImpersonating ? "#60A5FA" : "rgba(255,255,255,0.7)",
            cursor: "pointer",
            boxShadow: isImpersonating ? "0 0 0 2px rgba(59,130,246,0.18)" : "none",
            transition: "all 0.15s ease",
            flexShrink: 0,
          }}
        >
          <UserCog style={{ width: "0.875rem", height: "0.875rem" }} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        style={{ width: 320, padding: 0, maxHeight: 420, display: "flex", flexDirection: "column" }}
      >
        {isImpersonating && (
          <button
            onClick={handleStop}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              gap: "0.375rem", padding: "0.5rem", margin: "0.5rem 0.5rem 0",
              background: "rgba(239,68,68,0.08)", color: "#DC2626",
              border: "1px solid rgba(239,68,68,0.25)", borderRadius: "0.375rem",
              fontSize: "0.75rem", fontWeight: 600, cursor: "pointer",
            }}
          >
            Exit View As
          </button>
        )}

        <div style={{ padding: "0.5rem 0.5rem 0.25rem", position: "relative" }}>
          <Search style={{ position: "absolute", left: "0.875rem", top: "50%", transform: "translateY(-50%)", width: "0.75rem", height: "0.75rem", color: "hsl(var(--muted-foreground))" }} />
          <input
            type="text"
            placeholder="Search users..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{
              width: "100%", padding: "0.4rem 0.5rem 0.4rem 1.75rem",
              fontSize: "0.75rem", borderRadius: "0.375rem",
              border: "1px solid hsl(var(--border))", background: "hsl(var(--background))",
              color: "hsl(var(--foreground))", outline: "none",
            }}
          />
        </div>

        <div style={{ padding: "0.5rem 0.75rem 0.25rem", fontSize: "0.625rem", fontWeight: 700, color: "hsl(var(--muted-foreground))", textTransform: "uppercase", letterSpacing: "0.05em" }}>
          My Account
        </div>
        <div style={{ padding: "0.25rem 0.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <Avatar user={actualUser} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: "0.8125rem", fontWeight: 500, color: "hsl(var(--foreground))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {userDisplayName(actualUser)}
            </div>
          </div>
          {!isImpersonating && <Check style={{ width: "0.875rem", height: "0.875rem", color: "#10B981" }} />}
        </div>

        <div style={{ padding: "0.5rem 0.75rem 0.25rem", fontSize: "0.625rem", fontWeight: 700, color: "hsl(var(--muted-foreground))", textTransform: "uppercase", letterSpacing: "0.05em", borderTop: "1px solid hsl(var(--border))", marginTop: "0.25rem" }}>
          View as User
        </div>
        <div style={{ overflowY: "auto", flex: 1, padding: "0.25rem 0.5rem 0.5rem" }}>
          {isLoading ? (
            <div style={{ display: "flex", alignItems: "center", gap: "0.375rem", padding: "0.75rem", fontSize: "0.75rem", color: "hsl(var(--muted-foreground))" }}>
              <Loader2 style={{ width: "0.875rem", height: "0.875rem", animation: "spin 0.8s linear infinite" }} />
              Loading users...
            </div>
          ) : loadError ? (
            <div style={{ padding: "0.75rem", fontSize: "0.75rem", color: "#DC2626" }}>
              Failed to load users: {loadError.message || "unknown error"}
            </div>
          ) : candidates.length === 0 ? (
            <div style={{ padding: "0.75rem", fontSize: "0.75rem", color: "hsl(var(--muted-foreground))" }}>
              No users found.
            </div>
          ) : (
            candidates.map(u => {
              const isCurrent = isImpersonating && viewAsUser?.id === u.id;
              const role = roleByEmail.get(u.email);
              // Per-user display-only label override. The candidate rows come
              // from list_impersonation_candidates(), whose fixed jsonb shape
              // has no display_role_label, so it is resolved from the shared
              // cached lookup. Display only — startViewAs still keys off u.id
              // and the impersonated session still resolves the canonical role.
              const subtitle = [displayRoleFor(role, roleLabelOverrideFor(u.id)), u.department]
                .filter(Boolean).join(" · ");
              return (
                <button
                  key={u.id}
                  onClick={() => handlePick(u.id)}
                  disabled={busyId === u.id || isCurrent}
                  style={{
                    width: "100%", display: "flex", alignItems: "center", gap: "0.5rem",
                    padding: "0.4rem 0.5rem", borderRadius: "0.375rem",
                    background: isCurrent ? "rgba(59,130,246,0.08)" : "transparent",
                    border: "none", cursor: isCurrent ? "default" : "pointer",
                    textAlign: "left", color: "hsl(var(--foreground))",
                  }}
                  onMouseEnter={e => { if (!isCurrent) e.currentTarget.style.background = "hsl(var(--muted))"; }}
                  onMouseLeave={e => { if (!isCurrent) e.currentTarget.style.background = "transparent"; }}
                >
                  <Avatar user={u} size={24} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "0.75rem", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {userDisplayName(u)}
                    </div>
                    {subtitle && (
                      <div style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textTransform: "capitalize" }}>
                        {subtitle}
                      </div>
                    )}
                  </div>
                  {busyId === u.id ? (
                    <Loader2 style={{ width: "0.75rem", height: "0.75rem", animation: "spin 0.8s linear infinite", color: "hsl(var(--muted-foreground))" }} />
                  ) : isCurrent ? (
                    <Check style={{ width: "0.75rem", height: "0.75rem", color: "#3B82F6" }} />
                  ) : (
                    <ChevronRight style={{ width: "0.75rem", height: "0.75rem", color: "hsl(var(--muted-foreground))" }} />
                  )}
                </button>
              );
            })
          )}
        </div>

        {error && (
          <div style={{ padding: "0.5rem 0.75rem", fontSize: "0.6875rem", color: "#DC2626", borderTop: "1px solid hsl(var(--border))" }}>
            {error}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

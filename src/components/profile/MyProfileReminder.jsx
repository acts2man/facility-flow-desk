// Once-a-day "your profile is missing something" reminder, mounted once in
// Layout. Uses the REAL login (a "view as" session never reminds), shows at
// most once per Pacific day and only while the database says something is
// missing, and names exactly what. Never throws into the app.
import React, { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { todayLA } from "@/lib/dateLA";
import { fetchMyProfile } from "@/lib/myProfileApi";
import { shouldRemind, markReminded, missingSentence } from "@/lib/myProfile";

export default function MyProfileReminder() {
  const { actualUser, isAuthReady, isImpersonating } = useAuth();
  const uid = actualUser?.id || null;
  const navigate = useNavigate();
  const navRef = useRef(navigate);
  navRef.current = navigate;

  const { data: profile } = useQuery({
    queryKey: ["my-profile", uid, "reminder"],
    queryFn: () => fetchMyProfile({ logView: false }),
    enabled: !!(isAuthReady && uid),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });

  useEffect(() => {
    if (!uid || !profile || isImpersonating) return undefined;
    const run = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const today = todayLA();
        if (!shouldRemind(profile, uid, today)) return;
        toast({
          title: "Please finish your profile",
          description: `Still needed: ${missingSentence(profile.missing)}.`,
          action: (
            <ToastAction onClick={() => navRef.current?.("/my-profile")} className="cursor-pointer">
              Update
            </ToastAction>
          ),
          duration: 30000,
        });
        markReminded(uid, today);
      } catch (e) {
        console.warn("my-profile reminder failed", e?.message || e);
      }
    };
    run();
    document.addEventListener("visibilitychange", run);
    return () => document.removeEventListener("visibilitychange", run);
  }, [profile, uid, isImpersonating]);

  return null;
}

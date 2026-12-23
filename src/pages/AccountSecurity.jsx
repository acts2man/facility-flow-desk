import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { Button } from "@/components/ui/button";
import { Loader2, ShieldCheck, ArrowLeft } from "lucide-react";
import MfaEnrollment from "@/components/MfaEnrollment";

// Two-factor (TOTP) setup page. Reachable at /account/security.
// Uses supabase.auth.mfa.* — no new client, no other screen changes.
export default function AccountSecurity() {
  const navigate = useNavigate();

  // "loading" | "setup" | "enabled" | "success"
  const [view, setView] = useState("loading");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [verifiedFactor, setVerifiedFactor] = useState(null);

  useEffect(() => {
    bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function bootstrap() {
    setError("");
    setView("loading");
    try {
      const { data, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) throw listErr;

      const verified = (data?.totp || []).find((f) => f.status === "verified");
      if (verified) {
        setVerifiedFactor(verified);
        setView("enabled");
        return;
      }
      setView("setup");
    } catch (e) {
      setError(e?.message || "Could not load your security settings.");
      setView("setup");
    }
  }

  async function handleRemove() {
    if (!verifiedFactor?.id) return;
    if (!window.confirm("Remove two-factor authentication from your account? You will be signed out and must set up a new code the next time you sign in.")) return;
    setWorking(true);
    setError("");
    try {
      const { error: unErr } = await supabase.auth.mfa.unenroll({
        factorId: verifiedFactor.id,
      });
      if (unErr) throw unErr;
      setVerifiedFactor(null);
      // The database refuses every signed-in request without the second step
      // (aal2), so a login with no factor cannot use the app. Sign this device
      // out; the next sign-in goes straight to setting up a new code.
      await supabase.auth.signOut({ scope: "local" });
    } catch (e) {
      setError(e?.message || "Could not remove two-factor.");
    } finally {
      setWorking(false);
    }
  }

  // ---- Styling tokens (match login brand) ----
  const goldGradient =
    "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)";
  const pageBg = "#f7f5f1";
  const ink = "#1a1405";
  const muted = "#8a8377";

  const primaryBtnStyle = {
    height: "52px",
    width: "100%",
    borderRadius: "12px",
    background: goldGradient,
    color: ink,
    fontWeight: 700,
    fontSize: "16px",
    boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
    border: "none",
    cursor: working ? "not-allowed" : "pointer",
    opacity: working ? 0.7 : 1,
  };

  return (
    <div
      className="min-h-[80vh] w-full flex items-start md:items-center justify-center px-4 py-10"
      style={{
        background: pageBg,
        fontFamily:
          "'Source Sans 3', system-ui, -apple-system, sans-serif",
      }}
    >
      <div
        className="w-full"
        style={{
          maxWidth: "440px",
          background: "#ffffff",
          borderRadius: "12px",
          border: "1px solid #ece7dc",
          boxShadow: "0 10px 40px rgba(26,20,5,0.06)",
          padding: "32px",
        }}
      >
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1 hover:underline"
          style={{
            fontSize: "13px",
            fontWeight: 600,
            color: "#A8842F",
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 0,
            marginBottom: "18px",
          }}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>

        {view === "loading" && (
          <div className="flex flex-col items-center justify-center py-10">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#C9A24B" }} />
            <p style={{ color: muted, fontSize: "14px", marginTop: "10px" }}>
              Loading security settings…
            </p>
          </div>
        )}

        {view === "enabled" && (
          <>
            <div
              className="inline-flex items-center gap-2"
              style={{ color: "#0f7a3a", fontSize: "13px", fontWeight: 700 }}
            >
              <ShieldCheck className="w-4 h-4" />
              Enabled
            </div>
            <h1
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.015em",
                lineHeight: 1.15,
                color: ink,
                marginTop: "8px",
              }}
            >
              Two-factor authentication
            </h1>
            <p style={{ color: muted, fontSize: "15px", marginTop: "10px", marginBottom: "24px" }}>
              Two-factor authentication is on for your account. You'll be asked
              for a code from your authenticator app the next time you sign in.
            </p>

            {error ? (
              <p role="alert" style={{ fontSize: "13px", color: "#b91c1c", marginBottom: "12px" }}>
                {error}
              </p>
            ) : null}

            <Button
              type="button"
              variant="outline"
              onClick={handleRemove}
              disabled={working}
              className="w-full"
              style={{ height: "48px", borderRadius: "12px", fontWeight: 600 }}
            >
              {working ? "Working…" : "Remove / reset two-factor"}
            </Button>
          </>
        )}

        {view === "setup" && (
          <>
            <h1
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.015em",
                lineHeight: 1.15,
                color: ink,
              }}
            >
              Set up two-factor authentication
            </h1>
            <p style={{ color: muted, fontSize: "15px", marginTop: "10px", marginBottom: "24px" }}>
              Scan this code with an authenticator app like Google
              Authenticator or Authy.
            </p>

            {error ? (
              <p role="alert" style={{ fontSize: "13px", color: "#b91c1c", marginBottom: "12px" }}>
                {error}
              </p>
            ) : null}

            <MfaEnrollment onEnabled={() => setView("success")} />
          </>
        )}

        {view === "success" && (
          <>
            <div
              className="inline-flex items-center gap-2"
              style={{ color: "#0f7a3a", fontSize: "13px", fontWeight: 700 }}
            >
              <ShieldCheck className="w-4 h-4" />
              Success
            </div>
            <h1
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.015em",
                lineHeight: 1.15,
                color: ink,
                marginTop: "8px",
              }}
            >
              Two-factor authentication is now enabled.
            </h1>
            <p style={{ color: muted, fontSize: "15px", marginTop: "10px", marginBottom: "24px" }}>
              You'll be asked for a code from your authenticator app the next
              time you sign in.
            </p>
            <button
              type="button"
              onClick={() => navigate("/")}
              style={primaryBtnStyle}
            >
              Return to dashboard
            </button>
          </>
        )}
      </div>
    </div>
  );
}
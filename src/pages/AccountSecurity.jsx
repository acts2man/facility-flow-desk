import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Loader2, ShieldCheck, Copy, ArrowLeft } from "lucide-react";

// Two-factor (TOTP) setup page. Reachable at /account/security.
// Uses supabase.auth.mfa.* — no new client, no other screen changes.
export default function AccountSecurity() {
  const navigate = useNavigate();

  // "loading" | "setup" | "enabled" | "success"
  const [view, setView] = useState("loading");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  // Enrollment state
  const [enrollment, setEnrollment] = useState(null); // { id, totp: { qr_code, secret } }
  const [verifiedFactor, setVerifiedFactor] = useState(null);
  const [code, setCode] = useState("");
  const [verifyError, setVerifyError] = useState("");
  const [copied, setCopied] = useState(false);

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

      // Clean up any leftover unverified factors so re-enroll doesn't 422.
      for (const f of data?.all || []) {
        if (f.factor_type === "totp" && f.status !== "verified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      await startEnrollment();
    } catch (e) {
      setError(e?.message || "Could not load your security settings.");
      setView("setup");
    }
  }

  async function startEnrollment() {
    setError("");
    setWorking(true);
    try {
      const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "SSC Authenticator",
      });
      if (enrollErr) throw enrollErr;
      setEnrollment(data);
      setView("setup");
    } catch (e) {
      setError(e?.message || "Could not start two-factor setup.");
      setView("setup");
    } finally {
      setWorking(false);
    }
  }

  async function handleVerify() {
    if (!enrollment?.id || code.length !== 6) return;
    setVerifyError("");
    setWorking(true);
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: enrollment.id,
        code,
      });
      if (verifyErr) {
        setVerifyError("That code didn't match — check your app and try again.");
        return;
      }
      setView("success");
    } catch (e) {
      setVerifyError("That code didn't match — check your app and try again.");
    } finally {
      setWorking(false);
    }
  }

  async function handleRemove() {
    if (!verifiedFactor?.id) return;
    if (!window.confirm("Remove two-factor authentication from your account?")) return;
    setWorking(true);
    setError("");
    try {
      const { error: unErr } = await supabase.auth.mfa.unenroll({
        factorId: verifiedFactor.id,
      });
      if (unErr) throw unErr;
      setVerifiedFactor(null);
      setCode("");
      setEnrollment(null);
      await bootstrap();
    } catch (e) {
      setError(e?.message || "Could not remove two-factor.");
    } finally {
      setWorking(false);
    }
  }

  function copySecret() {
    if (!enrollment?.totp?.secret) return;
    navigator.clipboard?.writeText(enrollment.totp.secret).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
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

            {!enrollment ? (
              <div className="flex flex-col items-center justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#C9A24B" }} />
                <p style={{ color: muted, fontSize: "13px", marginTop: "10px" }}>
                  Preparing your QR code…
                </p>
              </div>
            ) : (
              <>
                <div
                  className="flex items-center justify-center"
                  style={{
                    background: pageBg,
                    borderRadius: "12px",
                    padding: "16px",
                    border: "1px solid #ece7dc",
                  }}
                >
                  <img
                    src={enrollment.totp.qr_code}
                    alt="Two-factor QR code"
                    style={{ width: "200px", height: "200px" }}
                  />
                </div>

                <div style={{ marginTop: "18px" }}>
                  <p style={{ fontSize: "13px", color: muted, marginBottom: "6px" }}>
                    Can't scan? Enter this code manually:
                  </p>
                  <div
                    className="flex items-center gap-2"
                    style={{
                      background: pageBg,
                      border: "1px solid #ece7dc",
                      borderRadius: "10px",
                      padding: "10px 12px",
                    }}
                  >
                    <code
                      style={{
                        flex: 1,
                        fontFamily:
                          "'SF Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                        fontSize: "13px",
                        color: ink,
                        wordBreak: "break-all",
                      }}
                    >
                      {enrollment.totp.secret}
                    </code>
                    <button
                      type="button"
                      onClick={copySecret}
                      className="inline-flex items-center gap-1 hover:underline"
                      style={{
                        fontSize: "12px",
                        fontWeight: 700,
                        color: "#A8842F",
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      <Copy className="w-3 h-3" />
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                <div style={{ marginTop: "24px" }}>
                  <label
                    htmlFor="totp-code"
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: ink,
                      display: "block",
                      marginBottom: "8px",
                    }}
                  >
                    Enter the 6-digit code from your app
                  </label>
                  <Input
                    id="totp-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(e) =>
                      setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && code.length === 6 && !working) handleVerify();
                    }}
                    placeholder="123456"
                    className="bg-white focus-visible:ring-0"
                    style={{
                      height: "52px",
                      border: "1px solid #e3ddd2",
                      borderRadius: "12px",
                      fontSize: "20px",
                      letterSpacing: "0.4em",
                      textAlign: "center",
                      fontFamily:
                        "'SF Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                    }}
                    onFocus={(e) => {
                      e.target.style.border = "1px solid #C9A24B";
                      e.target.style.boxShadow =
                        "0 0 0 3px rgba(201,162,75,0.18)";
                    }}
                    onBlur={(e) => {
                      e.target.style.border = "1px solid #e3ddd2";
                      e.target.style.boxShadow = "none";
                    }}
                  />

                  {verifyError ? (
                    <p
                      role="alert"
                      style={{ fontSize: "13px", color: "#b91c1c", marginTop: "10px" }}
                    >
                      {verifyError}
                    </p>
                  ) : null}

                  <button
                    type="button"
                    onClick={handleVerify}
                    disabled={working || code.length !== 6}
                    style={{
                      ...primaryBtnStyle,
                      marginTop: "18px",
                      cursor:
                        working || code.length !== 6 ? "not-allowed" : "pointer",
                      opacity: working || code.length !== 6 ? 0.6 : 1,
                    }}
                  >
                    {working ? (
                      <span className="inline-flex items-center gap-2 justify-center">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Verifying…
                      </span>
                    ) : (
                      "Verify & Enable"
                    )}
                  </button>
                </div>
              </>
            )}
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
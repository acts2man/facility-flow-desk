import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Lock } from "lucide-react";
import sscLogo from "@/assets/ssc-logo.png";
import { MFA_CODE_INTRO, WRONG_CODE_MESSAGE } from "@/lib/mfaText";

// Second-factor (TOTP) verification screen. Rendered by PreAuthBoot whenever
// the current session is aal1 but the account requires aal2. Visually mirrors
// the right-hand panel of <Login/> so the transition feels like a step in the
// same flow, not a separate screen.
export default function MfaVerify({ onVerified, onCancel }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleCodeChange = (e) => {
    const next = e.target.value.replace(/\D/g, "").slice(0, 6);
    setCode(next);
    if (error) setError("");
  };

  const handleVerify = async () => {
    if (code.length !== 6 || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) throw listErr;
      const factorId = factors?.totp?.[0]?.id;
      if (!factorId) {
        setError("No authenticator factor is set up on this account.");
        return;
      }
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code,
      });
      if (verifyErr) {
        setError(WRONG_CODE_MESSAGE);
        return;
      }
      onVerified?.();
    } catch (err) {
      setError(err?.message || WRONG_CODE_MESSAGE);
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && code.length === 6 && !submitting) handleVerify();
  };

  // "Back to login" signs out THIS device only. A global sign-out (the default) also ended her other phone's and computer's sessions, so
  // backing out of the code screen on one device could knock her out on another.
  const handleBack = async () => {
    try { await supabase.auth.signOut({ scope: "local" }); } catch { /* noop */ }
    onCancel?.();
  };

  // Autofocus when component mounts.
  useEffect(() => {
    const el = document.getElementById("mfa-code");
    el?.focus();
  }, []);

  const disabled = code.length !== 6 || submitting;

  return (
    <div
      className="fixed inset-0 grid grid-cols-1 md:grid-cols-2 overflow-auto"
      style={{ fontFamily: "'Source Sans 3', system-ui, -apple-system, sans-serif" }}
    >
      {/* LEFT — brand (matches Login) */}
      <div
        className="relative flex flex-col items-center justify-center px-8 py-12 md:py-0"
        style={{
          background:
            "radial-gradient(circle at 30% 20%, rgba(201,162,75,0.10), transparent 60%), radial-gradient(circle at 70% 90%, rgba(201,162,75,0.06), transparent 60%), #000",
        }}
      >
        <img
          src={sscLogo}
          alt="Sacramento Senior Care"
          className="w-[213px] md:w-[300px] h-auto"
          style={{ filter: "drop-shadow(0 12px 40px rgba(201,162,75,0.18))" }}
        />
        <p
          className="mt-[38px] text-center uppercase"
          style={{ color: "#cfc6b3", fontSize: "18px", letterSpacing: "0.32em" }}
        >
          Operations &amp; Care Management Portal
        </p>
        <div
          className="mt-[22px] rounded-full"
          style={{
            width: "46px",
            height: "2px",
            background: "linear-gradient(90deg, #A8842F, #C9A24B, #E3C57E)",
          }}
        />
      </div>

      {/* RIGHT — code entry */}
      <div
        className="flex items-center justify-center px-6 py-12 md:p-12"
        style={{ background: "#f7f5f1" }}
      >
        <div className="w-full" style={{ maxWidth: "440px" }}>
          <h1
            style={{
              fontSize: "38px",
              fontWeight: 700,
              letterSpacing: "-0.015em",
              lineHeight: 1.1,
              color: "#1a1405",
            }}
          >
            Two-factor verification
          </h1>
          <p
            style={{
              color: "#8a8377",
              fontSize: "16px",
              marginBottom: "36px",
              marginTop: "10px",
            }}
          >
            {MFA_CODE_INTRO}
          </p>

          <div className="space-y-6">
            <div>
              <Label
                htmlFor="mfa-code"
                style={{ fontSize: "14px", fontWeight: 700, color: "#1a1405" }}
              >
                Authentication code
              </Label>
              <Input
                id="mfa-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={handleCodeChange}
                onKeyDown={handleKeyDown}
                placeholder="123456"
                maxLength={6}
                className="mt-2.5 bg-white focus-visible:ring-0"
                style={{
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "22px",
                  letterSpacing: "0.4em",
                  textAlign: "center",
                  padding: "0 18px",
                  fontVariantNumeric: "tabular-nums",
                }}
                onFocus={(e) => {
                  e.target.style.border = "1px solid #C9A24B";
                  e.target.style.boxShadow = "0 0 0 3px rgba(201,162,75,0.18)";
                }}
                onBlur={(e) => {
                  e.target.style.border = "1px solid #e3ddd2";
                  e.target.style.boxShadow = "none";
                }}
              />
            </div>

            {error ? (
              <p
                role="alert"
                style={{ fontSize: "13.5px", color: "#b91c1c", marginTop: "-12px" }}
              >
                {error}
              </p>
            ) : null}

            <button
              type="button"
              onClick={handleVerify}
              disabled={disabled}
              className="w-full transition-all"
              style={{
                height: "58px",
                borderRadius: "14px",
                marginTop: "20px",
                background:
                  "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
                color: "#1a1405",
                fontWeight: 700,
                fontSize: "17px",
                boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
                border: "none",
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled ? 0.6 : 1,
              }}
            >
              {submitting ? "Verifying…" : "Verify"}
            </button>
          </div>

          <div className="text-center" style={{ marginTop: "34px" }}>
            <button
              type="button"
              onClick={handleBack}
              className="hover:underline"
              style={{
                fontSize: "14.5px",
                fontWeight: 700,
                color: "#A8842F",
                background: "none",
                border: "none",
                cursor: "pointer",
                padding: 0,
              }}
            >
              ← Back to login
            </button>
            <div
              className="inline-flex items-center gap-1.5 mt-4"
              style={{ color: "#8a8377", fontWeight: 600, fontSize: "12px" }}
            >
              <Lock className="w-3 h-3" />
              Secure staff access
            </div>
            <div style={{ color: "#a39b8c", fontSize: "12px", marginTop: "6px" }}>
              © 2026 Sacramento Senior Care
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
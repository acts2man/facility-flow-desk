import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Loader2, Copy } from "lucide-react";

// Shared TOTP enrollment UI. Renders the QR code + manual secret + 6-digit
// verify field. Used by both /account/security (opt-in setup) and the forced
// enrollment screen in PreAuthBoot (mfa_required gate). On successful verify,
// calls onEnabled().
//
// Self-contained card body — does NOT render a page wrapper. The caller is
// responsible for the outer layout / page chrome.
export default function MfaEnrollment({ onEnabled }) {
  const [enrollment, setEnrollment] = useState(null); // { id, totp: { qr_code, secret } }
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [verifyError, setVerifyError] = useState("");
  const [working, setWorking] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setError("");
      setWorking(true);
      try {
        // Clean up any leftover unverified factors so re-enroll doesn't 422.
        const { data: list } = await supabase.auth.mfa.listFactors();
        for (const f of list?.all || []) {
          if (f.factor_type === "totp" && f.status !== "verified") {
            await supabase.auth.mfa.unenroll({ factorId: f.id });
          }
        }
        const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
          factorType: "totp",
          // Unique per attempt: two overlapping setups (reload, double mount) must not collide on the name.
          friendlyName: `SSC Authenticator ${Date.now()}`,
        });
        if (enrollErr) throw enrollErr;
        if (!cancelled) setEnrollment(data);
      } catch (e) {
        if (!cancelled) setError(e?.message || "Could not start two-factor setup.");
      } finally {
        if (!cancelled) setWorking(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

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
      onEnabled?.();
    } catch {
      setVerifyError("That code didn't match — check your app and try again.");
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

  const ink = "#1a1405";
  const muted = "#8a8377";
  const pageBg = "#f7f5f1";
  const goldGradient =
    "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)";

  if (error) {
    return (
      <p role="alert" style={{ fontSize: "13px", color: "#b91c1c" }}>
        {error}
      </p>
    );
  }

  if (!enrollment) {
    return (
      <div className="flex flex-col items-center justify-center py-8">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#C9A24B" }} />
        <p style={{ color: muted, fontSize: "13px", marginTop: "10px" }}>
          Preparing your QR code…
        </p>
      </div>
    );
  }

  const disabled = working || code.length !== 6;

  return (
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
            if (e.key === "Enter" && !disabled) handleVerify();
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
            e.target.style.boxShadow = "0 0 0 3px rgba(201,162,75,0.18)";
          }}
          onBlur={(e) => {
            e.target.style.border = "1px solid #e3ddd2";
            e.target.style.boxShadow = "none";
          }}
        />

        {verifyError ? (
          <p role="alert" style={{ fontSize: "13px", color: "#b91c1c", marginTop: "10px" }}>
            {verifyError}
          </p>
        ) : null}

        <button
          type="button"
          onClick={handleVerify}
          disabled={disabled}
          style={{
            height: "52px",
            width: "100%",
            borderRadius: "12px",
            background: goldGradient,
            color: ink,
            fontWeight: 700,
            fontSize: "16px",
            boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
            border: "none",
            marginTop: "18px",
            cursor: disabled ? "not-allowed" : "pointer",
            opacity: disabled ? 0.6 : 1,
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
  );
}
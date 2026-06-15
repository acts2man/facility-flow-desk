import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";

// Standalone "set a new password" screen reached from the recovery email.
// Supabase fires a PASSWORD_RECOVERY auth event when the user lands here via
// the recovery link; PreAuthBoot routes to this component on that event so the
// user can submit a new password before the full app loads.
export default function ResetPassword({ onDone }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  // Surface URL errors Supabase appends to the hash when the recovery link is
  // expired/invalid so the user sees something useful instead of a blank form.
  useEffect(() => {
    const hash = window.location.hash || "";
    if (hash.includes("error")) {
      const params = new URLSearchParams(hash.replace(/^#/, ""));
      const desc = params.get("error_description") || params.get("error");
      if (desc) setError(decodeURIComponent(desc.replace(/\+/g, " ")));
    }
  }, []);

  const handleSubmit = async () => {
    setError("");
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const { error: updErr } = await supabase.auth.updateUser({ password });
      if (updErr) {
        setError(updErr.message);
      } else {
        setSuccess(true);
        // Sign out so the user logs in fresh with the new password. Clean the
        // recovery hash off the URL so a refresh doesn't re-trigger recovery.
        await supabase.auth.signOut();
        window.history.replaceState(null, "", window.location.pathname);
        if (typeof onDone === "function") onDone();
      }
    } catch (e) {
      setError(e?.message || "Could not update password.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !submitting) handleSubmit();
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center px-6"
      style={{
        background: "#f7f5f1",
        fontFamily: "'Source Sans 3', system-ui, -apple-system, sans-serif",
      }}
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
          {success ? "Password updated" : "Set a new password"}
        </h1>
        <p
          style={{
            color: "#8a8377",
            fontSize: "16px",
            marginTop: "10px",
            marginBottom: "36px",
          }}
        >
          {success
            ? "Your password has been changed. You can now sign in with your new password."
            : "Enter a new password for your account."}
        </p>

        {!success && (
          <div className="space-y-6">
            <div>
              <label
                htmlFor="new-password"
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  color: "#1a1405",
                  display: "block",
                  marginBottom: "10px",
                }}
              >
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="At least 8 characters"
                style={{
                  width: "100%",
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "16px",
                  padding: "0 18px",
                  background: "#fff",
                  outline: "none",
                }}
              />
            </div>
            <div>
              <label
                htmlFor="confirm-password"
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  color: "#1a1405",
                  display: "block",
                  marginBottom: "10px",
                }}
              >
                Confirm password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Re-enter password"
                style={{
                  width: "100%",
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "16px",
                  padding: "0 18px",
                  background: "#fff",
                  outline: "none",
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
              onClick={handleSubmit}
              disabled={submitting}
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
                cursor: submitting ? "not-allowed" : "pointer",
                opacity: submitting ? 0.7 : 1,
              }}
            >
              {submitting ? "Updating…" : "Update password"}
            </button>
          </div>
        )}

        {success && (
          <button
            type="button"
            onClick={() => {
              window.location.href = "/";
            }}
            className="w-full transition-all"
            style={{
              height: "58px",
              borderRadius: "14px",
              background:
                "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
              color: "#1a1405",
              fontWeight: 700,
              fontSize: "17px",
              boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
              border: "none",
              cursor: "pointer",
            }}
          >
            Back to sign in
          </button>
        )}
      </div>
    </div>
  );
}
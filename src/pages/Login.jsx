import React, { useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { RESET_LINK_TIPS, friendlyResetRequestError } from "@/lib/passwordReset";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Lock, Eye, EyeOff } from "lucide-react";
import sscLogo from "@/assets/ssc-logo.png";

// In-app login gate. Renders whenever there is no authenticated Supabase
// session. On success we do nothing else — AuthContext's onAuthStateChange
// listener drives the rest of the bootstrap.
export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  // Toggles the right-hand panel between sign-in and forgot-password views.
  // "/?forgot=1" (the "Send a new reset link" button on an expired reset link) opens
  // the forgot-password view directly.
  const [mode, setMode] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get("forgot") === "1" ? "forgot" : "signin";
    } catch {
      return "signin";
    }
  }); // "signin" | "forgot"
  const [resetEmail, setResetEmail] = useState("");
  const [resetSent, setResetSent] = useState(false);

  const handleSignIn = async () => {
    setError("");
    setSubmitting(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setError(signInError.message);
      }
      // On success: no-op. onAuthStateChange (SIGNED_IN) runs the bootstrap.
    } catch (err) {
      setError(err?.message || "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Allow Enter-to-submit without a real <form> (which would reload the page).
  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !submitting) {
      handleSignIn();
    }
  };

  const openForgot = () => {
    setError("");
    setResetSent(false);
    setResetEmail(email.trim());
    setMode("forgot");
  };

  const backToSignIn = () => {
    setError("");
    setResetSent(false);
    setMode("signin");
  };

  const handleSendReset = async () => {
    setError("");
    if (!resetEmail.trim()) {
      setError("Please enter your email address.");
      return;
    }
    setSubmitting(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        resetEmail.trim(),
        { redirectTo: window.location.origin }
      );
      if (resetError) setError(friendlyResetRequestError(resetError));
      else setResetSent(true);
    } catch (err) {
      setError(friendlyResetRequestError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetKeyDown = (e) => {
    if (e.key === "Enter" && !submitting) handleSendReset();
  };

  return (
    <div
      className="fixed inset-0 grid grid-cols-1 md:grid-cols-2 overflow-auto"
      style={{ fontFamily: "'Source Sans 3', system-ui, -apple-system, sans-serif" }}
    >
      {/* LEFT — brand */}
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
          style={{
            color: "#cfc6b3",
            fontSize: "18px",
            letterSpacing: "0.32em",
          }}
        >
          Operations &amp; Care Management Portal
        </p>
        <div
          className="mt-[22px] rounded-full"
          style={{
            width: "46px",
            height: "2px",
            background:
              "linear-gradient(90deg, #A8842F, #C9A24B, #E3C57E)",
          }}
        />
      </div>

      {/* RIGHT — form */}
      <div
        className="flex items-center justify-center px-6 py-12 md:p-12"
        style={{ background: "#f7f5f1" }}
      >
        <div className="w-full" style={{ maxWidth: "440px" }}>
        {mode === "signin" ? (
        <>
          <h1
            style={{
              fontSize: "38px",
              fontWeight: 700,
              letterSpacing: "-0.015em",
              lineHeight: 1.1,
              color: "#1a1405",
            }}
          >
            Welcome back
          </h1>
          <p
            style={{
              color: "#8a8377",
              fontSize: "16px",
              marginBottom: "36px",
              marginTop: "10px",
            }}
          >
            Sign in to access your dashboard.
          </p>

          <div className="space-y-6">
            <div>
              <Label
                htmlFor="login-email"
                style={{ fontSize: "14px", fontWeight: 700, color: "#1a1405" }}
              >
                Email address
              </Label>
              <Input
                id="login-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="you@sacseniorcare.com"
                className="mt-2.5 bg-white focus-visible:ring-0"
                style={{
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "16px",
                  padding: "0 18px",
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
            </div>

            <div>
              <Label
                htmlFor="login-password"
                style={{ fontSize: "14px", fontWeight: 700, color: "#1a1405" }}
              >
                Password
              </Label>
              <div className="relative mt-2.5">
                <Input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Enter your password"
                  className="bg-white focus-visible:ring-0"
                  style={{
                    height: "56px",
                    border: "1px solid #e3ddd2",
                    borderRadius: "14px",
                    fontSize: "16px",
                    padding: "0 70px 0 18px",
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
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-4 top-1/2 -translate-y-1/2 transition-colors"
                  style={{
                    fontSize: "14px",
                    fontWeight: 700,
                    color: "#1a1405",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = "#A8842F")}
                  onMouseLeave={(e) => (e.currentTarget.style.color = "#1a1405")}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>

            <div
              className="flex items-center justify-between"
              style={{ marginBottom: "8px", marginTop: "4px" }}
            >
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  style={{ accentColor: "#A8842F", width: 16, height: 16 }}
                />
                <span style={{ fontSize: "14.5px", color: "#4a463d" }}>
                  Remember me
                </span>
              </label>
              <button
                type="button"
              onClick={openForgot}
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
                Forgot password?
              </button>
            </div>

            {error ? (
              <p
                role="alert"
                style={{
                  fontSize: "13.5px",
                  color: error.toLowerCase().includes("sent")
                    ? "#3d3a33"
                    : "#b91c1c",
                  marginTop: "-12px",
                }}
              >
                {error}
              </p>
            ) : null}

            <button
              type="button"
              onClick={handleSignIn}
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
              onMouseEnter={(e) => {
                e.currentTarget.style.filter = "brightness(1.04)";
                e.currentTarget.style.boxShadow =
                  "0 8px 22px rgba(201,162,75,0.36)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.filter = "none";
                e.currentTarget.style.boxShadow =
                  "0 6px 18px rgba(201,162,75,0.28)";
              }}
            >
              {submitting ? "Signing in…" : "Sign In"}
            </button>
          </div>

          <div className="text-center" style={{ marginTop: "34px" }}>
            <div
              className="inline-flex items-center gap-1.5"
              style={{ color: "#8a8377", fontWeight: 600, fontSize: "12px" }}
            >
              <Lock className="w-3 h-3" />
              Secure staff access
            </div>
            <div style={{ color: "#a39b8c", fontSize: "12px", marginTop: "6px" }}>
              © 2026 Sacramento Senior Care
            </div>
            <div style={{ fontSize: "12px", marginTop: "6px" }}>
              <a
                href="/privacy"
                className="hover:underline"
                style={{ color: "#A8842F", fontWeight: 600 }}
              >
                Privacy Policy
              </a>
            </div>
          </div>
        </>
        ) : (
          <>
            <h1
              style={{
                fontSize: "38px",
                fontWeight: 700,
                letterSpacing: "-0.015em",
                lineHeight: 1.1,
                color: "#1a1405",
              }}
            >
              {resetSent ? "Check your email" : "Reset your password"}
            </h1>
            <p
              style={{
                color: "#8a8377",
                fontSize: "16px",
                marginBottom: "36px",
                marginTop: "10px",
              }}
            >
              {resetSent
                ? `We sent a password reset link to ${resetEmail}. Click the link in the email to set a new password. ${RESET_LINK_TIPS}`
                : "Enter the email address associated with your account and we'll send you a link to reset your password."}
            </p>

            {!resetSent && (
              <div className="space-y-6">
                <div>
                  <Label
                    htmlFor="reset-email"
                    style={{ fontSize: "14px", fontWeight: 700, color: "#1a1405" }}
                  >
                    Email address
                  </Label>
                  <Input
                    id="reset-email"
                    type="email"
                    autoComplete="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    onKeyDown={handleResetKeyDown}
                    placeholder="you@sacseniorcare.com"
                    className="mt-2.5 bg-white focus-visible:ring-0"
                    style={{
                      height: "56px",
                      border: "1px solid #e3ddd2",
                      borderRadius: "14px",
                      fontSize: "16px",
                      padding: "0 18px",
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
                  onClick={handleSendReset}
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
                  {submitting ? "Sending…" : "Send reset link"}
                </button>
              </div>
            )}

            <div className="text-center" style={{ marginTop: "34px" }}>
              <button
                type="button"
                onClick={backToSignIn}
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
                ← Back to sign in
              </button>
              <div style={{ color: "#a39b8c", fontSize: "12px", marginTop: "14px" }}>
                © 2026 Sacramento Senior Care
              </div>
            </div>
          </>
        )}
        </div>
      </div>
    </div>
  );
}

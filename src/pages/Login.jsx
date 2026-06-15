import React, { useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Lock, Eye, EyeOff } from "lucide-react";
import sscLogo from "@/assets/ssc-logo.png.asset.json";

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

  const handleForgotPassword = async () => {
    setError("");
    if (!email.trim()) {
      setError("Enter your email above, then click Forgot password.");
      return;
    }
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo: window.location.origin }
      );
      if (resetError) setError(resetError.message);
      else setError("Password reset email sent. Check your inbox.");
    } catch (err) {
      setError(err?.message || "Could not send reset email.");
    }
  };

  return (
    <div className="fixed inset-0 grid grid-cols-1 md:grid-cols-2 overflow-auto">
      {/* LEFT — brand */}
      <div
        className="relative flex flex-col items-center justify-center px-8 py-12 md:py-0"
        style={{
          background:
            "radial-gradient(circle at 30% 20%, rgba(201,162,75,0.10), transparent 60%), radial-gradient(circle at 70% 90%, rgba(201,162,75,0.06), transparent 60%), #000",
        }}
      >
        <img
          src={sscLogo.url}
          alt="Sacramento Senior Care"
          className="w-[213px] md:w-[300px] h-auto"
          style={{ filter: "drop-shadow(0 12px 40px rgba(201,162,75,0.18))" }}
        />
        <p
          className="mt-[38px] text-center uppercase"
          style={{
            color: "#cfc6b3",
            fontSize: "14px",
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
        <div className="w-full" style={{ maxWidth: "380px" }}>
          <h1
            style={{
              fontSize: "26px",
              fontWeight: 600,
              letterSpacing: "-0.01em",
              color: "#1a1405",
            }}
          >
            Welcome back
          </h1>
          <p
            style={{
              color: "#8a8377",
              fontSize: "14.5px",
              marginBottom: "34px",
              marginTop: "6px",
            }}
          >
            Sign in to access your dashboard.
          </p>

          <div className="space-y-5">
            <div>
              <Label
                htmlFor="login-email"
                style={{ fontSize: "13px", fontWeight: 600, color: "#3d3a33" }}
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
                className="mt-2 bg-white focus-visible:ring-0"
                style={{
                  height: "48px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "10px",
                  fontSize: "15px",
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
                style={{ fontSize: "13px", fontWeight: 600, color: "#3d3a33" }}
              >
                Password
              </Label>
              <div className="relative mt-2">
                <Input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Enter your password"
                  className="bg-white focus-visible:ring-0 pr-16"
                  style={{
                    height: "48px",
                    border: "1px solid #e3ddd2",
                    borderRadius: "10px",
                    fontSize: "15px",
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
                  className="absolute right-3 top-1/2 -translate-y-1/2 transition-colors"
                  style={{
                    fontSize: "12px",
                    fontWeight: 600,
                    color: "#8a8377",
                    letterSpacing: "0.04em",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = "#A8842F")}
                  onMouseLeave={(e) => (e.currentTarget.style.color = "#8a8377")}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <span className="inline-flex items-center gap-1">
                      <EyeOff className="w-3.5 h-3.5" /> HIDE
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Eye className="w-3.5 h-3.5" /> SHOW
                    </span>
                  )}
                </button>
              </div>
            </div>

            <div
              className="flex items-center justify-between"
              style={{ marginBottom: "28px", marginTop: "18px" }}
            >
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  style={{ accentColor: "#A8842F", width: 15, height: 15 }}
                />
                <span style={{ fontSize: "13.5px", color: "#4a463d" }}>
                  Remember me
                </span>
              </label>
              <button
                type="button"
                onClick={handleForgotPassword}
                className="hover:underline"
                style={{
                  fontSize: "13.5px",
                  fontWeight: 600,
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
                  fontSize: "13px",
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
                height: "50px",
                borderRadius: "10px",
                background:
                  "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
                color: "#1a1405",
                fontWeight: 700,
                fontSize: "15.5px",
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
          </div>
        </div>
      </div>
    </div>
  );
}

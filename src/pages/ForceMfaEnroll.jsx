import React from "react";
import { supabase } from "@/lib/supabaseClient";
import MfaEnrollment from "@/components/MfaEnrollment";
import sscLogo from "@/assets/ssc-logo.png";

// Forced TOTP enrollment screen. Rendered by PreAuthBoot when the user has a
// session and no verified factor (every login; the database requires aal2 since
// migration 20261216061000, so mfa_required no longer exempts anyone). Blocks
// the rest of the app until enrollment succeeds; on success the AAL probe in
// PreAuthBoot re-evaluates and the app loads normally.
export default function ForceMfaEnroll({ onEnabled }) {
  const handleSignOut = async () => {
    // This device only: backing out of enrollment must not end her sessions on other devices.
    try { await supabase.auth.signOut({ scope: "local" }); } catch { /* noop */ }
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

      {/* RIGHT — enrollment */}
      <div
        className="flex items-start md:items-center justify-center px-6 py-12 md:p-12 overflow-auto"
        style={{ background: "#f7f5f1" }}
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
          <h1
            style={{
              fontSize: "28px",
              fontWeight: 700,
              letterSpacing: "-0.015em",
              lineHeight: 1.15,
              color: "#1a1405",
            }}
          >
            Two-factor authentication is required
          </h1>
          <p
            style={{
              color: "#8a8377",
              fontSize: "15px",
              marginTop: "10px",
              marginBottom: "24px",
            }}
          >
            Set this up to continue. Scan the code below with an authenticator
            app like Google Authenticator or Authy.
          </p>

          <MfaEnrollment onEnabled={onEnabled} />

          <div className="text-center" style={{ marginTop: "24px" }}>
            <button
              type="button"
              onClick={handleSignOut}
              className="hover:underline"
              style={{
                fontSize: "13px",
                fontWeight: 700,
                color: "#A8842F",
                background: "none",
                border: "none",
                cursor: "pointer",
                padding: 0,
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
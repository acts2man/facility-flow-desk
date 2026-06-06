import React from "react";
import { base44 } from "@/api/base44Client";

export default function UnderConstruction() {
  return (
    <div className="fixed inset-0 bg-white flex flex-col items-center justify-center z-[9999]">
      <div className="text-center max-w-sm px-6">
        <img
          src="https://media.base44.com/images/public/69c4c32065e536b51efb03db/e0912e04f_SSC.png"
          alt="Sacramento Senior Care"
          className="w-24 h-24 object-contain mx-auto mb-8"
          onError={(e) => { e.target.style.display = 'none'; }}
        />
        <div className="w-12 h-12 mx-auto mb-6 rounded-full bg-blue-50 flex items-center justify-center">
          <svg className="w-6 h-6 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
          </svg>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-3">Under Construction</h1>
        <p className="text-muted-foreground text-base leading-relaxed">
          We're getting things ready for you. Your account will be activated soon.
        </p>
        <button
          onClick={() => base44.auth.logout()}
          className="mt-8 text-sm text-muted-foreground hover:text-foreground underline"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
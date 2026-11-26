import React, { useEffect } from "react";
import {
  POLICY_TITLE,
  EFFECTIVE_DATE,
  POLICY_SECTIONS,
} from "@/lib/privacyPolicyText";

// Public page at /privacy. Reached by a module-scope branch in App.jsx, so it
// renders for logged-out visitors without PreAuthBoot, Supabase, the router or
// any CRM provider. Static content only: no network calls, no tracking.

const URL_RE = /(https?:\/\/[^\s)]+)/g;

// Turns a bare URL inside a sentence into a link; everything else stays text.
function Linkified({ text }) {
  return text.split(URL_RE).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="text-blue-700 underline break-all"
      >
        {part}
      </a>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    )
  );
}

export default function PrivacyPolicy() {
  useEffect(() => {
    const previous = document.title;
    document.title = "Privacy Policy — Sacramento Senior Care";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <main className="min-h-screen bg-white text-slate-800">
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
        <h1 className="text-2xl font-bold leading-tight text-slate-900 sm:text-3xl">
          {POLICY_TITLE}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Effective date: {EFFECTIVE_DATE}
        </p>

        {POLICY_SECTIONS.map((section) => (
          <section key={section.heading} className="mt-8">
            <h2 className="text-lg font-semibold text-slate-900">
              {section.heading}
            </h2>
            {(section.paragraphs || []).map((p, i) => (
              <p key={i} className="mt-2 leading-relaxed">
                <Linkified text={p} />
              </p>
            ))}
            {section.intro ? (
              <p className="mt-2 leading-relaxed">{section.intro}</p>
            ) : null}
            {section.bullets ? (
              <ul className="mt-2 list-disc space-y-2 pl-6 leading-relaxed">
                {section.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            ) : null}
            {section.lines ? (
              <address className="mt-2 not-italic leading-relaxed">
                {section.lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </address>
            ) : null}
          </section>
        ))}

        <p className="mt-10 border-t border-slate-200 pt-4 text-sm">
          <a href="/" className="text-blue-700 underline">
            Back to sign in
          </a>
        </p>
      </div>
    </main>
  );
}

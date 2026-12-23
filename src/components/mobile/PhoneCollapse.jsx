import React from "react";
import { ChevronDown } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";

// On a phone, folds long notices into one tappable line so the page's real
// content is on the first screen. On a wider screen the children render exactly
// as they would without this wrapper.
export default function PhoneCollapse({ summary, tone = "amber", children }) {
  const isMobile = useIsMobile();
  if (!isMobile) return children;
  const tones = {
    amber: "border-amber-200 bg-amber-50 text-amber-800",
    red: "border-red-200 bg-red-50 text-red-800",
  };
  return (
    <details className={`group w-full mt-2 rounded-lg border ${tones[tone] || tones.amber}`}>
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <span>{summary}</span>
        <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="px-2 pb-2">{children}</div>
    </details>
  );
}

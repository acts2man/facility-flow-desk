import React, { useRef } from "react";
import LIC602Section from "./LIC602Section";
import LIC603Section from "./LIC603Section";
import LIC625Section from "./LIC625Section";
import WrapPacketSection from "./WrapPacketSection";
import DocumentsSection from "./DocumentsSection";
import VerifyNewResidentBanner from "@/components/alerts/VerifyNewResidentBanner";
import IntakeChecklistSection from "./IntakeChecklistSection";

export default function ComplianceTab({ residentId, onNavigateTab }) {
  const wrapPacketRef = useRef(null);

  // Map a checklist item key to its resolution action (or null = not clickable).
  // insurance/pcp switch tabs in-page; wrap_packet scrolls to the section that
  // already lives on this tab; income has no UI yet.
  const handleItemAction = (key) => {
    if (key === "insurance") return () => onNavigateTab?.("insurance");
    if (key === "pcp") return () => onNavigateTab?.("transportation");
    if (key === "wrap_packet") {
      return () =>
        wrapPacketRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return null;
  };

  return (
    <div className="space-y-5">
      <VerifyNewResidentBanner residentId={residentId} kind="setup" />
      <IntakeChecklistSection residentId={residentId} onItemAction={handleItemAction} />
      <LIC602Section residentId={residentId} />
      <LIC603Section residentId={residentId} />
      <LIC625Section residentId={residentId} />
      <div ref={wrapPacketRef}>
        <WrapPacketSection residentId={residentId} />
      </div>
      <DocumentsSection residentId={residentId} />
    </div>
  );
}

import React from "react";
import LIC602Section from "./LIC602Section";
import LIC603Section from "./LIC603Section";
import LIC625Section from "./LIC625Section";
import WrapPacketSection from "./WrapPacketSection";
import DocumentsSection from "./DocumentsSection";
import VerifyNewResidentBanner from "@/components/alerts/VerifyNewResidentBanner";
import IntakeChecklistSection from "./IntakeChecklistSection";

export default function ComplianceTab({ residentId, onNavigateTab }) {
  // Map a checklist item key to its resolution action (or null = not clickable).
  // insurance/pcp/wrap_packet switch tabs in-page. wrap_packet routes to the
  // Billing tab because Resident.wrap_packet_submitted (what the item reads) is
  // only settable on the Billing tab's WrapPacketSection — the compliance one
  // below is a read-only document view. income -> Billing tab too, where the
  // charity-secondary IncomeSetupSection lives.
  const handleItemAction = (key) => {
    if (key === "insurance") return () => onNavigateTab?.("insurance");
    if (key === "pcp") return () => onNavigateTab?.("transportation");
    if (key === "wrap_packet") return () => onNavigateTab?.("billing");
    if (key === "income") return () => onNavigateTab?.("billing");
    return null;
  };

  return (
    <div className="space-y-5">
      <VerifyNewResidentBanner residentId={residentId} kind="setup" />
      <IntakeChecklistSection residentId={residentId} onItemAction={handleItemAction} />
      <LIC602Section residentId={residentId} />
      <LIC603Section residentId={residentId} />
      <LIC625Section residentId={residentId} />
      <WrapPacketSection residentId={residentId} />
      <DocumentsSection residentId={residentId} />
    </div>
  );
}

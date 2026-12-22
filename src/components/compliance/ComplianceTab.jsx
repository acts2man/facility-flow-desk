import React, { useRef } from "react";
import LIC602Section from "./LIC602Section";
import LIC603Section from "./LIC603Section";
import LIC625Section from "./LIC625Section";
import TbTestSection from "./TbTestSection";
import WrapPacketSection from "./WrapPacketSection";
import AdmissionPacketSection from "./AdmissionPacketSection";
import DocumentsSection from "./DocumentsSection";
import VerifyNewResidentBanner from "@/components/alerts/VerifyNewResidentBanner";
import IntakeChecklistSection from "./IntakeChecklistSection";

export default function ComplianceTab({ residentId, onNavigateTab }) {
  const admissionPacketRef = useRef(null);

  // Map a checklist item key to its resolution action (or null = not clickable).
  // insurance/pcp/wrap_packet switch tabs in-page. wrap_packet routes to the
  // Billing tab because Resident.wrap_packet_submitted (what the item reads) is
  // only settable on the Billing tab's WrapPacketSection — the compliance one
  // below is a read-only document view. income -> the Income tab, where the
  // income-establishment pathways live. admission_packet scrolls to the
  // AdmissionPacketSection on this tab (always rendered).
  const handleItemAction = (key) => {
    if (key === "insurance") return () => onNavigateTab?.("insurance");
    if (key === "pcp") return () => onNavigateTab?.("transportation");
    if (key === "wrap_packet") return () => onNavigateTab?.("billing");
    // Income verification now has its own tab (the pathway workflow lives there).
    if (key === "income") return () => onNavigateTab?.("income");
    if (key === "admission_packet") {
      return () => admissionPacketRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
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
      <TbTestSection residentId={residentId} />
      <WrapPacketSection residentId={residentId} />
      <div ref={admissionPacketRef}>
        <AdmissionPacketSection residentId={residentId} />
      </div>
      <DocumentsSection residentId={residentId} />
    </div>
  );
}

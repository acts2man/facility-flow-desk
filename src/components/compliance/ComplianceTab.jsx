import React from "react";
import LIC602Section from "./LIC602Section";
import LIC603Section from "./LIC603Section";
import LIC625Section from "./LIC625Section";
import WrapPacketSection from "./WrapPacketSection";
import DocumentsSection from "./DocumentsSection";
import VerifyNewResidentBanner from "@/components/alerts/VerifyNewResidentBanner";
import IntakeChecklistSection from "./IntakeChecklistSection";

export default function ComplianceTab({ residentId }) {
  return (
    <div className="space-y-5">
      <VerifyNewResidentBanner residentId={residentId} kind="setup" />
      <IntakeChecklistSection residentId={residentId} />
      <LIC602Section residentId={residentId} />
      <LIC603Section residentId={residentId} />
      <LIC625Section residentId={residentId} />
      <WrapPacketSection residentId={residentId} />
      <DocumentsSection residentId={residentId} />
    </div>
  );
}
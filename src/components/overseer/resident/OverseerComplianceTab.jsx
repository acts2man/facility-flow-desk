// Overseer resident Compliance tab (contract v1, Builder C).
// Shows LIC 602, 603 and 625 status and nothing else from the compliance screen: no intake checklist, wrap packet,
// admission packet, documents list or new-resident banner. The three existing sections are used unchanged, so
// Renew + Upload and Update Date do exactly what they do today: LIC602Record / LIC603Record / LIC625Record update or
// create, and both actions refuse to save without an expiration date. A record changes only by saving a new date.
import React from "react";
import LIC602Section from "@/components/compliance/LIC602Section";
import LIC603Section from "@/components/compliance/LIC603Section";
import LIC625Section from "@/components/compliance/LIC625Section";

export default function OverseerComplianceTab({ resident }) {
  const residentId = resident?.id;
  if (!residentId) return null;
  return (
    <div className="space-y-5">
      <LIC602Section residentId={residentId} />
      <LIC603Section residentId={residentId} />
      <LIC625Section residentId={residentId} />
    </div>
  );
}

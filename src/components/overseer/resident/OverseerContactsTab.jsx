// Overseer resident Contacts tab (contract v1, Builder C): view, add, edit and remove contacts.
// Uses the existing ResidentContactsSection unchanged (ResidentContact entity, same query key, same notes probe).
// Contact types are family / caseworker / attorney / MasterCare navigator / other; no money field exists there.
import React from "react";
import ResidentContactsSection from "@/components/residents/ResidentContactsSection";

export default function OverseerContactsTab({ resident }) {
  if (!resident?.id) return null;
  return <ResidentContactsSection residentId={resident.id} allowDelete={false} />;
}

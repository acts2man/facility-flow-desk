// Emails can be linked to a care home (communication_thread.facility_id), a home's Emails tab lists them, and a deep link
// (?thread=<id>) opens that exact email even when it is older than the loaded lists. Source-text pins, like the other
// communications tests.
import { describe, it, expect } from "vitest";
import fs from "node:fs";

const read = (p) => fs.readFileSync(p, "utf8");

describe("email <-> home link", () => {
  const panel = read("src/components/communications/GHLContactPanel.jsx");
  const page = read("src/pages/Communications.jsx");
  const home = read("src/pages/CareHomeDetail.jsx");
  const tab = read("src/components/residents/ResidentCommunicationsTab.jsx");

  it("the details panel links and unlinks a home through facility_id", () => {
    expect(panel).toContain("Linked Home");
    expect(panel).toMatch(/CommunicationThread\.update\(thread\.id, \{ facility_id: facilityId \}\)/);
    expect(panel).toContain("tab=emails");
  });

  it("the care-home page has an Emails tab that lists the home's linked threads", () => {
    expect(home).toMatch(/\{ id: "emails",\s+label: "Emails" \}/);
    expect(home).toContain("<ResidentCommunicationsTab facilityId={resolvedFacilityId} />");
    expect(tab).toContain("{ facility_id: facilityId }");
    expect(tab).toContain("/communications?thread=");
  });

  it("a deep link fetches a thread missing from the loaded lists instead of dropping it", () => {
    expect(page).toContain('queryKey: ["comm-thread-deeplink", deepLinkThreadId]');
    expect(page).toContain("if (!target && !deepLinkFetchDone) return;");
    // the pooled thread still goes through the access filter
    expect(page).toMatch(/const allThreads = filterThreadsByAccess\(allThreadsRaw, user, functionalRole\)/);
  });

  it("a lead link is saved on the thread (lead_id) and the lead page lists its emails", () => {
    expect(panel).toMatch(/CommunicationThread\.update\(thread\.id, \{ lead_id: leadId \}\)/);
    expect(panel).not.toContain("setLeadLink");
    expect(read("src/pages/LeadDetail.jsx")).toContain("<ResidentCommunicationsTab leadId={id} />");
    expect(tab).toContain("{ lead_id: leadId }");
    const mig = read("supabase/migrations/20270103110500_communication_thread_lead_link.sql");
    expect(mig).toContain("set local lock_timeout = '3s';");
    expect(mig).toContain("add column if not exists lead_id text");
  });
});

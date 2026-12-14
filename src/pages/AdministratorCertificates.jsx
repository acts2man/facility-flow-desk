import React, { useMemo, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/lib/AuthContext";
import { canViewAdminCertificates } from "@/lib/permissions";
import { useAdminCertData } from "@/hooks/useAdminCertData";
import UpcomingSessionsStrip from "@/components/admincerts/UpcomingSessionsStrip";
import PeopleTab, { usePeopleControls } from "@/components/admincerts/PeopleTab";
import PersonDetail from "@/components/admincerts/PersonDetail";
import PersonDialog from "@/components/admincerts/PersonDialog";
import SessionsTable, { useSessionControls } from "@/components/admincerts/SessionsTable";
import SopTab from "@/components/admincerts/SopTab";
import SettingsTab from "@/components/admincerts/SettingsTab";

/**
 * Workforce > Administrator Certificates. Open to the five seats public.is_admin_cert_access() allows; the shell already
 * shows Access Denied to anyone else (canAccess), and this guard sends a seat that gets here anyway back to the dashboard
 * without making a single request (useAdminCertData is disabled for it).
 */
export default function AdministratorCertificates() {
  const { functionalRole } = useAuth();
  const allowed = canViewAdminCertificates(functionalRole);
  const data = useAdminCertData(allowed);
  const [params, setParams] = useSearchParams();
  const [addOpen, setAddOpen] = useState(false);
  // The open tab and each list's sort / filters live here, so they are still set after opening a person and coming back.
  const [tab, setTab] = useState("people");
  const peopleControls = usePeopleControls();
  const sessionControls = useSessionControls();
  const personId = params.get("person");

  const personById = useMemo(() => new Map(data.persons.map((p) => [p.id, p])), [data.persons]);
  const certOptions = useMemo(() => data.certificates.map((c) => {
    const p = personById.get(c.person_id);
    return { id: c.id, label: `${p?.legal_name || "Unknown"}${c.cert_number ? ` · ${c.cert_number}` : ""}` };
  }), [data.certificates, personById]);
  const personForSession = (s) => personById.get(data.certificates.find((c) => c.id === s.certificate_id)?.person_id)?.legal_name || "Unknown";

  if (!allowed) return <Navigate to="/" replace />;

  const openPerson = (id) => setParams({ person: id });
  const closePerson = () => setParams({});
  const person = personId ? personById.get(personId) : null;

  return (
    <div>
      <PageHeader title="Administrator Certificates" description="CCLD RCFE administrator certificates: who holds one, when it expires, which homes it covers, and what is left to file." />
      <UpcomingSessionsStrip sessions={data.sessions} certificates={data.certificates} persons={data.persons} />
      {data.error && <p className="text-sm text-red-600 mb-3">Could not load the certificate records: {data.error.message}</p>}
      {data.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : person ? (
        <PersonDetail person={person} data={data} onBack={closePerson} />
      ) : (
        <>
          {personId && <p className="text-sm text-muted-foreground mb-3">That person is not in the list. <button className="underline" onClick={closePerson}>Back to all people</button></p>}
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="people">People</TabsTrigger>
              <TabsTrigger value="sessions">Sessions</TabsTrigger>
              <TabsTrigger value="sop">SOP</TabsTrigger>
              <TabsTrigger value="settings">Settings</TabsTrigger>
            </TabsList>
            <TabsContent value="people"><PeopleTab data={data} onOpenPerson={openPerson} onAddPerson={() => setAddOpen(true)} controls={peopleControls} /></TabsContent>
            <TabsContent value="sessions"><SessionsTable rows={data.sessions} certificateOptions={certOptions} labelFor={personForSession} sortable controls={sessionControls} /></TabsContent>
            <TabsContent value="sop"><SopTab /></TabsContent>
            <TabsContent value="settings"><SettingsTab settings={data.settings} /></TabsContent>
          </Tabs>
        </>
      )}
      <PersonDialog open={addOpen} onOpenChange={setAddOpen} person={null} persons={data.persons} onSaved={(p) => p?.id && openPerson(p.id)} />
    </div>
  );
}

import React, { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { formatDateOnly } from "@/lib/timezone";
import { expirationStatus, stageLabel, daysLeftText, formatDob, formatFee, pickPrimaryCertificate } from "@/lib/adminCertificates";
import { saveLeadershipNotes } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import ExpirationBadge from "@/components/admincerts/ExpirationBadge";
import HomesPanel from "@/components/admincerts/HomesPanel";
import PacketChecklist from "@/components/admincerts/PacketChecklist";
import CheckMemo from "@/components/admincerts/CheckMemo";
import UpdatesLog, { LatestUpdates } from "@/components/admincerts/UpdatesLog";
import SessionsTable from "@/components/admincerts/SessionsTable";
import PersonDialog from "@/components/admincerts/PersonDialog";
import CertificateDialog from "@/components/admincerts/CertificateDialog";
import CertificateFiles from "@/components/admincerts/CertificateFiles";

function LeadershipNotes({ person }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [text, setText] = useState(person.notes_leadership || "");
  useEffect(() => { setText(person.notes_leadership || ""); }, [person.id, person.notes_leadership]);
  const save = useMutation({
    mutationFn: () => saveLeadershipNotes(person.id, text),
    onSuccess: () => { invalidate(); toast({ title: "Leadership notes saved", description: "For dated notes that everyone can follow, use the Updates tab on the certificate below." }); },
    onError: (e) => toast({ title: "Could not save the notes", description: e.message, variant: "destructive" }),
  });
  const dirty = (text || "") !== (person.notes_leadership || "");
  return (
    <Card data-testid="leadership-notes">
      <CardHeader className="pb-2"><CardTitle className="text-sm">Leadership notes</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">One shared box for standing notes about this person. Everyone who can open this tab can read and edit it. For dated running notes, use the Updates tab on the certificate below.</p>
        <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="Leadership notes" />
        <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save notes"}</Button>
      </CardContent>
    </Card>
  );
}

function CertificateCard({ person, certificate, data, today }) {
  const [editing, setEditing] = useState(false);
  const status = expirationStatus(certificate.expiration_date, today, data.settings);
  const homes = data.homes.filter((h) => h.certificate_id === certificate.id);
  const packet = data.packetItems.filter((r) => r.certificate_id === certificate.id);
  const sessions = data.sessions.filter((s) => s.certificate_id === certificate.id);
  const certLabel = `${person.legal_name}${certificate.cert_number ? ` · ${certificate.cert_number}` : ""}`;
  const fee = formatFee(data.settings?.late_fee_amount);
  return (
    <Card data-testid="certificate-card">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">Certificate {certificate.cert_number || "(number not set yet)"}</CardTitle>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="outline">{stageLabel(certificate.stage)}</Badge>
              <span>Expires {certificate.expiration_date ? formatDateOnly(certificate.expiration_date) : "—"}</span>
              <span className="text-muted-foreground">{daysLeftText(status.daysLeft)}</span>
              <ExpirationBadge status={status} />
            </div>
            {certificate.stage === "blocked" && certificate.blocked_reason && <p className="text-sm text-red-700 mt-1">Blocked: {certificate.blocked_reason}</p>}
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setEditing(true)}><Pencil className="w-3.5 h-3.5" /> Edit</Button>
          </div>
        </div>
        <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">Issued</dt><dd>{certificate.issued_date ? formatDateOnly(certificate.issued_date) : "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Expiration option</dt><dd>{certificate.expiration_option || "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Application submitted</dt><dd>{certificate.application_submitted_date ? formatDateOnly(certificate.application_submitted_date) : "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Exam fee</dt><dd>{certificate.exam_fee_paid ? "Paid" : "Not paid"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Application fee</dt><dd>{certificate.application_fee_paid ? "Paid" : "Not paid"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Late fee if it lapses</dt><dd>{fee || "—"}</dd></div>
        </dl>
        {certificate.notes && <p className="text-sm mt-2 whitespace-pre-wrap">{certificate.notes}</p>}
      </CardHeader>
      <CardContent className="space-y-4">
        <CheckMemo person={person} certificate={certificate} />
        <LatestUpdates certificateId={certificate.id} />
        {/* Upload, replace, open and history. An older free-text link, if one was ever saved, is shown there read-only. */}
        <CertificateFiles person={person} certificate={certificate} />
        <Tabs defaultValue="updates">
          <TabsList>
            <TabsTrigger value="homes">Homes</TabsTrigger>
            <TabsTrigger value="packet">Packet checklist</TabsTrigger>
            <TabsTrigger value="sessions">Sessions</TabsTrigger>
            <TabsTrigger value="updates">Updates</TabsTrigger>
          </TabsList>
          <TabsContent value="homes"><HomesPanel certificate={certificate} homes={homes} facilities={data.facilities} /></TabsContent>
          <TabsContent value="packet"><PacketChecklist certificateId={certificate.id} rows={packet} /></TabsContent>
          <TabsContent value="sessions">
            <SessionsTable rows={sessions} fixedCertificateId={certificate.id} certificateOptions={[{ id: certificate.id, label: certLabel }]} labelFor={() => person.legal_name} />
          </TabsContent>
          <TabsContent value="updates"><UpdatesLog certificateId={certificate.id} /></TabsContent>
        </Tabs>
      </CardContent>
      <CertificateDialog open={editing} onOpenChange={setEditing} person={person} certificate={certificate} />
    </Card>
  );
}

/** One person: identity, leadership notes, and each of their certificates with homes / packet / sessions / updates. */
export default function PersonDetail({ person, data, onBack }) {
  const today = todayLA();
  const [editPerson, setEditPerson] = useState(false);
  const [addCert, setAddCert] = useState(false);
  const certs = data.certificates.filter((c) => c.person_id === person.id);
  const primary = pickPrimaryCertificate(certs, today);
  const ordered = primary ? [primary, ...certs.filter((c) => c.id !== primary.id)] : [];
  const aka = Array.isArray(person.aka_names) ? person.aka_names : [];
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" className="gap-1.5 -ml-2" onClick={onBack}><ArrowLeft className="w-4 h-4" /> All people</Button>
      <Card>
        <CardContent className="p-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {/* Legal name is what prints on legal documents and the check, so it leads. */}
            <h2 className="text-xl font-semibold" data-testid="person-legal-name">{person.legal_name}</h2>
            {person.display_name && <p className="text-sm text-muted-foreground">Everyday name: {person.display_name}</p>}
            {aka.length > 0 && <p className="text-sm text-muted-foreground">Also known as: {aka.join(", ")}</p>}
            <p className="text-sm mt-1">
              Date of birth: {person.dob ? formatDob(person.dob) : "—"} · Email: {person.contact_email || "—"}
            </p>
            <div className="mt-1 flex gap-2 text-xs">
              <Badge variant="outline">{person.staff_id ? "Staff record linked" : "No staff record"}</Badge>
              <Badge variant="outline">{person.user_profile_id ? "CRM login linked" : "No CRM login"}</Badge>
              {person.active === false && <Badge variant="outline" className="bg-gray-100">Inactive</Badge>}
            </div>
          </div>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditPerson(true)}><Pencil className="w-3.5 h-3.5" /> Edit person</Button>
        </CardContent>
      </Card>

      <LeadershipNotes person={person} />

      {ordered.map((c) => <CertificateCard key={c.id} person={person} certificate={c} data={data} today={today} />)}
      {ordered.length === 0 && <p className="text-sm text-muted-foreground">No certificate record yet.</p>}
      <Button variant="outline" className="gap-1.5" onClick={() => setAddCert(true)}><Plus className="w-4 h-4" /> Add certificate</Button>

      <PersonDialog open={editPerson} onOpenChange={setEditPerson} person={person} persons={data.persons} />
      <CertificateDialog open={addCert} onOpenChange={setAddCert} person={person} certificate={null} />
    </div>
  );
}

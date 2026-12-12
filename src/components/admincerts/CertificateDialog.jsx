import React, { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { validateCertificate } from "@/lib/adminCertificates";
import { createCertificate, updateCertificate } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import CertificateFields, { emptyCertForm, certToForm } from "@/components/admincerts/CertificateFields";

/** Add a certificate to a person, or edit one. Never deletes: a certificate moves through its stage. */
export default function CertificateDialog({ open, onOpenChange, person, certificate }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [form, setForm] = useState(emptyCertForm());
  const [errors, setErrors] = useState({});
  useEffect(() => {
    if (open) { setForm(certificate ? certToForm(certificate) : emptyCertForm()); setErrors({}); }
  }, [open, certificate?.id]);

  const save = useMutation({
    mutationFn: () => (certificate ? updateCertificate(certificate.id, form) : createCertificate({ ...form, person_id: person.id })),
    onSuccess: () => { invalidate(); toast({ title: certificate ? "Certificate saved" : "Certificate added" }); onOpenChange(false); },
    onError: (e) => toast({ title: "Could not save the certificate", description: e.message, variant: "destructive" }),
  });
  const submit = () => {
    const errs = validateCertificate(form);
    setErrors(errs);
    if (!Object.keys(errs).length) save.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{certificate ? "Edit certificate" : "Add certificate"}</DialogTitle>
          <DialogDescription>{person?.legal_name}</DialogDescription>
        </DialogHeader>
        <CertificateFields form={form} setForm={setForm} errors={errors} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

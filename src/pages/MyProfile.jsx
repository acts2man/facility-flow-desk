// My Profile (/my-profile): a person's own contact details, mailing address
// and tax info status, open to every signed-in login. Everything is read and
// written through the my_profile_* functions, which use the REAL login, so
// "view as" still shows the signed-in person's own record and saving is off.
import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, UserCircle, FileText, CheckCircle2, AlertTriangle } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { fetchMyProfile, saveMyContact, openMyW9Form } from "@/lib/myProfileApi";
import { describeProfileError, missingSentence, saveArgs } from "@/lib/myProfile";
import { canAdministerUserAccounts } from "@/lib/permissions";
import LoginLinksAdmin from "@/components/profile/LoginLinksAdmin";
import MyProfileExtras from "@/components/profile/MyProfileExtras";
import OfficeProfileAdmin from "@/components/profile/OfficeProfileAdmin";

const TAX_TYPE_LABEL = { ssn: "Social Security number", itin: "ITIN", ein: "EIN" };

export default function MyProfile() {
  const { actualUser, actualFunctionalRole, isImpersonating } = useAuth();
  const mayLink = canAdministerUserAccounts(actualUser?.role, actualFunctionalRole);
  const qc = useQueryClient();
  const { data: profile, isLoading, error } = useQuery({
    queryKey: ["my-profile", actualUser?.id],
    queryFn: () => fetchMyProfile(),
    enabled: !!actualUser?.id,
  });
  const [form, setForm] = useState({ phone: "", email: "", street: "", city: "", state: "", zip: "" });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!profile?.linked) return;
    setForm({
      phone: profile.phone || "",
      email: profile.email || "",
      street: profile.address?.street || "",
      city: profile.address?.city || "",
      state: profile.address?.state || "",
      zip: profile.address?.zip || "",
    });
  }, [profile]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const handleSave = async () => {
    setMessage(null);
    if (isImpersonating) return;
    setSaving(true);
    try {
      const args = saveArgs(form);
      if (!profile?.has_payee) { args.p_street = args.p_city = args.p_state = args.p_zip = null; }
      const r = await saveMyContact(args);
      if (r?.ok) {
        setMessage({ type: "ok", text: "Saved." });
        qc.invalidateQueries({ queryKey: ["my-profile"] });
      } else {
        setMessage({ type: "error", text: describeProfileError(r?.error) });
      }
    } catch {
      setMessage({ type: "error", text: describeProfileError() });
    } finally {
      setSaving(false);
    }
  };

  const handleW9 = async () => {
    setMessage(null);
    if (isImpersonating) return;
    setOpening(true);
    try {
      const r = await openMyW9Form();
      if (r?.ok && r.path) {
        window.open(r.path, "_blank", "noopener,noreferrer");
        qc.invalidateQueries({ queryKey: ["my-profile"] });
      } else {
        setMessage({ type: "error", text: describeProfileError(r?.error) });
      }
    } catch {
      setMessage({ type: "error", text: describeProfileError() });
    } finally {
      setOpening(false);
    }
  };

  if (isLoading) {
    return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading your profile…</div>;
  }
  if (error) {
    return <div className="p-6 text-sm text-red-700">Your profile could not be loaded. Please try again.</div>;
  }

  const tax = profile?.tax;
  const missing = profile?.missing || [];

  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex items-center gap-2">
        <UserCircle className="w-6 h-6 text-primary" />
        <h1 className="text-2xl font-semibold">My Profile</h1>
      </div>

      {isImpersonating && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          This page always shows your own record, not the person you are viewing as. Saving is off while View As is on.
        </div>
      )}

      {!profile?.linked ? (
        <Card><CardContent className="p-6 text-sm">{describeProfileError("not_linked")}</CardContent></Card>
      ) : (
        <>
          {missing.length > 0 ? (
            <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Still needed: {missingSentence(missing)}.</span>
            </div>
          ) : (
            <div className="flex gap-2 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900">
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Your profile is complete.</span>
            </div>
          )}

          <Card>
            <CardHeader><CardTitle className="text-base">Contact details</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">{profile.name}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label htmlFor="mp-phone">Phone</Label><Input id="mp-phone" value={form.phone} onChange={set("phone")} inputMode="tel" disabled={isImpersonating} /></div>
                <div><Label htmlFor="mp-email">Email</Label><Input id="mp-email" type="email" value={form.email} onChange={set("email")} disabled={isImpersonating} /></div>
              </div>
              {profile.has_payee ? (
                <div className="space-y-3">
                  <p className="text-sm font-medium">Mailing address (where your 1099 is mailed)</p>
                  <div><Label htmlFor="mp-street">Street</Label><Input id="mp-street" value={form.street} onChange={set("street")} disabled={isImpersonating} /></div>
                  <div className="grid gap-3 grid-cols-6">
                    <div className="col-span-3"><Label htmlFor="mp-city">City</Label><Input id="mp-city" value={form.city} onChange={set("city")} disabled={isImpersonating} /></div>
                    <div className="col-span-1"><Label htmlFor="mp-state">State</Label><Input id="mp-state" value={form.state} onChange={set("state")} maxLength={2} disabled={isImpersonating} /></div>
                    <div className="col-span-2"><Label htmlFor="mp-zip">ZIP</Label><Input id="mp-zip" value={form.zip} onChange={set("zip")} inputMode="numeric" disabled={isImpersonating} /></div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{describeProfileError("no_payee_record")}</p>
              )}
              <Button onClick={handleSave} disabled={saving || isImpersonating}>
                {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}Save
              </Button>
            </CardContent>
          </Card>

          {profile.has_payee && (
            <Card>
              <CardHeader><CardTitle className="text-base">Tax info</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p>
                  Tax ID on file:{" "}
                  {tax?.last4 ? <strong>{TAX_TYPE_LABEL[tax.type] || "Tax ID"} ending in {tax.last4}</strong> : <strong>none</strong>}
                </p>
                <p>W-9 on file: <strong>{tax?.w9_on_file ? "yes" : "no"}</strong></p>
                {tax?.waiting_for_office ? (
                  <p className="text-muted-foreground">{describeProfileError("waiting_for_office")}</p>
                ) : (
                  <>
                    <p className="text-muted-foreground">
                      Your Social Security number or tax ID is entered on a secure W-9 form. Only the last 4 digits are ever shown back.
                      The office checks a new tax ID with you before it is used for your 1099.
                    </p>
                    <Button variant="outline" onClick={handleW9} disabled={opening || isImpersonating}>
                      {opening ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <FileText className="w-4 h-4 mr-2" />}
                      {tax?.last4 ? "Update my W-9" : "Fill in my W-9"}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          <MyProfileExtras disabled={isImpersonating} />

          {message && (
            <p className={message.type === "ok" ? "text-sm text-green-700" : "text-sm text-red-700"}>{message.text}</p>
          )}
        </>
      )}

      {mayLink && <OfficeProfileAdmin disabled={isImpersonating} />}
      {mayLink && <LoginLinksAdmin disabled={isImpersonating} />}
    </div>
  );
}

import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Upload, Loader2, Lock, ShieldCheck, Shield, UserCircle } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canAccessSSN } from "@/lib/permissions";
import { supabase } from "@/lib/supabaseClient";
import { PIN_LENGTH, PIN_RE, pinDigits, PIN_WRONG_LENGTH_MESSAGE, PIN_RULE_TEXT, PIN_TOO_SIMPLE_MESSAGE, isWeakPin } from "@/lib/pinPolicy";
import { describePinError } from "@/lib/pinLockedDocsApi";
import SignedImage from "@/components/ui/SignedImage";

const PROFILE_PHOTO_BUCKET = "user-profile-photos";

export default function UserProfileModal({ open, onOpenChange, user, onProfileUpdate }) {
  const navigate = useNavigate();
  const [uploading, setUploading] = useState(false);
  const [pinStatus, setPinStatus] = useState(null);
  const [pinForm, setPinForm] = useState({ current: "", next: "", confirm: "" });
  const [pinSaving, setPinSaving] = useState(false);
  const [pinMessage, setPinMessage] = useState(null);

  const { functionalRole, isImpersonating } = useAuth();
  const canManagePin = canAccessSSN(functionalRole, user?.role);

  useEffect(() => {
    if (!open || !canManagePin) return;
    base44.functions.invoke("getSSNPinStatus", {})
      .then(r => setPinStatus(r.data))
      .catch(() => setPinStatus(null));
  }, [open, canManagePin]);

  const handleSavePin = async () => {
    setPinMessage(null);
    if (isImpersonating) {
      setPinMessage({ type: "error", text: "PIN changes are disabled while viewing as another user." });
      return;
    }
    if (!PIN_RE.test(pinForm.next)) {
      setPinMessage({ type: "error", text: PIN_WRONG_LENGTH_MESSAGE });
      return;
    }
    // Same rule the server enforces (set_sensitive_doc_pin -> PIN_TOO_SIMPLE).
    if (isWeakPin(pinForm.next)) {
      setPinMessage({ type: "error", text: PIN_TOO_SIMPLE_MESSAGE });
      return;
    }
    if (pinForm.next !== pinForm.confirm) {
      setPinMessage({ type: "error", text: "PINs do not match" });
      return;
    }
    if (pinStatus?.has_pin && !PIN_RE.test(pinForm.current)) {
      setPinMessage({ type: "error", text: "Enter your current PIN" });
      return;
    }
    setPinSaving(true);
    try {
      const res = await base44.functions.invoke("setSSNPin", {
        current_pin: pinForm.current || undefined,
        new_pin: pinForm.next,
      });
      if (res.data?.error) throw new Error(describePinError(res.data));
      setPinMessage({ type: "success", text: "PIN saved" });
      setPinForm({ current: "", next: "", confirm: "" });
      const r = await base44.functions.invoke("getSSNPinStatus", {});
      setPinStatus(r.data);
    } catch (e) {
      setPinMessage({ type: "error", text: e?.response?.data?.error || e.message || "Save failed" });
    } finally {
      setPinSaving(false);
    }
  };

  const handleProfilePictureUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (isImpersonating) {
      console.warn("[UserProfileModal] Refusing profile picture upload while impersonating.");
      return;
    }
    // Guard the path: without a user id we'd build an "undefined/..." object
    // key and get a confusing failure. Surface the real reason instead.
    if (!user?.id) {
      console.error("photo upload error: missing user id", user);
      alert("Profile photo upload failed: no user id (are you signed in?).");
      return;
    }

    setUploading(true);
    try {
      // Upload the raw File straight to Supabase Storage. Never read it as
      // text/JSON or base64 first. Unique path per user so re-uploads don't collide.
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = `${user.id}/${Date.now()}-${safeName}`;

      // No upsert — paths are unique. storage-js can throw a response-parse
      // error ("StorageUnknownError / not valid JSON") AFTER the object was
      // actually created, which used to abort before the URL got saved. Treat
      // an upload error as INCONCLUSIVE: verify the object exists before
      // declaring failure.
      const { error } = await supabase.storage
        .from(PROFILE_PHOTO_BUCKET)
        .upload(path, file, { contentType: file.type || "image/jpeg" });

      if (error) {
        const folder = path.split("/")[0];
        const fname = path.split("/").slice(1).join("/");
        const { data: listed } = await supabase.storage
          .from(PROFILE_PHOTO_BUCKET)
          .list(folder, { search: fname });
        const created = Array.isArray(listed) && listed.some((o) => o.name === fname);
        if (!created) throw error; // genuine failure — object was not created
        console.warn("[UserProfileModal] upload reported an error but the object exists; continuing.", error);
      }

      // Derive the public URL from OUR path — independent of the upload return shape.
      const publicUrl = supabase.storage
        .from(PROFILE_PHOTO_BUCKET)
        .getPublicUrl(path).data.publicUrl;

      // Persist for the CURRENT user via the own-profile path (wired in PR #1).
      await base44.auth.updateMe({ profile_picture_url: publicUrl });

      onProfileUpdate({ ...user, profile_picture_url: publicUrl });
    } catch (err) {
      // Log the FULL error so the real cause is always recoverable from the console.
      console.error("photo upload error", err);

      let detail = err?.message || "";
      if (!detail) {
        try { detail = JSON.stringify(err); } catch { detail = ""; }
      }
      // Never dump binary / non-printable bytes (e.g. an image body some layer
      // tried to JSON-parse) into the alert — show a generic message instead.
      const printable = detail && detail.length < 300
        && /^[\t\n\r\x20-\x7E]*$/.test(detail);
      alert(printable
        ? `Profile photo upload failed: ${detail}`
        : "Upload failed — see console for details.");
    } finally {
      setUploading(false);
    }
  };

  const handleNameUpdate = async () => {
    if (isImpersonating) {
      console.warn("[UserProfileModal] Refusing profile update while impersonating.");
      return;
    }
    try {
      const fullName = `${(user.first_name || "").trim()} ${(user.last_name || "").trim()}`.trim();
      await base44.auth.updateMe({
        first_name: user.first_name,
        last_name: user.last_name,
        full_name: fullName,
      });
      // full_name is the source of truth — always write it to the User entity
      await base44.entities.User.update(user.id, {
        first_name: user.first_name,
        last_name: user.last_name,
        full_name: fullName,
      });
      onProfileUpdate({ ...user, full_name: fullName });
    } catch (error) {
      console.error("Error updating name:", error);
    }
  };

  if (!user) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>My Profile</DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          {isImpersonating && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              Profile edits are disabled while viewing as another user. Exit View As to change your name, photo, or PIN.
            </div>
          )}
          {/* Profile Picture Section */}
          <div className="flex flex-col items-center gap-4">
            {user.profile_picture_url ? (
              <SignedImage
                src={user.profile_picture_url}
                alt={user.full_name}
                className="w-24 h-24 rounded-full object-cover"
              />
            ) : (
              <div className="w-24 h-24 rounded-full bg-primary/10 flex items-center justify-center">
                <span className="text-2xl font-bold text-primary">
                  {user.full_name?.substring(0, 1).toUpperCase()}
                </span>
              </div>
            )}
            <label className="cursor-pointer">
              <Button variant="outline" size="sm" disabled={uploading} asChild>
                <span>
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Uploading...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4 mr-2" />
                      Upload Photo
                    </>
                  )}
                </span>
              </Button>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleProfilePictureUpload}
                disabled={uploading}
              />
            </label>
          </div>

          {/* User Info Section */}
          <div className="space-y-4 border-t pt-4">
            <div>
              <label className="text-xs font-semibold text-muted-foreground">FIRST NAME</label>
              <Input 
                value={user.first_name || ""} 
                onChange={(e) => onProfileUpdate({ ...user, first_name: e.target.value })}
                className="mt-1" 
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground">LAST NAME</label>
              <Input 
                value={user.last_name || ""} 
                onChange={(e) => onProfileUpdate({ ...user, last_name: e.target.value })}
                className="mt-1" 
              />
            </div>
            <Button onClick={handleNameUpdate} variant="outline" className="w-full" disabled={isImpersonating}>
              Update Name
            </Button>
            <div>
              <label className="text-xs font-semibold text-muted-foreground">EMAIL</label>
              <Input value={user.email || ""} disabled className="mt-1" />
            </div>
          </div>

          {canManagePin && (
            <div className="space-y-3 border-t pt-4">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-amber-600" />
                <p className="text-sm font-semibold">Your PIN</p>
                {pinStatus?.has_pin && (
                  <span className="text-xs text-emerald-700 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" />Set
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                One PIN for SSNs, tax IDs, stored passwords and locked documents (Cheema, Social Security Card, ACH / Credit Card). Keep it private. 5 wrong attempts locks you out of all of them for 15 minutes.
              </p>
              <p className="text-xs font-medium text-foreground">
                {PIN_RULE_TEXT}
              </p>
              {pinStatus?.locked && (
                <p className="text-xs text-red-600">
                  PIN locked until {new Date(pinStatus.locked_until).toLocaleTimeString()}.
                </p>
              )}
              {pinStatus?.has_pin && (
                <div>
                  <label className="text-xs font-semibold text-muted-foreground">CURRENT PIN</label>
                  <Input
                    type="password" inputMode="numeric" maxLength={PIN_LENGTH}
                    className="mt-1 font-mono"
                    value={pinForm.current}
                    onChange={e => setPinForm(p => ({ ...p, current: pinDigits(e.target.value) }))}
                  />
                </div>
              )}
              <div>
                <label className="text-xs font-semibold text-muted-foreground">NEW PIN</label>
                <Input
                  type="password" inputMode="numeric" maxLength={PIN_LENGTH}
                  className="mt-1 font-mono"
                  value={pinForm.next}
                  onChange={e => setPinForm(p => ({ ...p, next: pinDigits(e.target.value) }))}
                />
                {isWeakPin(pinForm.next) && (
                  <p className="text-xs text-red-600 mt-1">{PIN_TOO_SIMPLE_MESSAGE}</p>
                )}
              </div>
              <div>
                <label className="text-xs font-semibold text-muted-foreground">CONFIRM NEW PIN</label>
                <Input
                  type="password" inputMode="numeric" maxLength={PIN_LENGTH}
                  className="mt-1 font-mono"
                  value={pinForm.confirm}
                  onChange={e => setPinForm(p => ({ ...p, confirm: pinDigits(e.target.value) }))}
                />
              </div>
              {pinMessage && (
                <p className={`text-xs ${pinMessage.type === "error" ? "text-red-600" : "text-emerald-700"}`}>
                  {pinMessage.text}
                </p>
              )}
              <Button onClick={handleSavePin} disabled={pinSaving || isImpersonating} variant="outline" className="w-full">
                {pinSaving ? "Saving..." : pinStatus?.has_pin ? "Change PIN" : "Set PIN"}
              </Button>
            </div>
          )}

          <div className="border-t pt-4 space-y-2">
            <Button
              type="button"
              variant="outline"
              className="w-full justify-start"
              onClick={() => {
                onOpenChange(false);
                navigate("/my-profile");
              }}
            >
              <UserCircle className="w-4 h-4 mr-2" />
              Contact details, mailing address and tax info
            </Button>
            <Button
              type="button"
              variant="outline"
              className="w-full justify-start"
              onClick={() => {
                onOpenChange(false);
                navigate("/account/security");
              }}
            >
              <Shield className="w-4 h-4 mr-2" />
              Security &amp; Two-Factor Authentication
            </Button>
          </div>

          <Button onClick={() => onOpenChange(false)} className="w-full">
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
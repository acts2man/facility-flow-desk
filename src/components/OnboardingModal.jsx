import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";

export default function OnboardingModal({ user, onComplete }) {
  const { isImpersonating } = useAuth();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Defense in depth — App.jsx already gates this modal on !isImpersonating,
  // but if it ever leaks through, refuse to render. handleSubmit calls
  // auth.updateMe (writes to the platform identity) AND User.update(user.id)
  // (writes to whichever user object was passed in), so any submission while
  // impersonating could corrupt either the impersonator's or the target's
  // profile.
  if (isImpersonating) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    if (isImpersonating) {
      setError("Profile completion is disabled while viewing as another user.");
      return;
    }

    if (!firstName.trim() || !lastName.trim()) {
      setError("Both first and last names are required");
      return;
    }

    setSaving(true);
    try {
      const fullName = `${firstName.trim()} ${lastName.trim()}`;

      // Update user profile via auth.updateMe — this updates both the platform identity
      // and the User entity record for the currently logged-in user
      await base44.auth.updateMe({
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        full_name: fullName,
        profile_completed: true,
      });

      // Call onComplete to refresh app state and redirect
      onComplete({ ...user, first_name: firstName.trim(), last_name: lastName.trim(), full_name: fullName, profile_completed: true });
    } catch (err) {
      console.error("Error completing profile:", err);
      setError("Failed to save profile. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!user?.profile_completed} onOpenChange={() => {}}>
      <DialogContent className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Complete Your Profile</DialogTitle>
          <DialogDescription>
            Please provide your name to get started.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-sm font-medium text-foreground">First Name</label>
            <Input
              type="text"
              placeholder="John"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              disabled={saving}
              className="mt-1"
              required
            />
          </div>

          <div>
            <label className="text-sm font-medium text-foreground">Last Name</label>
            <Input
              type="text"
              placeholder="Doe"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              disabled={saving}
              className="mt-1"
              required
            />
          </div>

          {error && (
            <p className="text-sm text-destructive">{error}</p>
          )}

          <Button
            type="submit"
            disabled={saving}
            className="w-full"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : (
              "Complete Profile"
            )}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
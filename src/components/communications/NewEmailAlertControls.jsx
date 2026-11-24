// Per-person controls for the new-email alert, shown in the Emails page header
// next to the signature and light/dark buttons.
//
//   • speaker  — mute / unmute the chime. Remembered per signed-in login in
//                localStorage (src/lib/newEmailAlerts.js), so it survives a
//                reload and is nobody else's business.
//   • bell     — ask the browser for desktop-popup permission. Optional: popups
//                are used only once the browser has granted it. Hidden entirely
//                where Notification does not exist, and shown as a disabled,
//                explained button where the person has already blocked it (the
//                browser will not prompt a second time — it has to be changed
//                in site settings).
//
// The toast and the chime are app-wide and need nothing from this component;
// it only reads and flips the preferences.
import React, { useState } from "react";
import { Volume2, VolumeX, Bell, BellOff, BellRing } from "lucide-react";
import { useNewEmailNotifications } from "@/components/communications/NewEmailNotificationsProvider";

const BTN =
  "w-8 h-8 rounded-md flex items-center justify-center " +
  "text-muted-foreground hover:text-foreground hover:bg-muted/60 " +
  "transition-colors duration-150 motion-reduce:transition-none";

export default function NewEmailAlertControls() {
  const {
    soundMuted, toggleSound,
    desktopPopups, popupPermission, enableDesktopPopups,
  } = useNewEmailNotifications();
  const [busy, setBusy] = useState(false);

  const soundTitle = soundMuted
    ? "New-email sound is off — click to turn it on"
    : "New-email sound is on — click to mute";

  const popupsSupported = popupPermission !== "unsupported";
  const granted = popupPermission === "granted" && desktopPopups;
  const denied = popupPermission === "denied";

  const popupTitle = denied
    ? "Desktop popups are blocked for this site — allow notifications in your browser's site settings to use them"
    : granted
      ? "Desktop popups are on for new email"
      : "Enable desktop popups for new email";

  const onEnable = async () => {
    if (denied || busy) return;
    setBusy(true);
    try {
      await enableDesktopPopups();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={toggleSound}
        title={soundTitle}
        aria-label={soundTitle}
        aria-pressed={!soundMuted}
        className={BTN}
      >
        {soundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </button>

      {popupsSupported && (
        <button
          type="button"
          onClick={onEnable}
          disabled={denied || busy}
          title={popupTitle}
          aria-label={popupTitle}
          aria-pressed={granted}
          className={`${BTN} ${denied ? "opacity-50 cursor-not-allowed" : ""}`}
        >
          {denied
            ? <BellOff className="w-4 h-4" />
            : granted
              ? <BellRing className="w-4 h-4 text-foreground" />
              : <Bell className="w-4 h-4" />}
        </button>
      )}
    </>
  );
}

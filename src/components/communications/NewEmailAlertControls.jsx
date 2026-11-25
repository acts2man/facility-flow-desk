// "New email alerts" menu in the Emails page header — everything a person can
// decide about their own alerts, in one place:
//
//   • Play a sound        — mute / unmute the chime.
//   • Desktop popups      — asks the browser for Notification permission.
//   • Which inboxes alert me — one checkbox per inbox THIS person can reach.
//
// All three are remembered per signed-in login in localStorage (guarded; see
// src/lib/newEmailAlerts.js). The trigger icon shows the mute state, so the
// header still says at a glance whether sound is on.
//
// The checklist is built from accessibleInboxEntries(), which asks the same
// access rules as the alert itself — so it cannot offer an inbox the Emails
// page would refuse, and an unchecked box can only ever REMOVE alerts. The
// Timesheets (LLC) entry is off by default; everything else is on.
import React, { useState } from "react";
import { Volume2, VolumeX, BellRing, BellOff, Bell } from "lucide-react";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuCheckboxItem, DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { useNewEmailNotifications } from "@/components/communications/NewEmailNotificationsProvider";

export default function NewEmailAlertControls() {
  const {
    soundMuted, toggleSound,
    desktopPopups, popupPermission, enableDesktopPopups,
    inboxEntries, isInboxAlerting, toggleInbox,
  } = useNewEmailNotifications();
  const [busy, setBusy] = useState(false);

  const popupsSupported = popupPermission !== "unsupported";
  const granted = popupPermission === "granted" && desktopPopups;
  const denied = popupPermission === "denied";

  const onEnablePopups = async () => {
    if (denied || busy) return;
    setBusy(true);
    try {
      await enableDesktopPopups();
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={soundMuted ? "New-email alerts — sound is off" : "New-email alerts"}
          aria-label="New-email alert settings"
          className="w-8 h-8 rounded-md flex items-center justify-center
            text-muted-foreground hover:text-foreground hover:bg-muted/60
            transition-colors duration-150 motion-reduce:transition-none"
        >
          {soundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>New email alerts</DropdownMenuLabel>

        <DropdownMenuCheckboxItem
          checked={!soundMuted}
          onCheckedChange={toggleSound}
          onSelect={(e) => e.preventDefault()}
        >
          Play a sound
        </DropdownMenuCheckboxItem>

        {popupsSupported && (
          denied ? (
            <DropdownMenuItem disabled className="text-xs">
              <BellOff className="w-3.5 h-3.5 mr-2 shrink-0" />
              Desktop popups blocked — allow notifications in your browser&apos;s site settings
            </DropdownMenuItem>
          ) : (
            <DropdownMenuCheckboxItem
              checked={granted}
              disabled={busy || granted}
              onCheckedChange={onEnablePopups}
              onSelect={(e) => e.preventDefault()}
            >
              {granted
                ? <BellRing className="w-3.5 h-3.5 mr-2 shrink-0" />
                : <Bell className="w-3.5 h-3.5 mr-2 shrink-0" />}
              Desktop popups
            </DropdownMenuCheckboxItem>
          )
        )}

        {inboxEntries.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-normal text-xs text-muted-foreground">
              Which inboxes alert me
            </DropdownMenuLabel>
            {inboxEntries.map((entry) => (
              <DropdownMenuCheckboxItem
                key={entry.key}
                checked={isInboxAlerting(entry.key)}
                onCheckedChange={() => toggleInbox(entry.key)}
                onSelect={(e) => e.preventDefault()}
              >
                <span className="flex flex-col">
                  <span>{entry.label}</span>
                  {entry.note && (
                    <span className="text-[10px] text-muted-foreground leading-tight">
                      {entry.note}
                    </span>
                  )}
                </span>
              </DropdownMenuCheckboxItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

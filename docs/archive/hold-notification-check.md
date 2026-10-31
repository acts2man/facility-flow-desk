# hold-notification-check (disabled)

The live edge function now returns HTTP 410 and sends no email.
`hold-notification-check.v65.ts.txt` is the original version 65 source, byte for byte. It is not deployed; it is kept for the notice wording.

## App code that still assumes the automatic send

None of these call the function, but each assumes something sends the notices on its own. After the 410, nothing does.

- `src/components/billing/HoldHistory.jsx`: the discharge upload sets `return_notification_sent: false` ("trigger return notification now"). The badges "48h notification sent" / return notification sent only change if something stamps those flags.
- `src/components/billing/HoldEventDialog.jsx`: editing a returned hold resets `notification_sent` and `return_notification_sent` to `false`, and Mark Returned / Override Return reset `return_notification_sent` to `false`, expecting a resend.
- `src/components/system/AutomationHealthMonitor.jsx`: the "MasterCare Hold Notification Checker" tile flags active MasterCare holds over 48h with `notification_sent = false`. These holds will keep appearing there.
- `src/pages/CRMDocumentation.jsx`: still says `holdNotificationCheck` "is a scheduled automation that monitors active holds and fires emails".

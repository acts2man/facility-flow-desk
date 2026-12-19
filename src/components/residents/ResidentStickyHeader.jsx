import React from "react";
import { User, Pencil, ArrowRightLeft, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import ResidentStatusBadge from "@/components/residents/ResidentStatusBadge";
import { calcAge } from "@/lib/residentStatus";
import SignedImage from "@/components/ui/SignedImage";
import ZoomablePhoto from "@/components/residents/ZoomablePhoto";

/**
 * Condensed resident identity bar, pinned while the full header is scrolled off.
 *
 * Positioning: sticky INSIDE Layout's `<main overflow-y-auto>`, so the bar pins
 * to the top of the scroll container and therefore sits BELOW the app
 * header/nav by construction — no fixed offsets to keep in sync, no chance of
 * covering the nav. z-20 keeps it under every portalled overlay (dialogs,
 * dropdowns, selects and the global search results are all z-50).
 *
 * `-top-6` (not `top-0`) cancels Layout's `<main class="p-6">` padding: Chromium
 * clamps a sticky element to the scroll container's CONTENT box, so `top-0`
 * pins the bar 24px below the nav and leaves a strip of scrolled content
 * showing through above it. Verified in Chromium — with `-top-6` the bar's top
 * edge lands exactly on the nav's bottom edge. If Layout's main padding ever
 * changes, this offset has to change with it.
 *
 * The wrapper is intentionally zero-height so the bar never occupies flow space
 * or shifts the page; the inner row overflows it and paints over the scrolled
 * content, which is exactly what a pinned overlay bar should do.
 *
 * Visibility is driven entirely by the `visible` prop (see useScrolledPast) —
 * this component never reads scroll position itself.
 *
 * Deliberately omitted, per spec: facility address, Move-In Date, DOB, LLC ID,
 * At This Home Since, Health Summary, Health Flags, Responsible Party.
 */
export default function ResidentStickyHeader({
  visible,
  resident,
  assignments = [],
  activeFacility,
  activeRoom,
  activeBed,
  activeBillingProfile,
  onEdit,
  onTransfer,
  onFaceSheet,
  canTransfer = false,
}) {
  if (!resident) return null;

  const fullName = [resident.first_name, resident.middle_name, resident.last_name]
    .filter(Boolean).join(" ");
  const age = calcAge(resident.date_of_birth);

  // Same condensed placement string the full header builds.
  const placementStr = activeFacility
    ? `${activeFacility.name}${activeRoom ? ` · Room ${activeRoom.room_number}` : ""}${activeBed ? ` · Bed ${activeBed.bed_label}` : ""}`
    : null;

  return (
    // print:hidden — a pinned screen affordance must never land in printed
    // output. (The resident Face Sheet is a separate route and is unaffected.)
    <div className="sticky -top-6 max-md:-top-4 z-20 h-0 print:hidden" aria-hidden={!visible}>
      <div
        // `inert` while hidden keeps the bar's buttons out of the tab order —
        // opacity-0 alone would leave them keyboard-focusable. Kept mounted
        // (rather than unmounted) so the fade-out actually plays.
        {...(visible ? {} : { inert: "" })}
        className={`-mx-6 px-6 max-md:-mx-4 max-md:px-4 h-14 flex items-center gap-3 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 shadow-sm transition-all duration-200 ease-out ${
          visible
            ? "opacity-100 translate-y-0"
            : "opacity-0 -translate-y-2 pointer-events-none"
        }`}
      >
        {/* Avatar — same image + same placeholder treatment as the full header. */}
        <div className="shrink-0">
          {resident.profile_image_url ? (
            <ZoomablePhoto src={resident.profile_image_url} alt={fullName}>
              <SignedImage
                src={resident.profile_image_url}
                alt={fullName}
                className="w-9 h-9 rounded-full object-cover border border-border"
              />
            </ZoomablePhoto>
          ) : (
            <div className="w-9 h-9 rounded-full bg-primary/20 flex items-center justify-center">
              <User className="w-4 h-4 text-primary" />
            </div>
          )}
        </div>

        {/* Identity. min-w-0 lets the name truncate instead of wrapping — the
            bar stays exactly one line at every width. */}
        <div className="flex items-center gap-2 min-w-0 max-md:flex-1">
          <span className="font-bold text-foreground truncate">{fullName}</span>
          {age !== null && (
            <span className="text-sm text-muted-foreground shrink-0 max-md:hidden">Age {age}</span>
          )}
        </div>

        <div className="shrink-0">
          <ResidentStatusBadge assignments={assignments} />
        </div>

        {/* Payer + placement drop out on narrow viewports so the avatar, name,
            pill and actions always fit on the single line. */}
        {activeBillingProfile?.payer_name && (
          <span className="hidden lg:block text-xs text-muted-foreground shrink-0">
            Payer: <span className="font-medium text-foreground">{activeBillingProfile.payer_name}</span>
          </span>
        )}
        {placementStr && (
          <span className="hidden lg:block text-xs text-muted-foreground truncate min-w-0">
            {placementStr}
          </span>
        )}

        {/* Actions — same handlers as the quick-actions bar above. */}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          {canTransfer && (
            <Button size="sm" variant="outline" className="hidden xl:inline-flex" onClick={onTransfer}>
              <ArrowRightLeft className="w-3.5 h-3.5 mr-1.5" />Transfer
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onEdit}>
            <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit
          </Button>
          <Button size="sm" variant="outline" className="max-md:hidden" onClick={onFaceSheet}>
            <FileText className="w-3.5 h-3.5 mr-1.5" />Face Sheet
          </Button>
        </div>
      </div>
    </div>
  );
}

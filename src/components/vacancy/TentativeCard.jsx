import React from "react";
import { Link } from "react-router-dom";
import { TENTATIVE_STYLE } from "@/lib/tentativeHold";

// A lead's tentative hold, as its OWN card in the room's bed grid (next to the
// real bed tiles, which keep their colors). Styled like a resident card but
// sky blue with a dashed border and a TENTATIVE pill where the payer pill sits.
// Display only: never an assignment, never counted as occupied, never part of
// openings or the room Mismatch flag.
// The top-left label names the ROOM only ("Rm 1"); a chosen bed shows only as
// the label's hover tooltip ("Prefers Bed A"), so a card next to an occupied
// bed never reads as a second booking of that bed.
export default function TentativeCard({ hold, placeText, placeTitle = null }) {
  return (
    <Link
      to={`/leads/${hold.leadId}`}
      className="relative rounded-xl overflow-hidden border-2 border-dashed block shadow-sm hover:opacity-90"
      style={{ background: TENTATIVE_STYLE.background, borderColor: TENTATIVE_STYLE.border }}
      title="Tentative hold from a lead. Not moved in, not an assignment."
    >
      <div
        className="absolute top-2 left-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full max-w-[60%] truncate"
        style={{ background: "rgba(2,132,199,0.12)", color: TENTATIVE_STYLE.text }}
        title={placeTitle || undefined}
      >
        {placeText}
      </div>
      <div
        className="absolute top-2 right-2 text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-tight text-white"
        style={{ background: TENTATIVE_STYLE.border }}
      >
        TENTATIVE
      </div>
      <div className="flex flex-col items-center justify-center gap-1.5 px-3 pt-8 pb-4 min-h-[130px]">
        <div
          className="w-14 h-14 rounded-full flex items-center justify-center border-2 border-dashed font-bold text-lg"
          style={{ borderColor: TENTATIVE_STYLE.border, color: TENTATIVE_STYLE.text, background: "rgba(255,255,255,0.7)" }}
        >
          {hold.initials}
        </div>
        <p className="font-semibold text-sm leading-tight text-center" style={{ color: TENTATIVE_STYLE.text }}>{hold.name}</p>
        {hold.statusLabel && (
          <span
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full leading-tight text-center border"
            style={{ borderColor: TENTATIVE_STYLE.border, color: TENTATIVE_STYLE.text, background: "#ffffff" }}
          >
            {hold.statusLabel}
          </span>
        )}
        <p className={`text-[11px] leading-tight ${hold.overdue ? "font-semibold text-amber-700" : ""}`} style={hold.overdue ? undefined : { color: TENTATIVE_STYLE.text }}>
          {hold.moveInText}{hold.overdue ? " · overdue" : ""}
        </p>
        {hold.sameBedCount > 1 && (
          <p className="text-[10px] font-bold text-amber-700">{hold.sameBedCount} leads holding this bed</p>
        )}
      </div>
    </Link>
  );
}

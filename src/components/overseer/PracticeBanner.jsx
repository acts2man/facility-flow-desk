import React from "react";

export const PRACTICE_BANNER_TEXT = "PRACTICE HOME - nothing here is real and nothing is sent to anyone";

export default function PracticeBanner() {
  return (
    <div role="status" className="rounded-md border-2 border-amber-500 bg-amber-100 px-4 py-2 text-center text-sm font-bold text-amber-900">
      {PRACTICE_BANNER_TEXT}
    </div>
  );
}

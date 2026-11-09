import React from "react";
import { Link } from "react-router-dom";
import { UNKNOWN_RESIDENT } from "@/lib/bedLeasePayoutActions";

/**
 * A resident's name for the payout panels. When the name could not be resolved
 * it shows "Unknown resident" as a link to the resident record (so staff can
 * look them up) — never the id itself.
 */
export default function ResidentNameLabel({ id, name, className = "" }) {
  if (name === UNKNOWN_RESIDENT && id) {
    return (
      <Link
        to={`/residents/${id}`}
        className={`text-primary hover:underline ${className}`}
        title="Name not found here — open the resident record"
        onClick={e => e.stopPropagation()}
      >
        {UNKNOWN_RESIDENT}
      </Link>
    );
  }
  return <span className={className}>{name || UNKNOWN_RESIDENT}</span>;
}

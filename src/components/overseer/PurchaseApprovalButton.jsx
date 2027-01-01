import React, { createContext, useContext } from "react";
import { ShoppingCart } from "lucide-react";
import { purchaseApprovalHref, showsPurchaseButton } from "@/lib/purchaseApprovalLink";

/**
 * The home the walkthrough on screen is for. GuidedVisit and WalkthroughForm provide it; the Practice Home provides null, so no
 * button shows there (a practice visit sends nothing to anyone).
 */
export const PurchaseHomeContext = createContext(null);

/**
 * "Ask to buy" on a walkthrough answer marked Needs attention or Not met. It opens the ordinary approval request form in a new tab,
 * prefilled (category, home, title, what she found); she types the cost and presses Create. The walkthrough tab stays where it was.
 * Props: item, answer, person (row name, for a per-resident item), isRepairItem.
 */
export default function PurchaseApprovalButton({ item, answer = {}, person = null, isRepairItem = false }) {
  const homeNumber = useContext(PurchaseHomeContext);
  if (!showsPurchaseButton(answer?.status, homeNumber)) return null;
  const href = purchaseApprovalHref({ homeNumber, itemLabel: item?.label, note: answer?.note, person, isRepairItem });
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="wt-ask-to-buy"
      className="inline-flex items-center gap-2 h-11 px-3 rounded-md border border-emerald-400 bg-emerald-50 text-emerald-900 text-sm font-medium hover:bg-emerald-100"
    >
      <ShoppingCart className="h-4 w-4" /> Ask to buy (send for approval with the cost)
    </a>
  );
}

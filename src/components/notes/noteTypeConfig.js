/**
 * Display config for the five resident note types. Color-coded badges shared by
 * the composer chips, feed cards, and dashboard widget.
 */
import { Stethoscope, Receipt, AlertTriangle, Building2, Lock } from "lucide-react";

export const NOTE_TYPE_CONFIG = {
  care: {
    label: "Care",
    color: "bg-blue-50 text-blue-700 border-blue-200",
    dot: "bg-blue-500",
    icon: Stethoscope,
  },
  billing_general: {
    label: "Billing — General",
    color: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dot: "bg-emerald-500",
    icon: Receipt,
  },
  billing_collections: {
    label: "Billing — Collections",
    color: "bg-amber-50 text-amber-800 border-amber-200",
    dot: "bg-amber-500",
    icon: AlertTriangle,
  },
  administrative: {
    label: "Administrative",
    color: "bg-purple-50 text-purple-700 border-purple-200",
    dot: "bg-purple-500",
    icon: Building2,
  },
  internal: {
    label: "Internal",
    color: "bg-gray-100 text-gray-600 border-gray-200",
    dot: "bg-gray-400",
    icon: Lock,
  },
};

export function noteTypeLabel(type) {
  return NOTE_TYPE_CONFIG[type]?.label || type;
}

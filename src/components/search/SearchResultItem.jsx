import React from "react";
import { CommandItem } from "@/components/ui/command";
import {
  Users, UserPlus, FileText, Building2, Bed, UserCog, AlertTriangle, CreditCard, FolderOpen, Receipt, Phone, Landmark, LayoutDashboard, ChevronRight,
} from "lucide-react";

const GROUP_ICON = {
  residents: Users,
  leads: UserPlus,
  pages: LayoutDashboard,
  facilities: Building2,
  rooms: Bed,
  staff: UserCog,
  incidents: AlertTriangle,
  billing_profiles: CreditCard,
  documents: FolderOpen,
  invoices: Receipt,
  payments: Landmark,
  checks: Landmark,
  responsible_parties: Phone,
  billing_contacts: Phone,
  lead_contacts: Phone,
  recent: ChevronRight,
  quick: ChevronRight,
};

function pickIcon(groupKey) {
  return GROUP_ICON[groupKey] || FileText;
}

export default function SearchResultItem({ result, groupKey, onSelect }) {
  const Icon = pickIcon(groupKey);
  return (
    <CommandItem
      value={result.id}
      onSelect={() => onSelect(result.path, { label: result.label, section: result.sublabel })}
      className="cursor-pointer flex items-center gap-3"
    >
      <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="text-sm text-foreground truncate">{result.label}</div>
        {result.sublabel ? (
          <div className="text-xs text-muted-foreground truncate">{result.sublabel}</div>
        ) : null}
      </div>
    </CommandItem>
  );
}

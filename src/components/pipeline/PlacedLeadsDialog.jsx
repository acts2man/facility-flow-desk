import React from "react";
import { useNavigate, Link } from "react-router-dom";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { User, ExternalLink } from "lucide-react";
import { format } from "date-fns";

const CARE_COLORS = {
  low:        "bg-emerald-50 text-emerald-700",
  medium:     "bg-amber-50 text-amber-700",
  high:       "bg-orange-50 text-orange-700",
  dementia:   "bg-purple-50 text-purple-700",
  palliative: "bg-red-50 text-red-700",
};

export default function PlacedLeadsDialog({ open, onOpenChange, leads = [] }) {
  const navigate = useNavigate();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Placed Leads ({leads.length})</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {leads.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No placed leads yet.</p>
          ) : (
            leads.map(lead => (
              <div
                key={lead.id}
                className="flex items-center gap-3 p-3 rounded-lg border border-border hover:bg-muted/50 cursor-pointer transition-colors"
                onClick={() => { onOpenChange(false); navigate(`/activation/${lead.converted_resident_id}`); }}
              >
                <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <User className="w-4 h-4 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold truncate">{lead.first_name} {lead.last_name}</p>
                    <Link
                      to={`/leads/${lead.id}`}
                      onClick={(e) => { e.stopPropagation(); onOpenChange(false); }}
                      className="flex-shrink-0 text-muted-foreground hover:text-primary transition-colors"
                      title="View lead detail"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    {lead.care_level && (
                      <Badge variant="outline" className={`text-xs capitalize ${CARE_COLORS[lead.care_level] || ""}`}>
                        {lead.care_level}
                      </Badge>
                    )}
                    {lead.date_of_birth && (
                      <span className="text-xs text-muted-foreground">
                        DOB {format(new Date(lead.date_of_birth), "MM/dd/yy")}
                      </span>
                    )}
                  </div>
                  {lead.assigned_agent && (
                    <p className="text-xs text-muted-foreground mt-0.5">Agent: {lead.assigned_agent}</p>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
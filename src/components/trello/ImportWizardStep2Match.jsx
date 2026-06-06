/**
 * Step 2 — Match to CRM Records
 * For each resident_profile and caregiver_profile card,
 * show the suggested match and let the user confirm/change/create-new.
 */
import React from "react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CheckCircle2, PlusCircle, AlertTriangle, User, UserCog } from "lucide-react";

function MatchRow({ card, extractedData, existingRecords, matchDecision, onChangeDecision, entityType }) {
  const { firstName, lastName, matchKey, dob } = extractedData;
  const fullName = `${firstName} ${lastName}`.trim();

  // Find suggested match by name similarity
  const suggested = existingRecords.find(r => {
    const rKey = entityType === "resident"
      ? `${(r.first_name || "").toLowerCase()}|${(r.last_name || "").toLowerCase()}`
      : `${(r.first_name || "").toLowerCase()}|${(r.last_name || "").toLowerCase()}`;
    return rKey === matchKey || rKey.startsWith(matchKey.split("|")[0] + "|" + matchKey.split("|")[1]);
  });

  const decision = matchDecision[card.id] || (suggested ? { type: "match", id: suggested.id } : { type: "create" });


  const getName = (r) => entityType === "resident"
    ? `${r.first_name || ""} ${r.last_name || ""}`.trim()
    : `${r.first_name || ""} ${r.last_name || ""}`.trim();

  return (
    <div className="border border-border rounded-lg p-4 mb-3">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <div className={`p-2 rounded-full ${entityType === "resident" ? "bg-blue-100" : "bg-purple-100"}`}>
            {entityType === "resident"
              ? <User className="w-4 h-4 text-blue-600" />
              : <UserCog className="w-4 h-4 text-purple-600" />
            }
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground">{fullName || card.name}</p>
            <p className="text-xs text-muted-foreground">List: {card.listName}</p>
            {dob && <p className="text-xs text-muted-foreground">DOB: {dob}</p>}
            {extractedData.diagnosis && <p className="text-xs text-muted-foreground">Dx: {extractedData.diagnosis}</p>}
          </div>
        </div>

        <div className="flex flex-col gap-1.5 shrink-0 min-w-56">
          {/* Action selector */}
          <Select
            value={decision.type === "match" ? decision.id : decision.type}
            onValueChange={val => {
              if (val === "skip") {
                onChangeDecision(card.id, { type: "skip" });
              } else if (val === "create") {
                onChangeDecision(card.id, { type: "create" });
              } else {
                onChangeDecision(card.id, { type: "match", id: val });
              }
            }}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="skip">
                <span className="flex items-center gap-1.5 text-gray-500">— Skip (do nothing)</span>
              </SelectItem>
              <SelectItem value="create">
                <span className="flex items-center gap-1.5 text-emerald-700"><PlusCircle className="w-3.5 h-3.5" />Create New</span>
              </SelectItem>
              {existingRecords.map(r => (
                <SelectItem key={r.id} value={r.id}>{getName(r)}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Status badge */}
          {decision.type === "match" ? (
            <span className="flex items-center gap-1 text-xs text-emerald-700 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Matched to existing record
            </span>
          ) : decision.type === "skip" ? (
            <span className="flex items-center gap-1 text-xs text-gray-500 font-medium">
              — Skipped, will not be imported
            </span>
          ) : (
            <span className="flex items-center gap-1 text-xs text-blue-700 font-medium">
              <PlusCircle className="w-3.5 h-3.5" />
              Will create new {entityType}
            </span>
          )}

          {/* Auto-matched indicator */}
          {suggested && decision.type === "match" && decision.id === suggested.id && (
            <Badge variant="outline" className="text-xs w-fit bg-emerald-50 text-emerald-700 border-emerald-200">
              Auto-matched
            </Badge>
          )}
          {!suggested && decision.type === "create" && (
            <Badge variant="outline" className="text-xs w-fit bg-blue-50 text-blue-700 border-blue-200">
              No existing match found
            </Badge>
          )}
        </div>
      </div>

      {/* Data preview */}
      <div className="mt-3 pt-3 border-t border-border flex flex-wrap gap-3">
        {extractedData.profileImage && (
          <Badge className="text-xs bg-blue-50 text-blue-700 border border-blue-200">📷 Profile photo found</Badge>
        )}
        {(extractedData.docs || []).length > 0 && (
          <Badge className="text-xs bg-orange-50 text-orange-700 border border-orange-200">📄 {extractedData.docs.length} doc(s)</Badge>
        )}
        {(extractedData.checklists || []).length > 0 && (
          <Badge className="text-xs bg-gray-100 text-gray-700 border border-gray-200">☑ {(extractedData.checklists || []).reduce((s,c) => s + (c.items || []).length, 0)} checklist items</Badge>
        )}
        {(extractedData.behaviorFlags || []).length > 0 && (
          <Badge className="text-xs bg-red-50 text-red-700 border border-red-200">⚠ {(extractedData.behaviorFlags || []).join(", ")}</Badge>
        )}
        {extractedData.allergies && (
          <Badge className="text-xs bg-lime-50 text-lime-700 border border-lime-200">🌿 Allergy noted</Badge>
        )}
      </div>
    </div>
  );
}

export default function ImportWizardStep2Match({
  classifiedCards,
  extractedMap,
  residents,
  staff,
  matchDecisions,
  onChangeDecision,
  onBack,
  onNext,
}) {
  const residentCards = classifiedCards.filter(c => c.destinationType === "resident_profile");
  const staffCards = classifiedCards.filter(c => c.destinationType === "caregiver_profile");
  const otherCount = classifiedCards.length - residentCards.length - staffCards.length;

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground mb-1">Step 2: Match to CRM Records</h2>
        <p className="text-sm text-muted-foreground">
          Confirm which existing CRM record each card maps to, or choose to create a new one.
          {otherCount > 0 && ` (${otherCount} non-person cards will be imported as facility data.)`}
        </p>
      </div>

      {residentCards.length > 0 && (
        <div className="mb-8">
          <h3 className="text-sm font-bold uppercase tracking-wider text-blue-700 mb-3">
            Resident Cards ({residentCards.length})
          </h3>
          {residentCards.map(card => (
            <MatchRow
              key={card.id}
              card={card}
              extractedData={extractedMap[card.id] || {
                firstName: card.name.split(" ")[0],
                lastName: card.name.split(" ").slice(1).join(" "),
                matchKey: card.name.toLowerCase().replace(/\s+/g, "|"),
                dob: null, diagnosis: null, docs: [], checklists: [],
                behaviorFlags: [], allergies: null, profileImage: null,
              }}
              existingRecords={residents}
              matchDecision={matchDecisions}
              onChangeDecision={onChangeDecision}
              entityType="resident"
            />
          ))}
        </div>
      )}

      {staffCards.length > 0 && (
        <div className="mb-8">
          <h3 className="text-sm font-bold uppercase tracking-wider text-purple-700 mb-3">
            Caregiver/Staff Cards ({staffCards.length})
          </h3>
          {staffCards.map(card => (
            <MatchRow
              key={card.id}
              card={card}
              extractedData={extractedMap[card.id] || {
                firstName: card.name.split(" ")[0],
                lastName: card.name.split(" ").slice(1).join(" "),
                matchKey: card.name.toLowerCase().replace(/\s+/g, "|"),
                dob: null, docs: [], checklists: [], behaviorFlags: [],
                allergies: null, profileImage: null, email: null, phone: null,
              }}
              existingRecords={staff}
              matchDecision={matchDecisions}
              onChangeDecision={onChangeDecision}
              entityType="staff"
            />
          ))}
        </div>
      )}

      {residentCards.length === 0 && staffCards.length === 0 && (
        <div className="text-center py-12 text-muted-foreground">
          <AlertTriangle className="w-8 h-8 mx-auto mb-2" />
          <p className="text-sm">No person cards found. All cards will be imported as facility data.</p>
        </div>
      )}

      <div className="flex justify-between mt-6">
        <button onClick={onBack} className="px-5 py-2 border border-border rounded-md text-sm hover:bg-accent transition-colors">
          ← Back
        </button>
        <button onClick={onNext} className="px-6 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:bg-primary/90 transition-colors">
          Next: Review Import Plan →
        </button>
      </div>
    </div>
  );
}
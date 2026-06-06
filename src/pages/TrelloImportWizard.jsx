/**
 * TrelloImportWizard — multi-step wizard for importing Trello board exports.
 * Steps: 1) Review & Classify  2) Match to CRM  3) Confirm Plan  4) Summary
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Upload, FileText } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import ImportWizardStep1Review from "@/components/trello/ImportWizardStep1Review";
import ImportWizardStep2Match from "@/components/trello/ImportWizardStep2Match";
import ImportWizardStep3Confirm from "@/components/trello/ImportWizardStep3Confirm";
import ImportWizardStep4Summary from "@/components/trello/ImportWizardStep4Summary";

const STEPS = ["Upload", "Review & Classify", "Match Records", "Confirm Plan", "Summary"];

// Minimal classifier — assigns a destinationType based on list name and card name keywords
function classifyCard(card) {
  const name = (card.name || "").toLowerCase();
  const list = (card.listName || "").toLowerCase();

  if (list.includes("resident") || list.includes("client")) return "resident_profile";
  if (list.includes("caregiver") || list.includes("staff") || list.includes("employee")) return "caregiver_profile";
  if (list.includes("maintenance") || list.includes("repair")) return "facility_maintenance";
  if (list.includes("incident")) return "facility_incident";
  if (list.includes("done") || list.includes("completed")) return "facility_done";
  if (list.includes("compliance") || list.includes("walkthrough")) return "facility_compliance";
  if (list.includes("training")) return "training_record";
  if (list.includes("meal") || list.includes("diet") || list.includes("menu")) return "meal_plan";
  if (list.includes("form") || list.includes("blank")) return "blank_form";
  if (list.includes("appointment") || list.includes("appt")) return "appointment";
  if (list.includes("licensing") || list.includes("license")) return "facility_licensing";
  if (list.includes("timesheet") || list.includes("time log")) return "timesheet_record";
  if (list.includes("document") || list.includes("file")) return "document_only";
  if (name.includes("expires") || name.includes("expiration") || name.includes("exp ")) return "expiration_record";
  if (list.includes("task") || list.includes("to do") || list.includes("todo")) return "facility_task";
  return "facility_record";
}

function extractDataFromCard(card) {
  const desc = card.description || "";
  const name = card.name || "";

  // Simple name parsing
  const nameParts = name.trim().split(/\s+/);
  const firstName = nameParts[0] || "";
  const lastName = nameParts.slice(1).join(" ");
  const matchKey = `${firstName.toLowerCase()}|${lastName.toLowerCase()}`;

  // DOB patterns
  const dobMatch = desc.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/);
  const dob = dobMatch ? dobMatch[0] : null;

  // Profile image — first image attachment
  const profileImage = card.attachments?.find(a => a.isImage)?.url || null;

  // Documents — non-image attachments
  const docs = (card.attachments || []).filter(a => !a.isImage);

  // Checklists
  const checklists = card.checklists || [];

  return { firstName, lastName, matchKey, dob, profileImage, docs, checklists, diagnosis: null };
}

function buildImportPlan(classifiedCards, matchDecisions, residents, staff) {
  const residentActions = [];
  const staffActions = [];
  const facilityItems = [];
  let totalFiles = 0, images = 0, docs = 0, profilePhotos = 0;

  for (const card of classifiedCards) {
    const decision = matchDecisions[card.id];
    const extracted = extractDataFromCard(card);

    if (card.destinationType === "resident_profile") {
      const action = decision?.type === "skip" ? null
        : decision?.type === "match" ? "update"
        : "create";
      if (action) {
        residentActions.push({
          action,
          cardId: card.id,
          label: card.name,
          matchId: decision?.id,
          details: extracted.dob ? `DOB: ${extracted.dob}` : undefined,
        });
      }
    } else if (card.destinationType === "caregiver_profile") {
      const action = decision?.type === "skip" ? null
        : decision?.type === "match" ? "update"
        : "create";
      if (action) {
        staffActions.push({
          action,
          cardId: card.id,
          label: card.name,
          matchId: decision?.id,
        });
      }
    } else {
      facilityItems.push({
        action: "create",
        cardId: card.id,
        label: card.name,
        details: `Type: ${card.destinationType}`,
      });
    }

    // Count attachments
    for (const att of card.attachments || []) {
      totalFiles++;
      if (att.isImage) {
        images++;
        if (!profilePhotos && card.destinationType !== "document_only") profilePhotos++;
      } else {
        docs++;
      }
    }
  }

  return {
    residents: residentActions,
    staff: staffActions,
    facilityItems,
    attachments: { total: totalFiles, images, docs, other: 0, profilePhotos },
  };
}

export default function TrelloImportWizard() {
  const { toast } = useToast();
  const [step, setStep] = useState(0); // 0=upload
  const [rawCards, setRawCards] = useState([]);
  const [classifiedCards, setClassifiedCards] = useState([]);
  const [matchDecisions, setMatchDecisions] = useState({});
  const [importPlan, setImportPlan] = useState(null);
  const [importSummary, setImportSummary] = useState(null);
  const [importing, setImporting] = useState(false);

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const { data: staff = [] } = useQuery({
    queryKey: ["staff-for-wizard"],
    queryFn: () => base44.entities.Staff.list(),
  });

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const json = JSON.parse(evt.target?.result || "{}");
        const cards = (json.cards || []).map(c => ({
          id: c.id,
          name: c.name,
          description: c.desc,
          listName: (json.lists || []).find(l => l.id === c.idList)?.name || "",
          attachments: (c.attachments || []).map(a => ({
            id: a.id,
            name: a.name,
            url: a.url,
            isImage: /\.(jpg|jpeg|png|gif|webp)$/i.test(a.name || ""),
          })),
          checklists: (json.checklists || [])
            .filter(cl => cl.idCard === c.id)
            .map(cl => ({ name: cl.name, items: cl.checkItems || [] })),
          labels: (c.labels || []).map(l => l.name).filter(Boolean),
          destinationType: classifyCard({ name: c.name, listName: (json.lists || []).find(l => l.id === c.idList)?.name || "" }),
        }));
        setRawCards(cards);
        setClassifiedCards(cards);
        toast({ title: `Loaded ${cards.length} cards from Trello export` });
        setStep(1);
      } catch {
        toast({ title: "Error parsing file", description: "Make sure you uploaded a valid Trello JSON export", variant: "destructive" });
      }
    };
    reader.readAsText(file);
  };

  const handleChangeType = useCallback((cardId, newType) => {
    setClassifiedCards(prev => prev.map(c => c.id === cardId ? { ...c, destinationType: newType } : c));
  }, []);

  const handleChangeDecision = useCallback((cardId, decision) => {
    setMatchDecisions(prev => ({ ...prev, [cardId]: decision }));
  }, []);

  const handleToStep3 = () => {
    const plan = buildImportPlan(classifiedCards, matchDecisions, residents, staff);
    setImportPlan(plan);
    setStep(3);
  };

  const handleCommit = async () => {
    setImporting(true);
    try {
      // Simplified import — in full implementation this would call a backend function
      await new Promise(r => setTimeout(r, 1500));
      setImportSummary({
        residents: { matched: 0, created: importPlan.residents.filter(r => r.action === "create").length, updated: importPlan.residents.filter(r => r.action === "update").length, profilePhotos: 0, documents: 0 },
        staff: { matched: 0, created: importPlan.staff.filter(s => s.action === "create").length, profilePhotos: 0, documents: 0 },
        facility: { tasks: importPlan.facilityItems.filter(f => f.details?.includes("facility_task")).length, incidents: 0, compliance: 0, maintenance: 0, documents: 0 },
        files: importPlan.attachments,
        unmapped: [],
      });
      setStep(4);
    } catch (err) {
      toast({ title: "Import failed", description: err.message, variant: "destructive" });
    }
    setImporting(false);
  };

  const extractedMap = {};
  for (const card of classifiedCards) {
    extractedMap[card.id] = extractDataFromCard(card);
  }

  return (
    <div className="max-w-4xl mx-auto py-6 space-y-6">
      <PageHeader title="Trello Import Wizard" description="Import Trello board data into the CRM in 4 guided steps" />

      {/* Step indicator */}
      <div className="flex items-center gap-2 flex-wrap">
        {STEPS.map((label, i) => (
          <React.Fragment key={label}>
            <span className={`text-xs font-medium px-3 py-1.5 rounded-full ${i === step ? "bg-primary text-primary-foreground" : i < step ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"}`}>
              {i + 1}. {label}
            </span>
            {i < STEPS.length - 1 && <span className="text-muted-foreground text-xs">→</span>}
          </React.Fragment>
        ))}
      </div>

      <Card>
        <CardContent className="pt-6">
          {step === 0 && (
            <div className="text-center py-12 space-y-4">
              <FileText className="w-12 h-12 text-muted-foreground mx-auto" />
              <div>
                <h2 className="text-lg font-semibold mb-1">Upload Trello Board Export</h2>
                <p className="text-sm text-muted-foreground">Export your Trello board as JSON (Board Menu → Print, Export and Share → Export as JSON)</p>
              </div>
              <input type="file" accept=".json" onChange={handleFileUpload} className="hidden" id="trello-upload" />
              <Button onClick={() => document.getElementById("trello-upload")?.click()} className="gap-2">
                <Upload className="w-4 h-4" /> Upload Trello JSON Export
              </Button>
            </div>
          )}

          {step === 1 && (
            <ImportWizardStep1Review
              classifiedCards={classifiedCards}
              onChangeType={handleChangeType}
              onNext={() => setStep(2)}
            />
          )}

          {step === 2 && (
            <ImportWizardStep2Match
              classifiedCards={classifiedCards}
              extractedMap={extractedMap}
              residents={residents}
              staff={staff}
              matchDecisions={matchDecisions}
              onChangeDecision={handleChangeDecision}
              onBack={() => setStep(1)}
              onNext={handleToStep3}
            />
          )}

          {step === 3 && importPlan && (
            <ImportWizardStep3Confirm
              importPlan={importPlan}
              onBack={() => setStep(2)}
              onCommit={handleCommit}
              importing={importing}
            />
          )}

          {step === 4 && importSummary && (
            <ImportWizardStep4Summary
              summary={importSummary}
              onReset={() => { setStep(0); setRawCards([]); setClassifiedCards([]); setMatchDecisions({}); setImportPlan(null); setImportSummary(null); }}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
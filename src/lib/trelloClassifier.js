/**
 * Trello Card Classifier for Abounding Peace import.
 * Classifies each card into a destination type and extracts structured data.
 */

const RESIDENT_LIST_KEYWORDS = ["client", "resident", "intake", "admission", "care plan", "care profile", "client list", "current client", "active client"];
const STAFF_LIST_KEYWORDS = ["staff", "caregiver", "employee", "timesheet", "time sheet", "workforce", "personnel"];
const MAINTENANCE_LIST_KEYWORDS = ["maintenance", "repair", "fix", "work order"];
const COMPLIANCE_LIST_KEYWORDS = ["compliance", "inspection", "lpa", "licensing", "walkthrough", "audit", "lic", "complaint"];
const TASK_LIST_KEYWORDS = ["to do", "todo", "task", "follow up", "follow-up", "pending", "action item"];
const INCIDENT_LIST_KEYWORDS = ["incident", "unusual", "allegation", "complaint", "accident", "emergency"];

const DOC_TYPE_MAP = {
  "lic 602": "lic_602",
  "lic602": "lic_602",
  "lic 603": "form_603",
  "lic603": "form_603",
  "lic 625": "form_604",
  "lic625": "form_604",
  "dnr": "other",
  "admission agreement": "other",
  "appraisal": "rate_justification",
  "support plan": "other",
  "discharge": "discharge_paperwork",
  "mc scorecard": "mc_scorecard",
  "rate justification": "rate_justification",
};

// Cards that are meta/board-management and should be skipped entirely
export function isTrelloMetaCard(card) {
  const nameLower = (card.name || "").toLowerCase();
  const descLower = (card.description || "").toLowerCase();
  const combined = nameLower + " " + descLower;
  return (
    /rules (and|&) expectations/i.test(combined) ||
    /do not add.*already created/i.test(combined) ||
    /for (the )?trello board/i.test(combined) ||
    nameLower.startsWith("rules for") ||
    nameLower.startsWith("how to use")
  );
}

export function classifyCard(card) {
  const listLower = (card.listName || "").toLowerCase().trim();
  const nameLower = (card.name || "").toLowerCase();
  const descLower = (card.description || "").toLowerCase();
  const combined = listLower + " " + nameLower + " " + descLower;

  // ── Training: YouTube links or card name contains "training" ────────────
  if (
    /youtube\.com|youtu\.be/i.test(combined) ||
    nameLower.includes("training") ||
    descLower.includes("youtube.com") || descLower.includes("youtu.be")
  ) {
    return "training_record";
  }

  // ── Appointments ────────────────────────────────────────────────────────
  if (
    listLower.includes("appointment") ||
    nameLower.includes("appointment") ||
    /\bappt\b/i.test(nameLower)
  ) {
    return "appointment";
  }

  // ── Facility Licensing ──────────────────────────────────────────────────
  if (
    listLower.includes("licens") ||
    nameLower.includes("licens") ||
    /\blic\s*\d{3}\b|\blic\s*\d{4}\b/i.test(nameLower)
  ) {
    return "facility_licensing";
  }

  // ── Exact list-name matches (highest priority) ──────────────────────────

  // Meals & Diet Menus
  if (listLower.includes("meal") || listLower.includes("diet menu")) {
    return "meal_plan";
  }

  // Staff Association Confirmation
  if (listLower.includes("staff association")) {
    return "staff_association";
  }

  // Blank Forms
  if (listLower.includes("blank form")) {
    return "blank_form";
  }

  // Training
  if (listLower.includes("training") || listLower.includes("orientation") || listLower.includes("in-service")) {
    return "training_record";
  }

  // Timesheets (actual Trello list name: "Time Sheet")
  if (listLower.includes("timesheet") || listLower.includes("time sheet") || listLower === "time sheet") {
    return "timesheet_record";
  }

  // "Things That Are Done" / completed tasks list
  if (listLower.includes("things that are done") || listLower === "done" || listLower.includes("completed")) {
    return "facility_done";
  }

  // Weekly Walkthrough / Compliance
  if (listLower.includes("walkthrough") || listLower.includes("weekly walkthrough")) {
    return "facility_compliance";
  }

  // Maintenance list (any list whose name contains "maintenance")
  if (listLower.includes("maintenance")) {
    return "facility_maintenance";
  }

  // To Do list
  if (listLower === "to do" || listLower === "todo" || listLower.startsWith("to do")) {
    return "facility_task";
  }

  // Staff Information / All Staff Associated
  if (listLower.includes("staff information") || listLower.includes("all staff") ||
      STAFF_LIST_KEYWORDS.some(k => listLower.includes(k))) {
    return "caregiver_profile";
  }

  // Client / Resident Information
  if (listLower.includes("client information") || listLower.includes("facility information") ||
      RESIDENT_LIST_KEYWORDS.some(k => listLower.includes(k))) {
    if (listLower.includes("facility information")) return "facility_record";
    return "resident_profile";
  }

  // ── Fallback heuristics ──────────────────────────────────────────────────

  // Card name looks like a person (First Last)
  const looksLikePerson = /^[A-Z][a-z]+ [A-Z][a-z]+/.test(card.name) &&
    !listLower.includes("maintenance") &&
    !listLower.includes("to do");

  if (looksLikePerson) {
    if (/dob|date of birth|diagnosis|condition|allerg|medication|admit|move.?in/i.test(combined)) {
      return "resident_profile";
    }
    if (/lic\s*50|lic\s*30|lic\s*31|cpr|first aid|transfer|health screen/i.test(combined)) {
      return "caregiver_profile";
    }
    return "resident_profile";
  }

  // Compliance / Inspection keywords in card name/desc
  if (COMPLIANCE_LIST_KEYWORDS.some(k => listLower.includes(k)) ||
      /lpa|lic\s*\d{3}|inspection|visit|walkthrough/i.test(combined)) {
    return "facility_compliance";
  }

  // Maintenance keywords in card name
  if (MAINTENANCE_LIST_KEYWORDS.some(k => nameLower.includes(k))) {
    return "facility_maintenance";
  }

  // Incident keywords
  if (INCIDENT_LIST_KEYWORDS.some(k => listLower.includes(k)) ||
      /incident|allegation|unusual|fall|elopement|awol|hospitali/i.test(combined)) {
    return "facility_incident";
  }

  // Task / To-Do keywords
  if (TASK_LIST_KEYWORDS.some(k => listLower.includes(k))) {
    return "facility_task";
  }

  // Documents only
  if (card.attachments.length > 0 && !card.description && !card.checklists.length) {
    return "document_only";
  }

  // Expiration / renewal
  if (/expir|renew|ends|due date|expires/i.test(combined)) {
    return "expiration_record";
  }

  return "facility_record";
}

export function extractResidentData(card) {
  const text = card.description || "";
  const name = card.name.trim();

  // Parse name
  const nameParts = name.split(/\s+/);
  const firstName = nameParts[0] || "";
  const lastName = nameParts.slice(1).join(" ") || "";

  // Extract DOB
  const dobMatch = text.match(/(?:dob|date of birth|born)[:\s]*([0-9]{1,2}[\/-][0-9]{1,2}[\/-][0-9]{2,4})/i);
  const dob = dobMatch ? dobMatch[1] : null;

  // Extract move-in date
  const moveInMatch = text.match(/(?:admit|admission|move.?in|start date)[:\s]*([0-9]{1,2}[\/-][0-9]{1,2}[\/-][0-9]{2,4})/i);
  const moveIn = moveInMatch ? moveInMatch[1] : null;

  // Extract room number
  const roomMatch = text.match(/(?:room|rm)[:\s#]*([A-Za-z0-9]+)/i) || card.name.match(/\broom\s*([A-Za-z0-9]+)\b/i);
  const roomNumber = roomMatch ? roomMatch[1] : null;

  // Extract rate
  const rateMatch = text.match(/(?:rate|ssi|ssp|payment)[:\s$]*([0-9,]+\.?[0-9]*)/i);
  const rate = rateMatch ? rateMatch[1] : null;

  // Extract diagnoses
  const diagMatch = text.match(/(?:diagnosis|diagnos[ei]s|dx|condition)[:\s]*([^\n]+)/i);
  const diagnosis = diagMatch ? diagMatch[1].trim() : null;

  // Extract allergies
  const allergyMatch = text.match(/(?:allerg[yi]|food allergy|med allergy)[:\s]*([^\n]+)/i);
  const allergies = allergyMatch ? allergyMatch[1].trim() : null;

  // Labels to flags
  const labels = card.labels || [];
  const behaviorFlags = labels.filter(l => ["BEHAVIOR", "AWOL", "GUIDELINES ONLY"].includes(l));
  const dietFlags = labels.filter(l => ["SPECIAL DIET", "FOOD/ MED ALLERGY"].includes(l));

  // Profile image: first image attachment that looks like a photo
  const images = card.attachments.filter(a => a.isImage);
  const profileImage = images.length > 0 ? images[0] : null;
  const additionalImages = images.slice(1);

  // Documents
  const docs = card.attachments.filter(a => a.isDoc);

  // Health summary from full description
  const healthSummary = text.length > 20 ? text.substring(0, 2000) : null;

  // Determine match key
  const matchKey = `${firstName.toLowerCase()}|${lastName.toLowerCase()}`;

  return {
    firstName,
    lastName,
    matchKey,
    dob,
    moveIn,
    roomNumber,
    rate,
    diagnosis,
    allergies,
    behaviorFlags,
    dietFlags,
    profileImage,
    additionalImages,
    docs,
    healthSummary,
    rawDescription: text,
    checklists: card.checklists,
    members: card.members,
    labels: card.labels,
    due: card.due,
    allAttachments: card.attachments,
  };
}

export function extractStaffData(card) {
  const name = card.name.trim();
  const nameParts = name.split(/\s+/);
  const firstName = nameParts[0] || "";
  const lastName = nameParts.slice(1).join(" ") || "";
  const text = card.description || "";

  const phoneMatch = text.match(/(?:phone|cell|tel)[:\s]*([0-9\-\(\)\s]{7,})/i);
  const phone = phoneMatch ? phoneMatch[1].trim() : null;

  const emailMatch = text.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0] : null;

  const roleMatch = text.match(/(?:role|position|title)[:\s]*([^\n]+)/i);
  const role = roleMatch ? roleMatch[1].trim().toLowerCase() : "caregiver";

  // Normalize role
  const normalizedRole = role.includes("admin") || role.includes("manager") ? "admin"
    : role.includes("caregiver") || role.includes("care") ? "caregiver"
    : "caregiver";

  const images = card.attachments.filter(a => a.isImage);
  const profileImage = images.length > 0 ? images[0] : null;
  const docs = card.attachments.filter(a => a.isDoc);

  return {
    firstName,
    lastName,
    matchKey: `${firstName.toLowerCase()}|${lastName.toLowerCase()}`,
    phone,
    email,
    role: normalizedRole,
    profileImage,
    docs,
    checklists: card.checklists,
    rawDescription: text,
    allAttachments: card.attachments,
  };
}

export function guessDocumentType(filename) {
  const lower = (filename || "").toLowerCase();
  for (const [key, val] of Object.entries(DOC_TYPE_MAP)) {
    if (lower.includes(key)) return val;
  }
  return "other";
}

export function classifyAllCards(cards) {
  return cards
    .filter(card => !isTrelloMetaCard(card))
    .map(card => ({
      ...card,
      destinationType: classifyCard(card),
    }));
}
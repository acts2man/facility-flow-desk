// Training pair that shares work: the forms the other person started and has not finished, with a button to finish one.
// One person holds a form at a time (the database refuses saves from anyone else), so nobody overwrites anybody. Draws nothing when there are none.
import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { pairForms, takeOverForm, forgetLocalDraft } from "@/lib/overseerPairApi";

const SCORECARD = { resident: "Resident", facility: "Facility", staff: "Staff" };
export function formLabel(f) {
  const home = f.home_number ? `Home #${f.home_number}` : f.home_name || "Home";
  const what = f.kind === "mar_check" ? "MAR check" : f.kind === "scorecard" ? `${SCORECARD[f.scorecard_kind] || ""} scorecard`.trim() : "walkthrough";
  return `${home} ${what}`;
}
const storage = () => { try { return window.localStorage; } catch { return null; } };

export default function PairFormsList({ userId, onChanged }) {
  const [forms, setForms] = useState([]);
  const [asking, setAsking] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [taken, setTaken] = useState(null);
  const load = useCallback(async () => { setForms(await pairForms()); }, []);
  useEffect(() => { load(); }, [load]);

  async function take(f) {
    setBusy(true); setMsg("");
    const r = await takeOverForm(f);
    setBusy(false); setAsking(null);
    if (!r.ok) { setMsg(r.error); load(); return; }
    forgetLocalDraft(storage(), userId, f);
    setTaken(f);
    load(); onChanged?.();
  }

  if (!forms.length && !taken && !msg) return null;
  return (
    <div className="space-y-2" data-testid="pair-forms">
      {taken && (
        <p className="text-sm rounded-lg border p-3" role="status">
          You now have the {formLabel(taken)}.{" "}
          {taken.kind === "walkthrough"
            ? "Open it from that home on this page."
            : <Link className="underline" to={`/care-home?facility_id=${encodeURIComponent(taken.facility_id)}`}>Open the home to finish it.</Link>}
        </p>
      )}
      {msg && <p role="alert" className="text-sm text-red-600">{msg}</p>}
      {forms.map((f) => (
        <div key={f.form_id} className="rounded-lg border p-3 text-sm space-y-2">
          <div><span className="font-medium">{formLabel(f)}</span>: started by {f.started_by || "the other overseer"}, {f.answered} answered</div>
          {asking === f.form_id ? (
            <div className="space-y-2">
              <p>
                You will get everything {f.started_by || "the other overseer"} already saved. They can't add to it until they take it back,
                so check they are not in the middle of it. Anything their phone has not sent yet will not come over.
              </p>
              <div className="flex gap-2">
                <Button className="min-h-[44px]" disabled={busy} onClick={() => take(f)}>Yes, I'll finish it</Button>
                <Button className="min-h-[44px]" variant="outline" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <Button className="min-h-[44px]" variant="outline" onClick={() => { setMsg(""); setAsking(f.form_id); }}>Finish this one</Button>
          )}
        </div>
      ))}
    </div>
  );
}

import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Lightbulb } from "lucide-react";
import PhotoCapture from "./PhotoCapture";
import MaintenanceRoutePicker from "./MaintenanceRoutePicker";
import {
  STATUS_ORDER, STATUS_LABELS, showsHint, itemBlocker, NO_FULL_NAMES_WARNING, showsRouteChoice, pickedRoute, statusPatch,
} from "@/lib/overseerWalkthroughLogic";

const STATUS_STYLE = {
  met: "bg-green-600 hover:bg-green-700 text-white",
  needs_attention: "bg-amber-500 hover:bg-amber-600 text-white",
  not_met: "bg-red-600 hover:bg-red-700 text-white",
  na: "bg-slate-500 hover:bg-slate-600 text-white",
};

/** Props: item, answer, walkthroughId, onChange(patch), disabled. */
export default function WalkthroughItemRow({ item, answer = {}, walkthroughId, onChange, disabled = false }) {
  const status = answer.status;
  const photos = answer.photo_paths || [];
  const blocker = itemBlocker(item, answer);
  const urgentOn = answer.urgent ?? false;
  return (
    <div className="rounded-lg border p-3 space-y-3" data-item-id={item.id}>
      <p className="font-medium text-sm">{item.label}</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {STATUS_ORDER.map((s) => (
          <Button
            key={s}
            type="button"
            disabled={disabled}
            aria-pressed={status === s}
            onClick={() => onChange(statusPatch(item, answer, s))}
            className={`h-12 text-sm ${status === s ? STATUS_STYLE[s] : "bg-muted text-foreground hover:bg-muted/70"}`}
          >
            {STATUS_LABELS[s]}
          </Button>
        ))}
      </div>

      {showsHint(status) && (item.looks_like || item.check_text || item.then_text) && (
        <div className="rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm space-y-1">
          <div className="flex items-center gap-1 font-semibold text-yellow-900"><Lightbulb className="h-4 w-4" /> Hint</div>
          {item.looks_like && <p><span className="font-semibold">Looks like:</span> {item.looks_like}</p>}
          {item.check_text && <p><span className="font-semibold">Check:</span> {item.check_text}</p>}
          {item.then_text && <p><span className="font-semibold">Then:</span> {item.then_text}</p>}
        </div>
      )}

      {showsRouteChoice(item, answer) && (
        <MaintenanceRoutePicker
          value={pickedRoute(answer)}
          disabled={disabled}
          onChange={(route) => onChange({ maintenance_route: route })}
        />
      )}

      {item.per_resident && (
        <div className="space-y-1">
          <Input
            value={answer.resident_label || ""}
            disabled={disabled}
            maxLength={40}
            placeholder="First name or room"
            onChange={(e) => onChange({ resident_label: e.target.value })}
            aria-label="First name or room"
          />
          <p className="text-xs text-amber-700">{NO_FULL_NAMES_WARNING}</p>
        </div>
      )}

      <Textarea
        value={answer.note || ""}
        disabled={disabled}
        rows={2}
        placeholder="Note (optional)"
        onChange={(e) => onChange({ note: e.target.value })}
      />

      <PhotoCapture
        walkthroughId={walkthroughId}
        paths={photos}
        disabled={disabled}
        onChange={(p) => onChange({ photo_paths: p })}
        label={item.photo_requirement === "required" ? "Take photo (required)" : "Take photo"}
      />
      {blocker && <p role="alert" className="text-xs font-medium text-red-600">{blocker}</p>}

      <label className={`flex items-center gap-2 text-sm rounded px-2 py-1 ${item.ask_urgent ? "bg-red-50 border border-red-200" : ""}`}>
        <input
          type="checkbox"
          checked={!!urgentOn}
          disabled={disabled}
          onChange={(e) => onChange({ urgent: e.target.checked })}
        />
        Unsafe right now?
      </label>
    </div>
  );
}

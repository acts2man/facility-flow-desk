import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { BLOCK_OUTSIDE_CLOSE } from "@/components/common/DiscardGuard";
import {
  setFixedBy, vendorQueue, vendorJobs, recordWorkOrder, listWorkOrders, recordVendorBill, translateToSpanish, signPhotoPaths, signAttachmentUrls, requestRoute, listVendors,
} from "@/lib/overseerMaintenanceApi";
import {
  OTHER_VALUE, SELF_VALUE, fixedByValue, parseFixedByChoice, fixedByChip, suggestionFor, defaultSelectedJobs,
  groupJobsByHome, workOrderFileName, workOrderBlockedReason, buildBillLines, fmtMoney, repairHomeLabel, jobPhotoKeys,
} from "@/lib/vendorRouting";

import { LANGUAGES, collectTranslatable, makeTranslator, jobHeading } from "@/lib/workOrderLanguage";

const BTN = "max-md:min-h-[44px]";

function Shell({ title, subtitle, onClose, busy, children, footer }) {
  const isMobile = useIsMobile();
  const onOpenChange = (o) => { if (!o && !busy) onClose(); };
  if (isMobile) {
    return (
      <MobileBottomSheet open onOpenChange={onOpenChange} blockOutsideClose title={title} subtitle={subtitle}
        footer={<div className="flex w-full gap-3 flex-wrap [&>*]:flex-1">{footer}</div>}>
        {children}
      </MobileBottomSheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent {...BLOCK_OUTSIDE_CLOSE} className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {subtitle && <DialogDescription>{subtitle}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter className="gap-2 flex-wrap">{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Small photo thumbnails for one repair. urls = { path: signedUrl } signed once for the whole list. */
export function RepairPhotoStrip({ paths, closedPath, urls }) {
  const list = [...(paths || []), ...(closedPath ? [closedPath] : [])].filter((p) => urls?.[p]);
  if (!list.length) return null;
  return (
    <div className="flex gap-2 flex-wrap" data-testid="repair-photos">
      {list.map((p) => (
        <a key={p} href={urls[p]} target="_blank" rel="noreferrer" className="block">
          <img src={urls[p]} alt={p === closedPath ? "Photo of the finished fix" : "Walkthrough photo"}
            className="h-16 w-16 object-cover rounded border" loading="lazy" />
        </a>
      ))}
    </div>
  );
}

const CHIP_TONE = {
  ok: "border-green-400 bg-green-50 text-green-800",
  warn: "border-amber-400 bg-amber-50 text-amber-800",
  info: "border-sky-400 bg-sky-50 text-sky-800",
};

export function FixedByChip({ repair }) {
  const chip = fixedByChip(repair);
  if (!chip) return null;
  return <Badge variant="outline" className={CHIP_TONE[chip.tone]} data-testid="fixed-by-chip">{chip.label}</Badge>;
}

/** "Who's fixing this?": I'll handle it, a listed vendor, or Other with a typed name. */
export function FixedByRow({ repair, vendors, onChanged }) {
  const [value, setValue] = useState(fixedByValue(repair));
  const [other, setOther] = useState(repair.fixed_by === "vendor" && !repair.maint_vendor_id ? repair.vendor_other_name || "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setValue(fixedByValue(repair));
    setOther(repair.fixed_by === "vendor" && !repair.maint_vendor_id ? repair.vendor_other_name || "" : "");
  }, [repair.fixed_by, repair.maint_vendor_id, repair.vendor_other_name]);
  const suggestion = suggestionFor(repair);

  async function save(v, otherName) {
    const choice = parseFixedByChoice(v, otherName);
    if (choice.error) { setError(choice.error); return; }
    setBusy(true);
    setError("");
    const res = await setFixedBy(repair.task_id, choice.fixedBy, choice.vendorId, choice.otherName);
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    onChanged?.();
  }

  function onPick(v) {
    setValue(v);
    setError("");
    if (v !== OTHER_VALUE) save(v, "");
  }

  return (
    <div className="space-y-1" data-testid="fixed-by-row">
      <div className="flex gap-2 flex-wrap items-center">
        <Label className="text-sm font-medium">Who's fixing this?</Label>
        <Select value={value} onValueChange={onPick} disabled={busy}>
          <SelectTrigger className={`w-60 ${BTN}`} aria-label="Who's fixing this?"><SelectValue placeholder="Choose..." /></SelectTrigger>
          <SelectContent>
            <SelectItem value={SELF_VALUE}>I'll handle it</SelectItem>
            {(vendors || []).map((v) => (
              <SelectItem key={v.id} value={`v:${v.id}`}>{v.name}{v.specialty ? ` (${v.specialty})` : ""}{v.contact_phone ? ` - ${v.contact_phone}` : ""}</SelectItem>
            ))}
            <SelectItem value={OTHER_VALUE}>Other (type the name)</SelectItem>
          </SelectContent>
        </Select>
        {suggestion && (
          <Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onPick(`v:${suggestion.id}`)}>
            Suggested: {suggestion.name}
          </Button>
        )}
      </div>
      {value === OTHER_VALUE && (
        <div className="flex gap-2 flex-wrap items-center">
          <Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Vendor name" maxLength={80}
            className={`w-60 ${BTN}`} aria-label="Other vendor name" />
          <Button size="sm" className={BTN} disabled={busy || !other.trim()} onClick={() => save(OTHER_VALUE, other)}>Save</Button>
        </div>
      )}
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    </div>
  );
}

function todayText(lang = "en") {
  return new Date().toLocaleDateString(lang === "es" ? "es-US" : "en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
}

async function deliverPdf(doc, fileName, mode) {
  if (mode === "share" && typeof navigator !== "undefined" && navigator.share && typeof File !== "undefined") {
    const file = new File([doc.output("blob")], fileName, { type: "application/pdf" });
    if (!navigator.canShare || navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: fileName });
        return "share";
      } catch (e) {
        if (e?.name === "AbortError") return "cancelled";
      }
    }
  }
  doc.save(fileName);
  return "download";
}

/** Pick a vendor -> tick jobs -> Download or Share the PDF; the CRM records it as sent and opens a 7-day follow-up. */
function WorkOrderDialog({ vendor, onClose, onDone }) {
  const [jobs, setJobs] = useState([]);
  const [info, setInfo] = useState(null);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [lang, setLang] = useState("en");

  useEffect(() => {
    let alive = true;
    vendorJobs(vendor.vendor_id, vendor.other_name).then((r) => {
      if (!alive) return;
      if (r.ok) { setJobs(r.jobs || []); setInfo(r.vendor || null); setSelected(defaultSelectedJobs(r.jobs)); }
      else setError(r.error);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [vendor.vendor_id, vendor.other_name]);

  const picked = useMemo(() => jobs.filter((j) => selected.includes(j.task_id)), [jobs, selected]);
  const blocked = workOrderBlockedReason({ selectedCount: picked.length, busy });

  async function makePdf(orderNo, mode) {
    const { buildWorkOrderPdf, loadPhotos } = await import("@/lib/vendorWorkOrderPdf");
    const paths = picked.flatMap((j) => j.photo_paths || []);
    const attachments = picked.flatMap((j) => j.request_photo_urls || []);
    const [signedPaths, signedAttachments] = await Promise.all([signPhotoPaths(paths, 600), signAttachmentUrls(attachments, 600)]);
    const urlByPath = { ...signedPaths, ...signedAttachments };
    const photos = await loadPhotos(Object.values(urlByPath));
    const name = info?.name || vendor.vendor_name;
    const homes = groupJobsByHome(picked);
    let translate = (x) => x;
    if (lang === "es") {
      const texts = collectTranslatable(homes, info);
      const tr = texts.length ? await translateToSpanish(texts) : { ok: true, translations: [] };
      if (!tr.ok) throw new Error(tr.error);
      translate = makeTranslator(texts, tr.translations);
    }
    const doc = buildWorkOrderPdf({ orderNo, vendor: { ...info, name }, homes,
      photoUrlByPath: urlByPath, photos, dateText: todayText(lang), lang, translate });
    return deliverPdf(doc, workOrderFileName(name, orderNo), mode);
  }

  async function send(mode) {
    setBusy(true);
    setError("");
    try {
      let orderNo = done?.order_no;
      if (!orderNo) {
        const res = await recordWorkOrder(vendor.vendor_id, vendor.other_name, picked.map((j) => j.task_id), mode);
        if (!res.ok) { setError(res.error); setBusy(false); return; }
        orderNo = res.order_no;
        setDone(res);
      }
      await makePdf(orderNo, mode);
    } catch (e) {
      setError(lang === "es" && e?.message
        ? `The work order was saved. ${e.message}`
        : "The work order was saved but the PDF could not be made. Press Download again.");
    }
    setBusy(false);
  }

  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const homes = groupJobsByHome(jobs);
  const footer = done ? (
    <>
      <Button variant="outline" className={BTN} disabled={busy} onClick={() => send("download")}>Download again</Button>
      <Button className={BTN} disabled={busy} onClick={() => onDone()}>Done</Button>
    </>
  ) : (
    <>
      <Button variant="outline" className={BTN} disabled={busy} onClick={onClose}>Cancel</Button>
      <Button variant="outline" className={BTN} disabled={!!blocked} onClick={() => send("download")}>{busy ? "Working..." : "Download PDF"}</Button>
      <Button className={BTN} disabled={!!blocked} onClick={() => send("share")}>{busy ? "Working..." : "Share PDF"}</Button>
    </>
  );
  return (
    <Shell title={`Work order: ${vendor.vendor_name}`} subtitle={[vendor.contact_phone && `Phone: ${vendor.contact_phone}`, vendor.payment_note && `How we pay them: ${vendor.payment_note}`].filter(Boolean).join(". ") || undefined}
      onClose={done ? onDone : onClose} busy={busy} footer={footer}>
      <div className="space-y-3">
        {loading && <p className="text-sm text-muted-foreground">Loading jobs...</p>}
        <fieldset className="rounded border p-2" disabled={busy}>
          <legend className="px-1 text-sm font-medium">Language of the PDF</legend>
          <div className="flex gap-4 flex-wrap">
            {LANGUAGES.map((l) => (
              <label key={l.value} className="flex items-center gap-2 text-sm py-1 max-md:min-h-[44px]">
                <input type="radio" name="work-order-language" value={l.value} checked={lang === l.value} onChange={() => setLang(l.value)} />
                {l.label}
              </label>
            ))}
          </div>
          {lang === "es" && <p className="text-xs text-muted-foreground">The jobs are translated to Spanish. The English original prints in small gray text under each job.</p>}
        </fieldset>
        {done && (
          <p className="text-sm text-green-800 bg-green-50 border border-green-300 rounded p-2" role="status">
            Work order #{done.order_no} saved with {done.count} job{done.count === 1 ? "" : "s"}. Each repair now shows "Sent", and you have a
            task in 7 days to check the vendor finished.
          </p>
        )}
        {!loading && !jobs.length && !error && <p className="text-sm text-muted-foreground">No open jobs for this vendor.</p>}
        {homes.map((h) => (
          <div key={h.facility_id || "no-home"} className="rounded border p-2 space-y-1">
            <div className="font-medium text-sm">{repairHomeLabel(h)}</div>
            {h.home_address && <div className="text-xs text-muted-foreground">{h.home_address}</div>}
            {h.jobs.map((j) => (
              <label key={j.task_id} className="flex gap-2 items-start text-sm py-1">
                <Checkbox checked={selected.includes(j.task_id)} onCheckedChange={() => toggle(j.task_id)} disabled={!!done || busy}
                  aria-label={j.item_label} />
                <span>
                  {jobHeading(j).headline}{j.urgent ? " (urgent)" : ""}
                  {jobHeading(j).area && <span className="block text-xs text-muted-foreground">Area: {jobHeading(j).area}</span>}
                  <span className="block text-xs text-muted-foreground">
                    {jobPhotoKeys(j).length} photo{jobPhotoKeys(j).length === 1 ? "" : "s"}
                    {j.vendor_sent_at ? " - already sent once" : ""}
                  </span>
                </span>
              </label>
            ))}
          </div>
        ))}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        {blocked && !busy && !done && jobs.length > 0 && <p className="text-xs text-muted-foreground">{blocked}</p>}
        {!done && <p className="text-xs text-muted-foreground">The PDF lists each home's address and phone, what was found, and the photos. Share sends it from your phone (text or email); Download saves it.</p>}
      </div>
    </Shell>
  );
}

/** "Vendor finished: send the bill to accounting" with the cost per home. Makes one task for accounting; pays nothing. */
function BillDialog({ order, onClose, onDone }) {
  const [amounts, setAmounts] = useState({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const homes = order.homes || [];
  const built = buildBillLines(homes, amounts);

  async function submit() {
    if (built.error) { setError(built.error); return; }
    setBusy(true);
    setError("");
    const res = await recordVendorBill(order.id, built.lines, note.trim() || null);
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    onDone();
  }

  const footer = (
    <>
      <Button variant="outline" className={BTN} disabled={busy} onClick={onClose}>Cancel</Button>
      <Button className={BTN} disabled={busy || !!built.error} onClick={submit}>{busy ? "Saving..." : "Send to accounting"}</Button>
    </>
  );
  return (
    <Shell title={`Pay ${order.vendor_name}`} subtitle={`Work order #${order.order_no}${order.payment_note ? `. ${order.payment_note}` : ""}`}
      onClose={onClose} busy={busy} footer={footer}>
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Type what the vendor charged for each home. Accounting gets a task to pay them; nothing is paid from here.</p>
        {homes.map((h) => (
          <div key={h.facility_id || "no-home"} className="flex items-center gap-2">
            <Label className="w-48 text-sm" htmlFor={`amt-${h.facility_id}`}>{repairHomeLabel(h)}</Label>
            <Input id={`amt-${h.facility_id}`} inputMode="decimal" placeholder="$0.00" className={`w-32 ${BTN}`}
              value={amounts[h.facility_id] ?? ""} onChange={(e) => setAmounts((a) => ({ ...a, [h.facility_id]: e.target.value }))} />
          </div>
        ))}
        <div>
          <Label htmlFor="bill-note">Note for accounting (optional, e.g. invoice number)</Label>
          <Textarea id="bill-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {!built.error && <p className="text-sm font-medium">Total: {fmtMoney(built.total)}</p>}
        {(error || built.error) && <p className="text-sm text-muted-foreground" role="alert">{error || built.error}</p>}
      </div>
    </Shell>
  );
}

/** The "Vendor work orders" section on Pio's repair queue: vendors with open jobs, and recent work orders to bill. */
export function VendorWorkOrders({ refreshKey = 0, onChanged }) {
  const [queue, setQueue] = useState([]);
  const [orders, setOrders] = useState([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);
  const [billing, setBilling] = useState(null);

  const load = useCallback(async () => {
    const [q, o] = await Promise.all([vendorQueue(), listWorkOrders()]);
    if (q.ok) { setQueue(q.vendors || []); setError(""); } else { setQueue([]); setError(q.notAvailable ? "" : q.error); }
    setOrders(o.ok ? o.orders || [] : []);
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);

  const unbilled = orders.filter((o) => !o.bill_task_id);
  if (!queue.length && !unbilled.length && !error) return null;
  return (
    <div className="rounded-lg border p-3 space-y-2" data-testid="vendor-work-orders">
      <h4 className="text-sm font-semibold">Vendor work orders</h4>
      {error && <p className="text-sm text-muted-foreground">{error}</p>}
      {queue.map((v) => (
        <div key={`${v.vendor_id || ""}:${v.other_name || ""}`} className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm">
            <span className="font-medium">{v.vendor_name}</span>{" "}
            <span className="text-muted-foreground">{v.open_jobs} open job{v.open_jobs === 1 ? "" : "s"}{v.not_sent ? `, ${v.not_sent} not sent` : ""}</span>
          </div>
          <Button size="sm" variant={v.not_sent ? "default" : "outline"} className={BTN} onClick={() => setOpen(v)}>Make work order</Button>
        </div>
      ))}
      {unbilled.length > 0 && (
        <div className="space-y-1 pt-1">
          <div className="text-xs font-medium text-muted-foreground">Sent, not billed yet</div>
          {unbilled.map((o) => (
            <div key={o.id} className="flex items-center justify-between gap-2 flex-wrap text-sm">
              <span>#{o.order_no} {o.vendor_name} ({o.job_count} job{o.job_count === 1 ? "" : "s"})</span>
              <Button size="sm" variant="outline" className={BTN} onClick={() => setBilling(o)}>Vendor finished: send bill</Button>
            </div>
          ))}
        </div>
      )}
      {open && <WorkOrderDialog vendor={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); onChanged?.(); }} />}
      {billing && <BillDialog order={billing} onClose={() => setBilling(null)} onDone={() => { setBilling(null); load(); }} />}
    </div>
  );
}

/**
 * "Who's fixing this?" on a hand-made Maintenance request (Tasks page). Same choice as a walkthrough repair; the request then shows
 * in the Repairs list (care home > Today) and in Vendor work orders with its attached pictures. Shown only when the caller can
 * route repairs (Maintenance members and leadership); the database checks that again.
 */
export function RequestRoutingPanel({ taskId, canRoute }) {
  const [route, setRoute] = useState(null);
  const [vendors, setVendors] = useState([]);
  const load = useCallback(async () => {
    const res = await requestRoute(taskId);
    setRoute(res.ok ? res : null);
  }, [taskId]);
  useEffect(() => {
    if (!canRoute || !taskId) return;
    load();
    listVendors().then((v) => setVendors(v.ok && Array.isArray(v.vendors) ? v.vendors : []));
  }, [canRoute, taskId, load]);
  if (!canRoute || !route) return null;
  const open = ["pending", "rework", "submitted", "in_progress"].includes(route.status);
  return (
    <div className="rounded border p-2 space-y-2" data-testid="request-routing">
      <div className="flex gap-2 items-center flex-wrap">
        <FixedByChip repair={route} />
        {route.vendor_payment_note && route.fixed_by === "vendor" && (
          <span className="text-xs text-muted-foreground">{route.vendor_payment_note}</span>
        )}
      </div>
      {open && <FixedByRow repair={{ ...route, task_id: taskId }} vendors={vendors} onChanged={load} />}
      {open && route.fixed_by === "vendor" && (
        <p className="text-xs text-muted-foreground">To send it, open any care home, go to Today, and use Make work order under Vendor work orders.</p>
      )}
    </div>
  );
}

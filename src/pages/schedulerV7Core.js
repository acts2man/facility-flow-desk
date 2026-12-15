// ============================================================================
// SSC Care Scheduler (v7) — framework-agnostic core.
//
// Plain JS: the exact v7 markup (SHELL_HTML) and the ported render/interaction
// script (initScheduler), with no React/Supabase imports. The React wrapper
// (SchedulerV7.jsx) injects SHELL_HTML into its root and calls initScheduler
// with a live Supabase-backed `api`; tests can call it with a mock `api`.
// Every rule the script relies on stays scoped under .ssc-sched-v7.
// ============================================================================
// One shared, pure rule for non-standard hours (a pure function — no React /
// Supabase — so it doesn't violate this module's framework-agnostic contract).
// Both boards use the SAME definition of "off-standard" instead of duplicating it.
import { evaluateShiftHours, siblingCoverage } from '@/lib/schedulingIssues';
// Exact markup from ssc-scheduler-v7.html (visible <body>, minus the <script>),
// plus one added floating panel (#editpop) for the name editor.
export const SHELL_HTML = `
<div class="app">
  <div class="bar">
    <div class="brand"></div>
    <div class="controls">
      <div class="controls-top">
        <div class="seg" id="seg"><button data-v="day">Day</button><button data-v="week" class="on">Week</button><button data-v="month">Month</button></div>
        <div class="nb" id="theme" title="Light / dark">◐</div>
      </div>
      <div class="payperiod muted" id="payperiod">Pay period: —</div>
    </div>
  </div>

  <div class="masthead">
    <div class="eyebrow">Sacramento Senior Care · Coverage Operations</div>
    <h1 class="mtitle" id="mtitle">Loading…</h1>
    <div class="msub" id="msub">Loading live schedule…</div>
  </div>

  <div class="toolbar">
    <div class="datebtn" id="datebtn"><span class="cal">▦</span><span class="dlabel" id="dlabel">—</span></div>
    <div class="nb" id="prev">&#8249;</div><div class="nb" id="next">&#8250;</div>
    <div class="search"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="q" placeholder="Search homes or caregivers…"><kbd>/</kbd></div>
    <select class="llcsel" id="llcsel"><option value="">All LLCs</option></select>
    <div class="tbtn" id="fissues"><span>⚠</span>Issues only</div>
    <div class="tbtn" id="copyweek"><span>⟳</span>Copy last week</div>
    <div class="tbtn gold" id="notify"><span>✉</span>Notify caregivers</div>
    <div class="tbtn primary" id="publish"><span>✓</span>Publish</div>
  </div>

  <div class="strip">
    <div class="stat ok"><div class="top"><div><div class="n" id="k-cov">—</div><div class="l">Coverage</div></div><div class="ring" id="k-ring"><i id="k-ring-n">—</i></div></div></div>
    <div class="stat gap"><div class="top"><div><div class="n" id="k-open">—</div><div class="l">Open slots</div></div><div class="ico">◪</div></div></div>
    <div class="stat clash"><div class="top"><div><div class="n" id="k-clash">—</div><div class="l">Flags</div></div><div class="ico">⚠</div></div></div>
    <div class="stat staff"><div class="top"><div><div class="n" id="k-avail">—</div><div class="l">Available</div></div><div class="ico">◐</div></div></div>
  </div>

  <div class="layout" id="layoutgrid">
    <div id="stage"></div>
    <div class="rail" id="railpanels">
      <div class="card"><h3><span class="dot" style="background:var(--ok)"></span>Available staff<span class="add" id="addcg">+ Add</span></h3><div class="pool" id="pool"></div><div class="hint">Only <b>active</b> directory staff appear here. Drag onto any open slot.</div></div>
      <div class="card"><h3><span class="dot" style="background:var(--clash)"></span>Needs attention<span class="cnt" id="attcnt">0</span></h3><div id="attention"></div></div>
    </div>
  </div>
  <div class="foot">Roster is the live <b>staff</b> directory · click a caregiver → contact, notes &amp; unavailability · click <b>✎</b> on a card to re-link a spreadsheet name<span class="keys"><br>
  <kbd class="k">1</kbd>Day <kbd class="k">2</kbd>Week <kbd class="k">3</kbd>Month <kbd class="k">/</kbd>Search <kbd class="k">Esc</kbd>Close</span></div>
</div>
<div class="pop" id="pop"></div>
<div class="pop" id="editpop"></div>
<div class="calpop" id="calpop"></div>
<div class="scrim" id="scrim"></div>
<div class="drawer" id="drawer"></div>
<div class="modal" id="modal"></div>
<div class="toasts" id="toasts"></div>
`;

// ============================================================================
// Live scheduler. Same render/interaction code as the v7 port; the demo data
// section is replaced by Supabase-backed loaders that rebuild the in-memory
// shapes (FAC, A, DIR/DIRMAP, POOL, META, DAYS) per displayed week.
// ============================================================================
export function initScheduler(root, api) {
  var byId = function (id) { return root.querySelector('#' + id); };
  var __listeners = [];
  function __on(type, fn) { document.addEventListener(type, fn); __listeners.push([type, fn]); }
  var disposed = false;

  // ── static presentation helpers (verbatim from v7) ──
  var PAL = ['#2dd4bf', '#3b82f6', '#8b5cf6', '#f59e0b', '#10b981', '#ec4899', '#6366f1', '#14b8a6', '#f97316', '#06b6d4'];
  function hash(n) { var h = 0; for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0; return h; }
  function col(n) { return PAL[hash(n) % PAL.length]; }
  function initials(n) { var p = String(n).trim().split(/\s+/); return (((p[0] || '')[0] || '') + ((p[1] || '')[0] || '')).toUpperCase(); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function avatar(n, sz) { sz = sz || 26; return '<span class="av" data-emp="' + esc(n) + '" style="width:' + sz + 'px;height:' + sz + 'px;font-size:' + (sz * 0.38) + 'px;background:linear-gradient(140deg,' + col(n) + ',' + col(n) + 'cc)">' + esc(initials(n)) + '</span>'; }

  // ── date helpers ──
  var DOW = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  var MO_S = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MO_L = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WD_L = ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  function ymd(d) { var y = d.getFullYear(), m = ('0' + (d.getMonth() + 1)).slice(-2), da = ('0' + d.getDate()).slice(-2); return y + '-' + m + '-' + da; }
  function parseISO(s) { return new Date(s + 'T12:00:00'); }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function saturdayOf(d) { var x = new Date(d.getTime()); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 1) % 7)); return x; }

  // ── live data (rebuilt per week) ──
  var STAFF = [], STAFF_BY_ID = {}, FACS_BY_ID = {}, RANGE = { min: null, max: null };
  var HOMES = [], HOMES_BY_N = {};
  var LLCLABELS = {}, PAYPERIODS = [];
  // facility id -> the LLC's own caregiver-facing name for the document
  // ("Activity Log", "Time Log", ...). Caregivers are 1099 contractors, so the
  // word "timesheet" must never appear in copy shown here; "Timesheet" is only
  // rendered when that LLC's doc_noun is literally that (or is unset).
  var DOCNOUNS = {};
  var DIR = [], DIRMAP = {}, NAMEINFO = {}, FAC = [], DAYS = [], A = {}, POOL = [], META = {};
  var CARDMETA = {}, SLOTUSED = {}, AID_META = {}; // per-cell card meta, used slots, and id→row for undo
  var TODAY = 0, todayCol = -1;
  var realToday = new Date();
  var weekStart = saturdayOf(realToday);
  var loadSeq = 0, llcReady = false, copyBusy = false;
  var MAX_SLOTS = 4; // UNIQUE(facility_id, service_date, slot) → at most 4 per cell

  function ensure(n) { if (!META[n]) META[n] = { notes: [], off: null }; return META[n]; }
  function dirStatus(n) { return DIRMAP[n] ? DIRMAP[n].st : 'unknown'; }
  // DO NOT REHIRE: true when the chip's name resolves to a linked staff member
  // flagged do_not_rehire. Existing shifts are never auto-removed — this only
  // paints them red so a human can pull them by hand.
  function dirDnr(n) { var e = DIRMAP[n]; if (!e || !e.staff_id) return false; var s = STAFF_BY_ID[e.staff_id]; return !!(s && s.dnr); }
  function fac(n) { return FAC.filter(function (f) { return f.n == n; })[0]; }
  // Friendly LLC label (display name) for a stripped code; never shows the bare id.
  function llcLabel(code) { return LLCLABELS[code] || ('LLC-' + code); }
  function dayIndex(iso) { for (var i = 0; i < DAYS.length; i++) if (DAYS[i].iso === iso) return i; return -1; }
  function nextFreeSlot(home, day) { var used = (SLOTUSED[home] && SLOTUSED[home][day]) || {}; for (var s = 1; s <= MAX_SLOTS; s++) if (!used[s]) return s; return 0; }

  // ── derived helpers (verbatim from v7; read the live shapes) ──
  function offOnDay(n, d) { var o = ensure(n).off; if (!o) return false; if (o.scope === 'perm' || o.scope === 'indef') return true; if (o.scope === 'today') return d === o.anchor; if (o.scope === 'week') return true; if (o.scope === 'range') return o.days.indexOf(d) >= 0; return false; }
  function dayMap(d) { var m = {}; FAC.forEach(function (f) { A[f.n][d].forEach(function (n) { (m[n] = m[n] || []).push(f.n); }); }); return m; }
  function isClash(n, d) { var m = dayMap(d); return m[n] && m[n].length > 1; }
  function availableOn(d) { var m = dayMap(d), out = []; POOL.forEach(function (n) { if (!m[n] && !offOnDay(n, d) && dirStatus(n) === 'active') out.push(n); }); return out; }
  function personDays(n) { var c = 0; for (var d = 0; d < 7; d++) { var on = false; FAC.forEach(function (f) { if (A[f.n][d].indexOf(n) >= 0) on = true; }); if (on) c++; } return c; }
  function personHours(n) { return personDays(n) * 12; }
  function personHomes(n) { var hs = {}; FAC.forEach(function (f) { for (var d = 0; d < 7; d++) if (A[f.n][d].indexOf(n) >= 0) hs[f.n] = 1; }); return Object.keys(hs); }
  function scheduledNames() { var s = {}; FAC.forEach(function (f) { for (var d = 0; d < 7; d++) A[f.n][d].forEach(function (n) { s[n] = 1; }); }); return Object.keys(s); }
  function dayStats(d) { var need = 0, filled = 0, open = 0, flag = 0; FAC.forEach(function (f) { need += f.slots; var c = A[f.n][d].length; filled += Math.min(c, f.slots); if (c < f.slots) open += f.slots - c; }); var m = dayMap(d); Object.keys(m).forEach(function (n) { if (m[n].length > 1) flag++; if (dirStatus(n) === 'inactive') flag++; }); return { need: need, filled: filled, open: open, flag: flag }; }
  function weekStats() { var t = { need: 0, filled: 0, open: 0, flag: 0 }; for (var d = 0; d < 7; d++) { var s = dayStats(d); t.need += s.need; t.filled += s.filled; t.open += s.open; t.flag += s.flag; } return t; }

  var toasts = byId('toasts');
  function toast(msg, undoFn, kind) { var el = document.createElement('div'); el.className = 'toast'; var ic = kind === 'warn' ? '<span class="tic" style="background:var(--gap-bg);color:var(--gap)">⚠</span>' : '<span class="tic" style="background:var(--ok-bg);color:var(--ok)">✓</span>'; el.innerHTML = ic + '<span>' + msg + '</span>' + (undoFn ? '<span class="undo">Undo</span>' : ''); toasts.appendChild(el); if (undoFn) el.querySelector('.undo').onclick = function () { undoFn(); el.remove(); render(); }; setTimeout(function () { el.style.opacity = '0'; el.style.transition = '.3s'; setTimeout(function () { el.remove(); }, 320); }, 5400); }
  function snapshot() { var s = { a: {}, off: {} }; FAC.forEach(function (f) { s.a[f.n] = A[f.n].map(function (x) { return x.slice(); }); }); Object.keys(META).forEach(function (n) { s.off[n] = META[n].off; }); return s; }
  function restore(s) { FAC.forEach(function (f) { if (s.a[f.n]) A[f.n] = s.a[f.n].map(function (x) { return x.slice(); }); }); Object.keys(s.off).forEach(function (n) { ensure(n).off = s.off[n]; }); }
  // NOTE: assign/moveStaff persist to Supabase via api.createAssignment /
  // api.removeAssignment and then reload the week. Drop targets that fail
  // idempotency (already-taken slot, off-day, no free slot) short-circuit
  // with a toast — no local mutation.
  function staffIdFor(name) {
    var ni = NAMEINFO[name]; if (ni && ni.staff_id) return ni.staff_id;
    for (var i = 0; i < STAFF.length; i++) if (STAFF[i].name === name) return STAFF[i].id;
    return null;
  }
  function assign(home, d, name) {
    var slot = nextFreeSlot(home, d);
    if (!slot) { toast('All ' + MAX_SLOTS + ' slots filled for Home ' + home + ' · ' + DAYS[d].d, null, 'warn'); return; }
    var f = HOMES_BY_N[home]; if (!f) { toast('Unknown home', null, 'warn'); return; }
    toast(esc(String(name).split(' ')[0]) + ' → Home ' + home + ' · ' + DAYS[d].d + '…');
    api.createAssignment({ facility_id: f.id, service_date: DAYS[d].iso, slot: slot, staff_id: staffIdFor(name), source_name: name })
      .then(function (created) { if (disposed) return; loadWeek(weekStart, function () { var c = isClash(name, d); toast(esc(String(name).split(' ')[0]) + ' → Home ' + home + ' · ' + DAYS[d].d + (c ? ' — now double-booked' : ''), null, c ? 'warn' : 'ok'); promptLinkIfNeeded(created, home, d); }); })
      .catch(function (e) { toast('Could not add — ' + esc((e && e.message) || e), null, 'warn'); });
  }
  function moveStaff(fh, fd, th, td, name, fromAid) {
    if (fh === th && fd === td) return;
    var slot = nextFreeSlot(th, td);
    if (!slot) { toast('All ' + MAX_SLOTS + ' slots filled for Home ' + th + ' · ' + DAYS[td].d, null, 'warn'); return; }
    var f = HOMES_BY_N[th]; if (!f) { toast('Unknown home', null, 'warn'); return; }
    var meta = fromAid ? AID_META[fromAid] : null;
    toast(esc(String(name).split(' ')[0]) + ' moving · H' + fh + ' → H' + th + '…');
    var doCreate = function () {
      return api.createAssignment({ facility_id: f.id, service_date: DAYS[td].iso, slot: slot, staff_id: staffIdFor(name), source_name: name });
    };
    var undo = meta ? function () { api.createAssignment(meta).then(function () { if (!disposed) loadWeek(weekStart); }); } : null;
    var chain = fromAid ? api.removeAssignment(fromAid).then(doCreate) : doCreate();
    chain.then(function () { if (disposed) return; loadWeek(weekStart, function () { toast(esc(String(name).split(' ')[0]) + ' moved · H' + fh + ' → H' + th, undo); }); })
      .catch(function (e) { toast('Could not move — ' + esc((e && e.message) || e), null, 'warn'); loadWeek(weekStart); });
  }

  // ── filters ──
  var query = '', issuesOnly = false, llcFilter = '';
  var sel = byId('llcsel');
  sel.onchange = function () { llcFilter = sel.value; render(); };
  byId('q').addEventListener('input', function () { query = this.value.trim().toLowerCase(); render(); });
  byId('fissues').onclick = function () { issuesOnly = !issuesOnly; this.classList.toggle('on', issuesOnly); render(); };
  function homeVisible(f, scope) { if (llcFilter && f.llc !== llcFilter) return false; if (query) { var hit = ('' + f.n) === query || f.name.toLowerCase().indexOf(query) >= 0; if (!hit) { for (var i = 0; i < scope.length; i++) if (A[f.n][scope[i]].some(function (n) { return String(n).toLowerCase().indexOf(query) >= 0; })) hit = true; } if (!hit) return false; } if (issuesOnly) { var bad = false; scope.forEach(function (d) { if (A[f.n][d].length < f.slots) bad = true; A[f.n][d].forEach(function (n) { if (isClash(n, d) || dirStatus(n) === 'inactive') bad = true; }); (CARDMETA[f.n] && CARDMETA[f.n][d] ? CARDMETA[f.n][d] : []).forEach(function (cm) { if (cm.ns) bad = true; }); }); if (!bad) return false; } return true; }

  // Copy last week → hands the whole operation to api.copyWeek, which carries
  // each source row's real shift times forward +7 days, skips anything already
  // scheduled for the same caregiver+home+date (idempotent — a refresh or a
  // second click can't double-insert), and never slot-hops around the UNIQUE
  // constraint. The control is disabled while the request is in flight.
  var copyBtn = byId('copyweek');
  function setCopyBusy(b) { copyBusy = b; copyBtn.classList.toggle('busy', b); copyBtn.style.pointerEvents = b ? 'none' : ''; copyBtn.style.opacity = b ? '0.55' : ''; }
  copyBtn.onclick = function () {
    if (copyBusy) return; // in-flight guard — ignore repeat clicks
    if (!api.copyWeek) { toast('Copy not available', null, 'warn'); return; }
    var prevStart = addDays(weekStart, -7), prevEnd = addDays(weekStart, -1);
    var tgtStart = weekStart, tgtEnd = addDays(weekStart, 6);
    setCopyBusy(true);
    toast('Copying last week…');
    api.copyWeek(ymd(prevStart), ymd(prevEnd), ymd(tgtStart), ymd(tgtEnd)).then(function (res) {
      setCopyBusy(false);
      if (disposed) return;
      var copied = res.copied || 0, skipped = res.skipped || 0, created = res.createdIds || [];
      loadWeek(weekStart, function () {
        var msg = copied + ' shift' + (copied === 1 ? '' : 's') + ' copied' + (skipped ? ', ' + skipped + ' skipped (already scheduled)' : '');
        toast(msg,
          created.length ? function () {
            Promise.all(created.map(function (id) { return api.removeAssignment(id).catch(function () {}); }))
              .then(function () { if (!disposed) loadWeek(weekStart); });
          } : null,
          copied ? 'ok' : 'warn');
      });
    }).catch(function (e) {
      setCopyBusy(false);
      toast('Could not copy last week — ' + esc((e && e.message) || e), null, 'warn');
      if (!disposed) loadWeek(weekStart);
    });
  };
  // Publish → flip every schedule_assignment in the current week from
  // status='scheduled' to status='published'. Idempotent (re-publishing an
  // already-published week reports 0 newly published).
  byId('publish').onclick = function () {
    var startISO = DAYS[0] && DAYS[0].iso, endISO = DAYS[6] && DAYS[6].iso;
    if (!startISO || !endISO) { toast('Week not loaded yet', null, 'warn'); return; }
    if (!api.publishWeek) { toast('Publish not available', null, 'warn'); return; }
    toast('Publishing week of ' + esc(weekRangeLabel()) + '…');
    api.publishWeek(startISO, endISO).then(function (res) {
      if (disposed) return;
      if (!res.total) { toast('Nothing to publish — no shifts on this week', null, 'warn'); return; }
      var msg = res.published
        ? 'Published ' + res.published + ' shift' + (res.published === 1 ? '' : 's') + (res.alreadyPublished ? ' · ' + res.alreadyPublished + ' already published' : '')
        : 'Week already published (' + res.alreadyPublished + ' shift' + (res.alreadyPublished === 1 ? '' : 's') + ')';
      toast(msg, null, 'ok');
    }).catch(function (e) { toast('Publish failed — ' + esc((e && e.message) || e), null, 'warn'); });
  };

  /* ===== NOTIFY (counts real reachability of linked active staff) ===== */
  var modal = byId('modal'), notifyChan = 'both';
  function closeModal() { modal.classList.remove('on'); byId('scrim').classList.remove('on'); }
  function openNotify() {
    var names = scheduledNames().filter(function (n) { var e = DIRMAP[n]; return e && e.linked && e.st === 'active'; });
    function reach() { var email = 0, text = 0, none = 0; names.forEach(function (n) { var d = DIRMAP[n]; var e = d && d.em, p = d && d.ph; if (notifyChan === 'email') { e ? email++ : none++; } else if (notifyChan === 'text') { p ? text++ : none++; } else { if (e) email++; if (p) text++; if (!e && !p) none++; } }); return { email: email, text: text, none: none }; }
    function draw() {
      var r = reach();
      var msg = 'Hi {first} — here is your schedule for the week of ' + weekRangeLabel() + '.\n\nReply CONFIRM to acknowledge. Questions? Call the office.\n— Sacramento Senior Care';
      modal.innerHTML = '<div class="mh"><div class="mi">✉</div><div><h2>Send schedules to caregivers</h2><p>Message each linked, active caregiver scheduled the week of ' + esc(weekRangeLabel()) + '.</p></div></div>' +
        '<div class="chanrow">' +
        '<div class="chan' + (notifyChan === 'text' ? ' sel' : '') + '" data-c="text"><span class="ci2">💬</span>Text (SMS)</div>' +
        '<div class="chan' + (notifyChan === 'email' ? ' sel' : '') + '" data-c="email"><span class="ci2">✉</span>Email</div>' +
        '<div class="chan' + (notifyChan === 'both' ? ' sel' : '') + '" data-c="both"><span class="ci2">⇄</span>Both</div>' +
        '</div>' +
        '<div class="rsum"><div class="rbox"><div class="v">' + names.length + '</div><div class="k">Scheduled</div></div><div class="rbox"><div class="v">' + (notifyChan === 'email' ? r.email : notifyChan === 'text' ? r.text : (r.email + '/' + r.text)) + '</div><div class="k">' + (notifyChan === 'both' ? 'Email/Text' : 'Reachable') + '</div></div><div class="rbox ' + (r.none ? 'warn' : '') + '"><div class="v">' + r.none + '</div><div class="k">No contact</div></div></div>' +
        (r.none ? '<div class="att" style="margin-bottom:12px"><div class="ic g">⚠</div><div class="b"><div class="t">' + r.none + ' caregiver' + (r.none > 1 ? 's' : '') + ' can’t be reached</div><div class="d">Missing ' + (notifyChan === 'email' ? 'email' : notifyChan === 'text' ? 'phone' : 'phone &amp; email') + ' on the linked staff record — add it to include them.</div></div></div>' : '') +
        '<div class="dsec" style="margin-top:2px">Message preview</div><div class="msgprev">' + esc(msg) + '</div>' +
        '<div class="mactions"><button class="mbtn cancel" id="ncancel">Cancel</button><button class="mbtn send" id="nsend">Send now</button></div>';
      modal.querySelectorAll('.chan').forEach(function (el) { el.onclick = function () { notifyChan = el.getAttribute('data-c'); draw(); }; });
      byId('ncancel').onclick = closeModal;
      // Send via crmSendMessage (Resend email; SMS is not connected). One request per
      // caregiver per channel; failures counted and surfaced in the toast.
      byId('nsend').onclick = function () {
        closeModal();
        if (!api.sendScheduleNotification) { toast('Notify not available', null, 'warn'); return; }
        var label = weekRangeLabel();
        var wanted = notifyChan; // 'text' | 'email' | 'both'
        var jobs = [];
        names.forEach(function (n) {
          var d = DIRMAP[n]; if (!d) return;
          var first = String(n).trim().split(/\s+/)[0] || n;
          // Per-caregiver shift lines for the week.
          var lines = [];
          for (var di = 0; di < 7; di++) {
            var homes = [];
            FAC.forEach(function (f) { if (A[f.n][di].indexOf(n) >= 0) homes.push('Home ' + f.n); });
            if (homes.length) lines.push('• ' + DAYS[di].d + ' ' + DAYS[di].dt + ': ' + homes.join(', '));
          }
          if (!lines.length) return;
          var body = 'Hi ' + first + ' — here is your schedule for the week of ' + label + '.\n\n' + lines.join('\n') + '\n\nReply CONFIRM to acknowledge. Questions? Call the office.\n— Sacramento Senior Care';
          var subject = 'Your schedule · week of ' + label;
          if ((wanted === 'text' || wanted === 'both') && d.ph) jobs.push({ channel: 'text', to_phone: d.ph, subject: subject, body: body, name: n });
          if ((wanted === 'email' || wanted === 'both') && d.em) jobs.push({ channel: 'email', to_email: d.em, subject: subject, body: body, name: n });
        });
        if (!jobs.length) { toast('No reachable caregivers on the selected channel', null, 'warn'); return; }
        toast('Sending ' + jobs.length + ' notification' + (jobs.length === 1 ? '' : 's') + '…');
        var ok = 0, err = 0, i = 0;
        function step() {
          if (i >= jobs.length) {
            toast('Notify sent · ' + ok + ' ok' + (err ? ' · ' + err + ' failed' : ''), null, err ? 'warn' : 'ok');
            return;
          }
          var j = jobs[i++];
          api.sendScheduleNotification({ channel: j.channel, to_email: j.to_email, to_phone: j.to_phone, subject: j.subject, body: j.body })
            .then(function () { ok++; step(); })
            .catch(function () { err++; step(); });
        }
        step();
      };
    }
    draw(); modal.classList.add('on'); byId('scrim').classList.add('on');
  }
  byId('notify').onclick = openNotify;

  var pop = byId('pop');
  function closePop() { pop.style.display = 'none'; }
  __on('click', function (e) { if (!pop.contains(e.target) && !e.target.closest('.slot') && !e.target.closest('.dslot')) closePop(); });

  /* ===== SAME-DAY LINK PROMPT ===== */
  // Links are staged by a scheduled run for shifts starting ~15 hours out, so a
  // caregiver added to the board after that run has passed for their shift never
  // receives one — no email, no portal page, no signed timecard, and nothing on
  // screen saying so. Whenever a new assignment lands inside that window we ask
  // to issue it now. The noun is always the LLC's own (llc_sender.doc_noun).
  function promptLinkIfNeeded(createdRow, home, day) {
    if (!createdRow || !createdRow.staff_id) return; // an empty slot has nobody to email
    if (!api.isInsideLinkWindow(createdRow.shift_start)) return; // the run will still reach it
    var noun = DOCNOUNS[createdRow.facility_id] || 'Timesheet';
    var st = STAFF_BY_ID[createdRow.staff_id];
    var full = (st && st.name) || createdRow.source_name || '';
    var firstName = (st && st.first) || (full ? String(full).trim().split(/\s+/)[0] : '') || 'This caregiver';
    var f = HOMES_BY_N[home];
    var homeLabel = f ? ('Home ' + home + ' · ' + f.name) : '';
    var whenLabel = day != null && DAYS[day] ? (DAYS[day].d + ' ' + DAYS[day].dt) : '';

    modal.innerHTML = '<div class="mh"><div class="mi" style="background:var(--gap-bg);color:var(--gap)">✉</div><div><h2>Send ' + esc(noun) + ' link now?</h2><p>' + esc(firstName) + ' is scheduled within the next 15 hours, so the automatic link run has already passed for this shift. They will not receive a ' + esc(noun) + ' link unless one is sent now.</p></div></div>'
      + '<div class="att" style="margin-bottom:12px"><div class="ic g">⚠</div><div class="b"><div class="t">' + esc(full || firstName) + '</div><div class="d">' + esc(homeLabel) + (homeLabel && whenLabel ? ' · ' : '') + esc(whenLabel) + '</div></div></div>'
      + '<div class="mactions"><button class="mbtn cancel" id="lnkskip">Skip</button><button class="mbtn send" id="lnksend">Send now</button></div>';
    byId('lnkskip').onclick = closeModal; // left unsent — the shift simply has no link
    byId('lnksend').onclick = function () {
      closeModal();
      toast('Sending ' + esc(noun) + ' link…');
      api.sendLinkNow(createdRow.id).then(function (res) {
        if (disposed) return;
        if (res && (res.sent || 0) >= 1) { toast(esc(noun) + ' link sent to ' + esc(firstName), null, 'ok'); return; }
        var why = (res && (res.reason || (res.results && res.results[0] && res.results[0].skipped))) || null;
        toast(esc(api.linkSkipMessage(why, noun)), null, 'warn');
      }).catch(function (e) {
        if (disposed) return;
        toast('Could not send the ' + esc(noun) + ' link — ' + esc((e && e.message) || e), null, 'warn');
      });
    };
    modal.classList.add('on'); byId('scrim').classList.add('on');
  }

  /* ===== ASSIGNMENT WRITES (create / remove) ===== */
  function doAdd(home, day, slot, staffId, sourceName) {
    editpop.style.display = 'none';
    var f = HOMES_BY_N[home]; if (!f) { toast('Unknown home', null, 'warn'); return; }
    toast('Adding “' + esc(shortSN(sourceName)) + '”…');
    api.createAssignment({ facility_id: f.id, service_date: DAYS[day].iso, slot: slot, staff_id: staffId || null, source_name: sourceName }).then(function (created) {
      if (disposed) return;
      loadWeek(weekStart, function () {
        toast('Added “' + esc(shortSN(sourceName)) + '” → Home ' + home + ' · ' + DAYS[day].d, null, 'ok');
        promptLinkIfNeeded(created, home, day);
      });
    }).catch(function (e) { toast('Could not add — ' + esc((e && e.message) || e), null, 'warn'); });
  }
  function doRemove(aid) {
    var meta = AID_META[aid];
    toast('Removing shift…');
    api.removeAssignment(aid).then(function () {
      if (disposed) return;
      loadWeek(weekStart, function () { toast('Shift removed', meta ? function () { api.createAssignment(meta).then(function () { if (!disposed) loadWeek(weekStart); }); } : null); });
    }).catch(function (e) { toast('Could not remove — ' + esc((e && e.message) || e), null, 'warn'); });
  }
  // Show a caregiver's break windows (from the ☕ chip button) without touching
  // the shift. This is the ONLY thing the break button does — it never selects,
  // opens, moves, or removes anything.
  function showBrk(el) {
    var br = el.getAttribute('data-br') || '';
    var manual = el.getAttribute('data-bm') === '1';
    toast((manual ? 'Breaks (manual): ' : 'Breaks: ') + esc(br), null, 'ok');
  }
  // Removing a shift is destructive and effectively un-undoable once the toast
  // clears, so the × button opens a confirmation naming the caregiver, home, and
  // date before anything is deleted. A single stray click can no longer drop a
  // scheduled shift.
  function confirmRemove(aid) {
    var meta = AID_META[aid] || {};
    var f = meta.facility_id ? FACS_BY_ID[meta.facility_id] : null;
    var who = (meta.staff_id && STAFF_BY_ID[meta.staff_id] && STAFF_BY_ID[meta.staff_id].name) || meta.source_name || 'This caregiver';
    var homeLabel = f ? ('Home ' + f.home_number + ' · ' + f.name) : '';
    var whenLabel = '';
    if (meta.service_date) { var dt = parseISO(meta.service_date); whenLabel = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getDay()] + ' ' + MO_S[dt.getMonth()] + ' ' + dt.getDate() + ', ' + dt.getFullYear(); }
    modal.innerHTML = '<div class="mh"><div class="mi" style="background:var(--clash-bg);color:var(--clash)">🗑</div><div><h2>Remove this shift?</h2><p>This permanently removes the scheduled shift. It cannot be undone once the confirmation toast clears.</p></div></div>' +
      '<div class="att" style="margin-bottom:12px"><div class="ic c">⚠</div><div class="b"><div class="t">' + esc(who) + '</div><div class="d">' + esc(homeLabel) + (homeLabel && whenLabel ? ' · ' : '') + esc(whenLabel) + '</div></div></div>' +
      '<div class="mactions"><button class="mbtn cancel" id="rmcancel">Cancel</button><button class="mbtn send" id="rmok" style="background:var(--clash);border-color:var(--clash)">Remove shift</button></div>';
    byId('rmcancel').onclick = closeModal;
    byId('rmok').onclick = function () { closeModal(); doRemove(aid); };
    modal.classList.add('on'); byId('scrim').classList.add('on');
  }
  // Open the staff picker to ADD a caregiver into an open cell (or a free-text
  // off-directory name). Reuses the #427 editor UI (#editpop / .sug list).
  function openAdd(home, day, evt) {
    evt.stopPropagation();
    var free = nextFreeSlot(home, day);
    if (!free) { toast('All ' + MAX_SLOTS + ' slots filled for Home ' + home + ' · ' + DAYS[day].d, null, 'warn'); return; }
    var sorted = STAFF.filter(function (s) { return !s.dnr; }).sort(function (a, b) { var ai = a.st === 'active' ? 0 : 1, bi = b.st === 'active' ? 0 : 1; if (ai !== bi) return ai - bi; return a.name.localeCompare(b.name); }); // DO NOT REHIRE staff are excluded from the picker entirely.
    editpop.innerHTML = '<h4>Add caregiver · Home ' + home + ' · ' + DAYS[day].d + ' ' + DAYS[day].dt + '</h4><div class="editcur">Fills <b>slot ' + free + ' of ' + MAX_SLOTS + '</b>. Pick a staff member, or type an off-directory name.</div><input class="editsearch" id="editsearch" placeholder="Search staff, or type a name…"><div class="editlist" id="editlist"></div>';
    function drawList(f) {
      f = (f || '').trim(); var fl = f.toLowerCase();
      var list = sorted.filter(function (s) { return !fl || s.name.toLowerCase().indexOf(fl) >= 0 || (s.role || '').toLowerCase().indexOf(fl) >= 0; });
      var html = '';
      if (f && !sorted.some(function (s) { return s.name.toLowerCase() === fl; })) html += '<div class="sug freetext" data-free="' + esc(f) + '"><span class="av" style="width:28px;height:28px;font-size:12px;background:var(--panel-3);color:var(--ink-2)">✎</span><div><div>Use “' + esc(f) + '”</div><div class="sub">Off-directory name · no staff link</div></div><span class="why">Add</span></div>';
      list.slice(0, 80).forEach(function (s) { html += '<div class="sug" data-staff="' + esc(s.id) + '">' + avatar(s.name, 28) + '<div><div>' + esc(s.name) + '</div><div class="sub">' + esc(s.role || 'Staff') + '</div></div><span class="badge ' + (s.st === 'active' ? 'act' : 'ina') + '">' + (s.st === 'active' ? 'Active' : 'Inactive') + '</span></div>'; });
      var lst = byId('editlist'); lst.innerHTML = html || '<div class="empty">No staff match — type a name to add it off-directory</div>';
      lst.querySelectorAll('[data-staff]').forEach(function (el) { el.onclick = function (ev) { ev.stopPropagation(); var st = STAFF_BY_ID[el.getAttribute('data-staff')]; doAdd(home, day, free, st.id, st.name); }; });
      lst.querySelectorAll('[data-free]').forEach(function (el) { el.onclick = function (ev) { ev.stopPropagation(); doAdd(home, day, free, null, el.getAttribute('data-free')); }; });
    }
    drawList('');
    byId('editsearch').oninput = function () { drawList(this.value); };
    editpop.style.display = 'block';
    var r = evt.target.getBoundingClientRect(), top = r.bottom + 6, left = r.left;
    if (left + 300 > window.innerWidth - 10) left = window.innerWidth - 310;
    if (top + 380 > window.innerHeight - 10) top = Math.max(10, r.top - 380);
    editpop.style.top = top + 'px'; editpop.style.left = left + 'px';
    var si = byId('editsearch'); if (si) si.focus();
  }

  byId('addcg').style.display = 'none'; byId('addcg').onclick = function (e) { e.stopPropagation(); var inSched = {}; scheduledNames().forEach(function (n) { inSched[n] = 1; }); var cand = STAFF.filter(function (s) { return s.st === 'active' && !s.dnr && POOL.indexOf(s.name) < 0 && !inSched[s.name]; }); var html = '<h4>Add active staff to pool</h4>'; if (!cand.length) html += '<div class="empty">All active staff already on the board</div>'; cand.slice(0, 8).forEach(function (s) { html += '<div class="sug" data-add="' + esc(s.name) + '">' + avatar(s.name, 28) + '<div><div>' + esc(s.name) + '</div><div class="sub">' + esc(s.role || 'Staff') + (s.ph ? ' · ' + esc(s.ph) : ' · no phone') + '</div></div><span class="why">Add</span></div>'; }); pop.innerHTML = html; pop.style.display = 'block'; var r = e.target.getBoundingClientRect(), top = r.bottom + 8, left = Math.min(r.left, window.innerWidth - 286); if (top + 320 > window.innerHeight - 10) top = Math.max(10, r.top - 320); pop.style.top = top + 'px'; pop.style.left = left + 'px'; pop.querySelectorAll('[data-add]').forEach(function (el) { el.onclick = function (ev) { ev.stopPropagation(); POOL.push(el.getAttribute('data-add')); closePop(); render(); toast(esc(el.getAttribute('data-add').split(' ')[0]) + ' added to pool'); }; }); };

  /* ===== NAME EDITOR (per-shift correction + switchboard relink) ===== */
  var editpop = byId('editpop');
  function shortSN(s) { s = String(s); return s.length > 26 ? s.slice(0, 24) + '…' : s; }
  // Opened from a card's ✎. `aid` is that one assignment's id (enables the
  // "change just this shift" scope); scope 'all' re-points every occurrence.
  function openEdit(sourceName, aid, evt) {
    var cur = (NAMEINFO[sourceName] && NAMEINFO[sourceName].staff_id) || null;
    var sorted = STAFF.filter(function (s) { return !s.dnr; }).sort(function (a, b) { var ai = a.st === 'active' ? 0 : 1, bi = b.st === 'active' ? 0 : 1; if (ai !== bi) return ai - bi; return a.name.localeCompare(b.name); }); // DO NOT REHIRE staff are excluded from the picker entirely.
    var scope = aid ? 'shift' : 'all';
    editpop.innerHTML = '<h4>Change caregiver</h4>' +
      (aid ? '<div class="editscope" id="editscope"><button data-scope="shift" class="on">Change just this shift</button><button data-scope="all">Re-link every “' + esc(shortSN(sourceName)) + '”</button></div>' : '') +
      '<div class="editcur" id="editcur"></div><input class="editsearch" id="editsearch" placeholder="Search staff, or type a name…"><div class="editlist" id="editlist"></div>';
    function scopeHelp() { return scope === 'shift' ? 'Corrects <b>only this one cell</b> — the spreadsheet name becomes the chosen staff.' : 'Re-points <b>every</b> “' + esc(shortSN(sourceName)) + '” on the switchboard — the label stays as-is everywhere.'; }
    function drawList(f) {
      f = (f || '').trim(); var fl = f.toLowerCase();
      var list = sorted.filter(function (s) { return !fl || s.name.toLowerCase().indexOf(fl) >= 0 || (s.role || '').toLowerCase().indexOf(fl) >= 0; });
      var html = '<div class="sug unlink" data-staff=""><span class="av" style="width:28px;height:28px;font-size:12px;background:var(--panel-3);color:var(--ink-2)">—</span><div><div>Leave as-is / unlink</div><div class="sub">Keep the spreadsheet text, no staff link</div></div>' + (cur ? '' : '<span class="why">Current</span>') + '</div>';
      if (scope === 'shift' && f && !sorted.some(function (s) { return s.name.toLowerCase() === fl; })) html += '<div class="sug freetext" data-free="' + esc(f) + '"><span class="av" style="width:28px;height:28px;font-size:12px;background:var(--panel-3);color:var(--ink-2)">✎</span><div><div>Use “' + esc(f) + '”</div><div class="sub">Off-directory name · this cell only</div></div><span class="why">Set</span></div>';
      list.slice(0, 80).forEach(function (s) { var isc = cur && s.id === cur; html += '<div class="sug' + (isc ? ' cur' : '') + '" data-staff="' + esc(s.id) + '">' + avatar(s.name, 28) + '<div><div>' + esc(s.name) + '</div><div class="sub">' + esc(s.role || 'Staff') + '</div></div><span class="badge ' + (s.st === 'active' ? 'act' : 'ina') + '">' + (s.st === 'active' ? 'Active' : 'Inactive') + '</span>' + (isc ? '<span class="why" style="margin-left:8px">Current</span>' : '') + '</div>'; });
      var lst = byId('editlist'); lst.innerHTML = html || '<div class="empty">No staff match</div>';
      lst.querySelectorAll('[data-staff]').forEach(function (el) { el.onclick = function (ev) { ev.stopPropagation(); confirmEdit(sourceName, el.getAttribute('data-staff') || null, scope, aid); }; });
      lst.querySelectorAll('[data-free]').forEach(function (el) { el.onclick = function (ev) { ev.stopPropagation(); confirmEditFree(el.getAttribute('data-free'), aid); }; });
    }
    byId('editcur').innerHTML = scopeHelp();
    drawList('');
    if (aid) byId('editscope').querySelectorAll('button').forEach(function (b) { b.onclick = function () { scope = b.getAttribute('data-scope'); byId('editscope').querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); }); byId('editcur').innerHTML = scopeHelp(); drawList(byId('editsearch').value); }; });
    byId('editsearch').oninput = function () { drawList(this.value); };
    editpop.style.display = 'block';
    var r = evt.target.getBoundingClientRect(), top = r.bottom + 6, left = r.left;
    if (left + 300 > window.innerWidth - 10) left = window.innerWidth - 310;
    if (top + 420 > window.innerHeight - 10) top = Math.max(10, r.top - 420);
    editpop.style.top = top + 'px'; editpop.style.left = left + 'px';
    var si = byId('editsearch'); if (si) si.focus();
  }
  function confirmEdit(sourceName, staffId, scope, aid) {
    editpop.style.display = 'none';
    if (scope === 'shift' && aid) {
      var newSN = staffId ? (STAFF_BY_ID[staffId] ? STAFF_BY_ID[staffId].name : sourceName) : sourceName;
      toast('Updating this shift…');
      api.changeAssignmentStaff(aid, staffId, newSN).then(function () { if (disposed) return; loadWeek(weekStart, function () { toast(staffId ? ('This shift → ' + esc(shortSN(newSN))) : ('This shift unlinked'), null, 'ok'); }); }).catch(function (e) { toast('Could not update shift — ' + esc((e && e.message) || e), null, 'warn'); });
      return;
    }
    toast((staffId ? 'Linking “' : 'Unlinking “') + esc(shortSN(sourceName)) + '”…');
    api.relinkName(sourceName, staffId).then(function () {
      if (disposed) return;
      var who = staffId ? (STAFF_BY_ID[staffId] ? STAFF_BY_ID[staffId].name : 'staff') : null;
      loadWeek(weekStart, function () { toast(staffId ? ('Linked “' + esc(shortSN(sourceName)) + '” → ' + esc(who) + ' · updated everywhere') : ('Left “' + esc(shortSN(sourceName)) + '” unlinked'), null, 'ok'); });
    }).catch(function (e) { toast('Could not save link — ' + esc((e && e.message) || e), null, 'warn'); });
  }
  function confirmEditFree(text, aid) { editpop.style.display = 'none'; toast('Updating this shift…'); api.changeAssignmentStaff(aid, null, text).then(function () { if (disposed) return; loadWeek(weekStart, function () { toast('This shift → “' + esc(shortSN(text)) + '” (off-directory)', null, 'ok'); }); }).catch(function (e) { toast('Could not update shift — ' + esc((e && e.message) || e), null, 'warn'); }); }
  __on('click', function (e) { if (!editpop.contains(e.target) && !e.target.closest('.editbtn,.slot,.dslot')) editpop.style.display = 'none'; });

  // ── calendar picker (live range + week navigation) ──
  var calpop = byId('calpop'), calY = weekStart.getFullYear(), calM = weekStart.getMonth();
  function inRange(iso) { return RANGE.min && RANGE.max && iso >= RANGE.min && iso <= RANGE.max; }
  function openCal(e) { e.stopPropagation(); calY = weekStart.getFullYear(); calM = weekStart.getMonth(); renderCal(); calpop.style.display = 'block'; var r = byId('datebtn').getBoundingClientRect(); calpop.style.top = (r.bottom + 8) + 'px'; calpop.style.left = r.left + 'px'; }
  function renderCal() {
    var first = new Date(calY, calM, 1), start = new Date(first); start.setDate(1 - first.getDay());
    var dows = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    var h = '<div class="calhead"><div class="calnb" id="cprev">‹</div><div class="mo">' + MO_L[calM] + ' ' + calY + '</div><div class="calnb" id="cnext">›</div></div><div class="calgrid">';
    dows.forEach(function (x) { h += '<div class="caldow">' + x + '</div>'; });
    for (var i = 0; i < 42; i++) { var dt = new Date(start); dt.setDate(start.getDate() + i); var inM = dt.getMonth() === calM, day = dt.getDate(); var iso = ymd(dt); var live = inM && inRange(iso); h += '<div class="calday' + (inM ? '' : ' out') + (live ? ' live' : '') + '" data-iso="' + (inM ? iso : '') + '">' + (inM ? day : '') + '</div>'; }
    var rng = (RANGE.min && RANGE.max) ? (MO_S[parseISO(RANGE.min).getMonth()] + ' ' + parseISO(RANGE.min).getDate() + ' ' + parseISO(RANGE.min).getFullYear() + ' – ' + MO_S[parseISO(RANGE.max).getMonth()] + ' ' + parseISO(RANGE.max).getDate() + ' ' + parseISO(RANGE.max).getFullYear()) : '';
    h += '</div><div class="callegend"><span style="width:4px;height:4px;border-radius:50%;background:var(--teal);display:inline-block"></span>Dots mark loaded weeks (' + rng + ') · click any day — future weeks open empty &amp; fillable</div>';
    calpop.innerHTML = h;
    byId('cprev').onclick = function (ev) { ev.stopPropagation(); calM--; if (calM < 0) { calM = 11; calY--; } renderCal(); };
    byId('cnext').onclick = function (ev) { ev.stopPropagation(); calM++; if (calM > 11) { calM = 0; calY++; } renderCal(); };
    calpop.querySelectorAll('.calday[data-iso]').forEach(function (el) { var iso = el.getAttribute('data-iso'); if (!iso) return; el.onclick = function (ev) { ev.stopPropagation(); var dt = parseISO(iso); weekStart = saturdayOf(dt); calpop.style.display = 'none'; if (view === 'month') { render(); } else { dayView = (dt.getDay() + 1) % 7; loadWeek(weekStart); } }; });
  }
  byId('datebtn').onclick = openCal;
  __on('click', function (e) { if (!calpop.contains(e.target) && !e.target.closest('#datebtn')) calpop.style.display = 'none'; });

  // ── drawers (verbatim from v7) ──
  var drawer = byId('drawer'), scrim = byId('scrim');
  function closeDrawer() { drawer.classList.remove('on'); scrim.classList.remove('on'); }
  scrim.onclick = function () { closeDrawer(); closeModal(); };
  function fmtOff(o) { if (!o) return ''; if (o.scope === 'today') return 'Off ' + DAYS[o.anchor].d + ' only' + (o.reason ? ' · ' + o.reason : ''); if (o.scope === 'week') return 'Off this week' + (o.reason ? ' · ' + o.reason : ''); if (o.scope === 'range') return 'Off ' + o.days.map(function (d) { return DAYS[d].d; }).join(', ') + (o.reason ? ' · ' + o.reason : ''); if (o.scope === 'indef') return 'Off indefinitely' + (o.reason ? ' · ' + o.reason : ''); if (o.scope === 'perm') return 'Deactivated' + (o.reason ? ' · ' + o.reason : ''); return ''; }
  var offDraft = { scope: null, reason: null };
  function openEmp(n) { ensure(n); var m = META[n], dir = DIRMAP[n], st = dirStatus(n); var linked = dir && dir.linked; var homes = personHomes(n), days = personDays(n), hrs = personHours(n), ot = hrs > 40; var clashDays = []; for (var d = 0; d < 7; d++) if (isClash(n, d)) clashDays.push(DAYS[d].d); offDraft = { scope: null, reason: null }; var h = '<div class="dclose" id="dx">✕</div>'; var sp = linked ? (st === 'active' ? '<span class="pill on">Active</span>' : '<span class="pill out">Inactive in directory</span>') : '<span class="pill off">Not linked</span>'; if (m.off) sp += ' <span class="pill off">' + esc(fmtOff(m.off)) + '</span>'; h += '<div class="dhero">' + avatar(n, 58) + '<div><div class="dname">' + esc(n) + '</div><div class="drole">' + (dir && dir.role ? esc(dir.role) : (linked ? 'Staff' : 'Unlinked spreadsheet name')) + ' ' + sp + '</div></div></div>'; if (!linked) h += '<div class="att" style="margin-bottom:12px"><div class="ic g">✎</div><div class="b"><div class="t">Not linked to a staff record</div><div class="d">Use the ✎ on a card to link this spreadsheet name to the directory.</div></div></div>'; else if (st !== 'active') h += '<div class="att" style="margin-bottom:12px"><div class="ic c">⚠</div><div class="b"><div class="t">Scheduled but inactive</div><div class="d">Marked inactive in the CRM — confirm status or remove.</div></div></div>'; h += '<div class="contact"><a class="crowc' + (dir && dir.ph ? '' : ' missing') + '"' + (dir && dir.ph ? ' href="tel:' + esc((dir.ph || '').replace(/[^0-9+]/g, '')) + '"' : '') + '><span class="ci">☎</span><span class="cv"><span class="ck">Cell phone</span><b>' + (dir && dir.ph ? esc(dir.ph) : 'Not on file') + '</b></span></a><a class="crowc' + (dir && dir.em ? '' : ' missing') + '"' + (dir && dir.em ? ' href="mailto:' + esc(dir.em) + '"' : '') + '><span class="ci">✉</span><span class="cv"><span class="ck">Email</span><b>' + (dir && dir.em ? esc(dir.em) : 'Not on file') + '</b></span></a></div>'; h += '<div class="dstats"><div class="dstat"><div class="v" style="' + (ot ? 'color:var(--gap)' : '') + '">' + hrs + 'h</div><div class="k">This period</div></div><div class="dstat"><div class="v">' + days + '</div><div class="k">Days on</div></div><div class="dstat"><div class="v" style="' + (clashDays.length ? 'color:var(--clash)' : '') + '">' + homes.length + '</div><div class="k">Homes</div></div></div>'; if (ot) h += '<div class="att"><div class="ic g">⏱</div><div class="b"><div class="t">Approaching overtime</div><div class="d">' + hrs + 'h — over 40h</div></div></div>'; if (clashDays.length) h += '<div class="att"><div class="ic c">⚠</div><div class="b"><div class="t">Double-booked</div><div class="d">' + clashDays.join(', ') + '</div></div></div>'; h += '<div class="dsec">Scheduled at</div><div class="homelist">' + (homes.length ? homes.map(function (hn) { return '<div class="hpill"><span class="mini">' + hn + '</span>' + esc(fac(hn).name) + '</div>'; }).join('') : '<div class="empty" style="padding:4px">Not scheduled this week</div>') + '</div>'; h += '<div class="dsec">Mark days unavailable</div>'; if (m.off) h += '<div class="att"><div class="ic g">◷</div><div class="b"><div class="t">Currently: ' + esc(fmtOff(m.off)) + '</div><div class="d">Removed from suggestions</div></div><span class="go" id="clearoff">Clear</span></div>'; h += '<div class="offpanel"><div class="offopts">'; var opts = [['today', 'Today only', DAYS[TODAY].d + ' ' + DAYS[TODAY].dt], ['week', 'This week', 'All 7 days'], ['range', 'Selected days', 'Pick specific days'], ['indef', 'Indefinite', 'Until marked back'], ['perm', 'Permanent', 'Deactivate in directory']]; opts.forEach(function (o) { h += '<div class="offopt" data-scope="' + o[0] + '"><span class="r"></span><div><div>' + o[1] + '</div><div class="sub">' + o[2] + '</div></div></div>'; }); h += '</div><div id="rangepick" style="display:none;margin-bottom:10px"><div class="hint" style="margin:0 0 6px">Tap days:</div><div class="reasonrow" id="dayrow"></div></div><div class="hint" style="margin:0 0 6px">Reason:</div><div class="reasonrow" id="reasonrow"></div><button class="dbtn danger" id="applyoff">Mark unavailable</button></div>'; h += '<div class="dsec">Notes</div>'; h += m.notes.length ? m.notes.map(function (nt) { return '<div class="note">' + esc(nt.t) + '<div class="meta">' + esc(nt.by) + ' · ' + esc(nt.d) + '</div></div>'; }).join('') : '<div class="empty" style="padding:4px 4px 8px">No notes yet</div>'; h += '<textarea class="notebox" id="newnote" placeholder="Add a note…"></textarea><button class="dbtn" id="addnote">Add note</button>'; drawer.innerHTML = h; drawer.classList.add('on'); scrim.classList.add('on'); byId('dx').onclick = closeDrawer; var clr = byId('clearoff'); if (clr) clr.onclick = function () { var sid = DIRMAP[n] && DIRMAP[n].staff_id; if (!sid) { m.off = null; openEmp(n); render(); toast(esc(String(n).split(' ')[0]) + ' — unavailability cleared (local only — unlinked name)', null, 'warn'); return; } toast('Clearing…'); api.clearUnavailabilityInRange(sid, DAYS[0].iso, DAYS[6].iso).then(function () { if (disposed) return; closeDrawer(); loadWeek(weekStart, function () { toast(esc(String(n).split(' ')[0]) + ' — unavailability cleared', null, 'ok'); }); }).catch(function (e) { toast('Could not clear — ' + esc((e && e.message) || e), null, 'warn'); }); }; var reasons = ['Not available', 'Committed elsewhere', 'Personal', 'Medical', 'No-show', 'Suspended']; var rr = byId('reasonrow'); reasons.forEach(function (rz) { var b = document.createElement('div'); b.className = 'reason'; b.textContent = rz; b.onclick = function () { offDraft.reason = rz;[].forEach.call(rr.children, function (c) { c.classList.toggle('sel', c.textContent === rz); }); }; rr.appendChild(b); }); var dr = byId('dayrow'); DAYS.forEach(function (dy, i) { var b = document.createElement('div'); b.className = 'reason'; b.textContent = dy.d; b.dataset.d = i; b.onclick = function () { b.classList.toggle('sel'); }; dr.appendChild(b); }); drawer.querySelectorAll('.offopt').forEach(function (el) { el.onclick = function () { offDraft.scope = el.getAttribute('data-scope'); drawer.querySelectorAll('.offopt').forEach(function (x) { x.classList.toggle('sel', x === el); }); byId('rangepick').style.display = (offDraft.scope === 'range') ? 'block' : 'none'; }; }); byId('applyoff').onclick = function () { if (!offDraft.scope) { toast('Pick a duration first', null, 'warn'); return; } var sid = DIRMAP[n] && DIRMAP[n].staff_id; if (!sid) { toast('Cannot mark an unlinked spreadsheet name unavailable — click ✎ on a card to link it first.', null, 'warn'); return; } var scope = offDraft.scope, reason = offDraft.reason; var starts, ends, selDays = null; if (scope === 'today') { var anchorD = (TODAY >= 0 && TODAY < 7) ? TODAY : 0; starts = DAYS[anchorD].iso; ends = starts; } else if (scope === 'week') { starts = DAYS[0].iso; ends = DAYS[6].iso; } else if (scope === 'range') { selDays = [].slice.call(dr.children).filter(function (c) { return c.classList.contains('sel'); }).map(function (c) { return +c.dataset.d; }); if (!selDays.length) { toast('Select at least one day', null, 'warn'); return; } starts = DAYS[selDays[0]].iso; ends = DAYS[selDays[selDays.length - 1]].iso; } else if (scope === 'indef' || scope === 'perm') { var anchorI = (TODAY >= 0 && TODAY < 7) ? TODAY : 0; starts = DAYS[anchorI].iso; ends = null; } else { toast('Unknown scope', null, 'warn'); return; } toast('Saving…'); var writes; if (scope === 'range' && selDays && selDays.length > 1) {   writes = Promise.all(selDays.map(function (d) { return api.createUnavailability({ staff_id: sid, scope: 'range', reason: reason, starts_on: DAYS[d].iso, ends_on: DAYS[d].iso, note: null }); })); } else {   writes = api.createUnavailability({ staff_id: sid, scope: scope, reason: reason, starts_on: starts, ends_on: ends, note: null }); } writes.then(function () { if (disposed) return; closeDrawer(); loadWeek(weekStart, function () { toast(esc(String(n).split(' ')[0]) + ' — marked unavailable' + (scope === 'perm' ? ' (mark inactive in staff directory to fully deactivate)' : ''), null, scope === 'perm' ? 'warn' : 'ok'); }); }).catch(function (e) { toast('Could not save — ' + esc((e && e.message) || e), null, 'warn'); }); }; byId('addnote').onclick = function () { var v = byId('newnote').value.trim(); if (v) { m.notes.unshift({ t: v, by: 'You', d: MO_S[realToday.getMonth()] + ' ' + realToday.getDate() }); openEmp(n); } }; }
  function openHome(hn) { var f = fac(hn); if (!f) return; if (!f.notes) f.notes = []; var scope = (view === 'day') ? [dayView] : [0, 1, 2, 3, 4, 5, 6]; var staff = {}; scope.forEach(function (d) { A[hn][d].forEach(function (n) { staff[n] = (staff[n] || 0) + 1; }); }); var gaps = []; scope.forEach(function (d) { if (A[hn][d].length < f.slots) gaps.push(DAYS[d].d); }); var census = Math.round(f.cap * 0.85); var h = '<div class="dclose" id="dx">✕</div>'; h += '<div class="dhero"><div class="node" style="width:58px;height:58px"><div class="core" style="inset:0;font-size:20px">' + hn + '</div></div><div><div class="dname">' + esc(f.name) + '</div><div class="drole">' + esc(llcLabel(f.llc)) + ' · ' + f.cap + ' beds · needs ' + f.slots + '/day</div></div></div>'; h += '<div class="dstats"><div class="dstat"><div class="v">' + census + '/' + f.cap + '</div><div class="k">Census</div></div><div class="dstat"><div class="v" style="' + (gaps.length ? 'color:var(--gap)' : '') + '">' + gaps.length + '</div><div class="k">Open days</div></div><div class="dstat"><div class="v">' + Object.keys(staff).length + '</div><div class="k">Staff</div></div></div>'; if (gaps.length) h += '<div class="att"><div class="ic g">+</div><div class="b"><div class="t">Needs coverage</div><div class="d">' + gaps.join(', ') + '</div></div></div>'; h += '<div class="dsec">Staff this week</div><div class="homelist">' + (Object.keys(staff).length ? Object.keys(staff).map(function (n) { return '<div class="hpill">' + avatar(n, 22) + esc(n) + '<span style="color:var(--ink-3);font-size:10px">' + staff[n] + 'd</span></div>'; }).join('') : '<div class="empty" style="padding:4px">No one scheduled</div>') + '</div>'; h += '<div class="dsec">Home notes</div>'; h += f.notes.length ? f.notes.map(function (nt) { return '<div class="note">' + esc(nt.t) + '<div class="meta">' + esc(nt.by) + ' · ' + esc(nt.d) + '</div></div>'; }).join('') : '<div class="empty" style="padding:4px 4px 8px">No notes yet</div>'; h += '<textarea class="notebox" id="hnote" placeholder="Add a note about Home ' + hn + '…"></textarea><button class="dbtn" id="addhnote">Add note</button>'; drawer.innerHTML = h; drawer.classList.add('on'); scrim.classList.add('on'); byId('dx').onclick = closeDrawer; byId('addhnote').onclick = function () { var v = byId('hnote').value.trim(); if (v) { f.notes.unshift({ t: v, by: 'You', d: MO_S[realToday.getMonth()] + ' ' + realToday.getDate() }); openHome(hn); } }; }
  __on('click', function (e) { var bb = e.target.closest('.brkbtn'); if (bb) { e.stopPropagation(); e.preventDefault(); showBrk(bb); return; } var rb = e.target.closest('.rmbtn'); if (rb) { e.stopPropagation(); confirmRemove(rb.getAttribute('data-aid')); return; } var eb = e.target.closest('.editbtn'); if (eb) { e.stopPropagation(); openEdit(eb.getAttribute('data-edit'), eb.getAttribute('data-aid') || null, e); return; } var a = e.target.closest('.av[data-emp]'); if (a) { e.stopPropagation(); openEmp(a.getAttribute('data-emp')); return; } var c = e.target.closest('[data-empopen]'); if (c) { openEmp(c.getAttribute('data-empopen')); return; } var nd = e.target.closest('.node[data-home]'); if (nd) { openHome(+nd.getAttribute('data-home')); return; } });

  // ── drag & drop (verbatim from v7; in-memory) ──
  var drag = null;
  __on('dragstart', function (e) { var t = e.target.closest('[draggable="true"]'); if (!t) return; drag = { name: t.getAttribute('data-drag'), fromH: t.getAttribute('data-fh'), fromD: t.getAttribute('data-fd'), fromAid: t.getAttribute('data-aid') || null }; e.dataTransfer.effectAllowed = 'move'; });
  __on('dragover', function (e) { var z = e.target.closest('.wcell,.hcard,.slot,.dslot'); if (z && drag) { e.preventDefault(); z.classList.add('dragover'); } });
  __on('dragleave', function (e) { var z = e.target.closest('.wcell,.hcard,.slot,.dslot'); if (z) z.classList.remove('dragover'); });
  __on('drop', function (e) { var z = e.target.closest('.wcell,.hcard,.slot,.dslot'); if (!z || !drag) return; e.preventDefault(); z.classList.remove('dragover'); var th = +z.getAttribute('data-h'), td = +z.getAttribute('data-d'); if (isNaN(th) || isNaN(td)) { drag = null; return; } if (A[th][td].indexOf(drag.name) >= 0) { drag = null; return; } if (offOnDay(drag.name, td)) { toast(esc(String(drag.name).split(' ')[0]) + ' is marked off ' + DAYS[td].d, null, 'warn'); drag = null; return; } if (drag.fromH && drag.fromH !== 'pool') moveStaff(+drag.fromH, +drag.fromD, th, td, drag.name, drag.fromAid); else assign(th, td, drag.name); drag = null; });

  // ── renderers ──
  function homeNode(f, dOnly) { var scope = (dOnly !== undefined) ? [dOnly] : [0, 1, 2, 3, 4, 5, 6]; var covered = 0, bad = false; scope.forEach(function (dd) { if (A[f.n][dd].length >= f.slots) covered++; A[f.n][dd].forEach(function (n) { if (isClash(n, dd) || dirStatus(n) === 'inactive') bad = true; }); }); var pct = covered / scope.length; var color = bad ? 'var(--clash)' : (pct >= 1 ? 'var(--ok)' : 'var(--gap)'); var C = 2 * Math.PI * 19, off = C * (1 - pct); return '<div class="node" data-home="' + f.n + '"><svg width="44" height="44"><circle cx="22" cy="22" r="19" fill="none" stroke="var(--line)" stroke-width="2.5"/><circle cx="22" cy="22" r="19" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="' + C + '" stroke-dashoffset="' + off + '"/></svg><div class="core">' + f.n + '</div></div>'; }
  function cardMeta(f, d, idx) { return (CARDMETA[f.n] && CARDMETA[f.n][d] && CARDMETA[f.n][d][idx]) || {}; }
  // add affordances for a cell: needed-open "+ fill" up to slots, plus one
  // subtle "+ add" if the cell is met-but-under-4 (so a home can be over-staffed
  // up to the UNIQUE(...,slot) cap of 4). Both open the staff picker (openAdd).
  function addAffordances(f, d, count, cls) {
    var h = '';
    for (var s = count; s < f.slots && s < MAX_SLOTS; s++) h += '<div class="' + cls + '" data-h="' + f.n + '" data-d="' + d + '">+ ' + (cls === 'dslot' ? 'assign caregiver' : 'fill') + '</div>';
    if (count >= f.slots && count < MAX_SLOTS) h += '<div class="' + cls + ' addmore" data-h="' + f.n + '" data-d="' + d + '">+ add</div>';
    return h;
  }
  function chipHTML(n, f, d, idx) { var c = isClash(n, d), inactive = dirStatus(n) === 'inactive', dnr = dirDnr(n); var meta = cardMeta(f, d, idx); var aid = esc(meta.id || ''); var t = '<div class="chip' + (c ? ' clash' : '') + (inactive ? ' ghost' : '') + (dnr ? ' dnr' : '') + (meta.br ? ' has-brk' : '') + (meta.ns ? (meta.ns.handover ? ' nshours handover' : ' nshours') : '') + '" draggable="true" data-drag="' + esc(n) + '" data-fh="' + f.n + '" data-fd="' + d + '" data-aid="' + aid + '" data-empopen="' + esc(n) + '"' + (dnr ? ' title="NEEDS ATTENTION — DO NOT REHIRE. Remove this shift manually."' : '') + '>' + avatar(n, 22) + '<span class="nm" title="' + esc(n) + (meta.br ? (meta.bm ? ' · Breaks (manual): ' : ' · Breaks: ') + esc(meta.br) : '') + '">' + esc(n) + '</span>' + (meta.ns ? '<span class="nsh' + (meta.ns.handover ? ' handover' : '') + '" title="' + (meta.ns.handover ? 'Partial day / handover — worked ' + esc(meta.ns.timesLabel) + '. Another caregiver covers the rest of this day at this home.' : 'Non-standard hours — ' + esc(meta.ns.timesLabel) + '. Standard live-in shift is 7:00 AM–6:59 AM next day.') + '" aria-label="' + (meta.ns.handover ? 'Partial day handover: worked ' : 'Non-standard hours: ') + esc(meta.ns.timesLabel) + '">' + esc(meta.ns.handover ? meta.ns.spanLabel : meta.ns.chipLabel) + '</span>' : '') + (meta.br ? '<span class="brkbtn" role="button" tabindex="0" data-br="' + esc(meta.br) + '" data-bm="' + (meta.bm ? '1' : '') + '" title="' + (meta.bm ? 'Breaks (manual): ' : 'Breaks: ') + esc(meta.br) + '" aria-label="Show break times">☕</span>' : '') + '<span class="editbtn" data-edit="' + esc(n) + '" data-aid="' + aid + '" title="Change caregiver">✎</span><span class="rmbtn" data-aid="' + aid + '" title="Remove shift">×</span></div>'; if (dnr) { t += '<div class="warn dnr">⚠ Needs attention — Do Not Rehire</div>'; } else if (c) { var o = dayMap(d)[n].filter(function (x) { return x !== f.n; })[0]; t += '<div class="warn">⚠ also H' + o + '</div>'; } else if (inactive) { t += '<div class="warn">⚠ inactive</div>'; } else if (meta.ns) { t += meta.ns.handover ? '<div class="warn nsw handover">⇄ partial day · ' + esc(meta.ns.spanLabel) + ' · covered by another caregiver</div>' : '<div class="warn nsw">⚠ ' + esc(meta.ns.chipLabel) + (meta.ns.coverageGap ? ' · ' + esc(meta.ns.coverageGap) : '') + '</div>'; } return t; }

  function renderWeek() { var h = '<div class="board"><div class="brow bhead"><div class="hc">Home</div>'; DAYS.forEach(function (x, i) { h += '<div class="dcol' + (i === todayCol ? ' today' : '') + '"><div class="dw">' + x.d + '</div><div class="dd">' + x.dt + '</div></div>'; }); h += '</div>'; var shown = 0; FAC.forEach(function (f) { if (!homeVisible(f, [0, 1, 2, 3, 4, 5, 6])) return; shown++; h += '<div class="brow"><div class="hcell">' + homeNode(f) + '<div><div class="hname">' + esc(f.name) + '</div><div class="hmeta"><span class="tag">' + esc(llcLabel(f.llc)) + '</span><span class="tag">' + f.cap + ' beds</span></div></div></div>'; for (var d = 0; d < 7; d++) { h += '<div class="wcell' + (d === todayCol ? ' today' : '') + '" data-h="' + f.n + '" data-d="' + d + '">'; A[f.n][d].forEach(function (n, idx) { h += chipHTML(n, f, d, idx); }); h += addAffordances(f, d, A[f.n][d].length, 'slot'); h += '</div>'; } h += '</div>'; }); if (!shown) h += '<div class="empty" style="padding:34px">No homes match</div>'; h += '</div><div class="mleg" style="margin-top:12px"><span><i style="background:var(--panel-2);border:1px solid var(--line)"></i>Assigned</span><span><i style="background:var(--gap-bg);border:1px dashed var(--gap)"></i>Open</span><span><i style="background:var(--clash-bg);border:1px solid var(--clash)"></i>Flag</span><span style="margin-left:auto">+ add caregiver · × remove · ✎ change · click ring for home</span></div>'; byId('stage').innerHTML = h; wireSlots(); }
  function renderDay() { var d = dayView, h = '<div class="daygrid">', shown = 0; FAC.forEach(function (f) { if (!homeVisible(f, [d])) return; shown++; var names = A[f.n][d], open = f.slots - names.length, bad = names.some(function (n) { return isClash(n, d) || dirStatus(n) === 'inactive'; }) || (CARDMETA[f.n] && CARDMETA[f.n][d] ? CARDMETA[f.n][d] : []).some(function (cm) { return !!cm.ns; }); var cls = bad ? ' cl' : '', st = bad ? 'clash' : (open > 0 ? 'gap' : 'ok'), stl = bad ? 'Check' : (open > 0 ? 'Open' : 'Covered'); h += '<div class="hcard' + cls + '" data-h="' + f.n + '" data-d="' + d + '"><div class="h">' + homeNode(f, d) + '<div><div class="hn">' + esc(f.name) + '</div><div class="hl">' + esc(llcLabel(f.llc)) + ' · ' + f.cap + ' beds · needs ' + f.slots + '</div></div><span class="status ' + st + '">' + stl + '</span></div>'; names.forEach(function (n, idx) { var c = isClash(n, d), inactive = dirStatus(n) === 'inactive'; var cm = cardMeta(f, d, idx); var aid = esc(cm.id || ''); h += '<div class="crow' + (c || inactive ? ' clash' : '') + (cm.ns ? (cm.ns.handover ? ' nshours handover' : ' nshours') : '') + '" draggable="true" data-drag="' + esc(n) + '" data-fh="' + f.n + '" data-fd="' + d + '" data-aid="' + aid + '" data-empopen="' + esc(n) + '">' + avatar(n, 28) + '<span>' + esc(n) + '</span><span class="meta' + (cm.ns ? (cm.ns.handover ? ' nsh handover' : ' nsh') : '') + '"' + (cm.ns ? ' title="' + (cm.ns.handover ? 'Partial day / handover — worked ' + esc(cm.ns.timesLabel) + '. Another caregiver covers the rest of this day.' : 'Non-standard hours — ' + esc(cm.ns.timesLabel) + '. Standard is 7:00 AM–6:59 AM next day.') + '"' : '') + '>' + (inactive ? 'inactive' : (cm.ns ? esc(cm.ns.handover ? cm.ns.spanLabel : cm.ns.chipLabel) : '7a–7p')) + '</span>' + (cm.br ? '<span class="brkbtn" role="button" tabindex="0" data-br="' + esc(cm.br) + '" data-bm="' + (cm.bm ? '1' : '') + '" title="' + (cm.bm ? 'Breaks (manual): ' : 'Breaks: ') + esc(cm.br) + '" aria-label="Show break times">☕</span>' : '') + '<span class="editbtn" data-edit="' + esc(n) + '" data-aid="' + aid + '" title="Change caregiver">✎</span><span class="rmbtn" data-aid="' + aid + '" title="Remove shift">×</span></div>'; if (c) { var o = dayMap(d)[n].filter(function (x) { return x !== f.n; })[0]; h += '<div class="warn" style="margin:-2px 0 6px 6px">⚠ also Home ' + o + '</div>'; } }); h += addAffordances(f, d, names.length, 'dslot'); var census = Math.round(f.cap * 0.85); h += '<div style="margin-top:11px;font-size:10px;color:var(--ink-3);font-weight:600">Census ' + census + '/' + f.cap + '<div class="capbar"><i style="width:' + (census / f.cap * 100) + '%"></i></div></div></div>'; }); if (!shown) h += '<div class="empty" style="padding:34px;grid-column:1/-1">No homes match</div>'; h += '</div>'; byId('stage').innerHTML = h; wireSlots(); }

  // Month overview — live per-day coverage for the anchor week's month.
  var monthCache = {};
  function ensureMonth(y, m, cb) {
    var key = y + '-' + m; if (monthCache[key]) { cb(monthCache[key]); return; }
    var first = new Date(y, m, 1), last = new Date(y, m + 1, 0);
    api.getMonthAssignments(ymd(first), ymd(last)).then(function (rows) {
      if (disposed) return;
      var homeMax = {}, perDate = {};
      rows.forEach(function (r) { var f = FACS_BY_ID[r.facility_id]; if (!f) return; var hn = parseInt(f.home_number, 10); if (isNaN(hn)) return; homeMax[hn] = Math.max(homeMax[hn] || 1, r.slot || 1); var pd = perDate[r.service_date] || (perDate[r.service_date] = { filled: 0, flags: 0 }); pd.filled++; if (r.staff_id && STAFF_BY_ID[r.staff_id] && STAFF_BY_ID[r.staff_id].st === 'inactive') pd.flags++; });
      var needed = Object.keys(homeMax).reduce(function (a, k) { return a + homeMax[k]; }, 0) || 1;
      Object.keys(perDate).forEach(function (iso) { var pd = perDate[iso]; pd.needed = needed; pd.covered = Math.min(pd.filled, needed); pd.open = Math.max(0, needed - pd.filled); pd.has = true; });
      var res = { perDate: perDate, needed: needed }; monthCache[key] = res; cb(res);
    }).catch(function () { cb({ perDate: {}, needed: 1 }); });
  }
  function renderMonth() {
    var anchor = addDays(weekStart, 3), y = anchor.getFullYear(), m = anchor.getMonth();
    byId('stage').innerHTML = '<div class="empty" style="padding:34px">Loading month…</div>';
    ensureMonth(y, m, function (md) {
      if (disposed || view !== 'month') return;
      var first = new Date(y, m, 1), start = new Date(first); start.setDate(1 - first.getDay());
      var dows = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      var h = '<div class="month"><div class="mgrid">'; dows.forEach(function (x) { h += '<div class="mdow">' + x + '</div>'; });
      var todayISO = ymd(realToday);
      for (var i = 0; i < 42; i++) { var dt = new Date(start); dt.setDate(start.getDate() + i); var inM = dt.getMonth() === m, day = dt.getDate(), iso = ymd(dt); if (!inM) { h += '<div class="mday out"><div class="num">' + day + '</div></div>'; continue; } var pd = md.perDate[iso]; var total = md.needed, covered = 0, open = 0, flags = 0, has = false; if (pd && pd.has) { covered = pd.covered; open = pd.open; flags = pd.flags; has = true; } var isT = (iso === todayISO); h += '<div class="mday' + (isT ? ' today' : '') + (inRange(iso) ? '' : ' nodata') + '" data-iso="' + iso + '"><div class="num">' + day + '</div>' + (has ? ('<div class="hbar"><i style="width:' + (covered / total * 100) + '%;background:var(--ok)"></i><i style="width:' + (open / total * 100) + '%;background:var(--gap)"></i>' + (flags ? '<i style="width:6%;background:var(--clash)"></i>' : '') + '</div><div class="mstat"><div class="mline"><span class="s" style="background:var(--ok)"></span>' + covered + '/' + total + '</div>' + (open ? '<div class="mline"><span class="s" style="background:var(--gap)"></span>' + open + ' open</div>' : '') + (flags ? '<div class="mline"><span class="s" style="background:var(--clash)"></span>' + flags + ' flag</div>' : '') + '</div>') : '<div class="mstat"><div class="mline" style="color:var(--ink-3)">no data</div></div>') + '</div>'; }
      h += '</div><div class="mleg"><span><i style="background:var(--ok)"></i>Covered</span><span><i style="background:var(--gap)"></i>Open</span><span><i style="background:var(--clash)"></i>Flag</span><span style="margin-left:auto;color:var(--ink-3)">Click a day to open its week</span></div></div>';
      byId('stage').innerHTML = h;
      root.querySelectorAll('.mday[data-iso]').forEach(function (el) { el.onclick = function () { var iso = el.getAttribute('data-iso'); if (!iso) return; weekStart = saturdayOf(parseISO(iso)); setView('week'); loadWeek(weekStart); }; });
    });
  }
  function wireSlots() { root.querySelectorAll('.slot,.dslot').forEach(function (el) { el.onclick = function (e) { openAdd(+el.getAttribute('data-h'), +el.getAttribute('data-d'), e); }; }); }

  function renderRail() { var scope = (view === 'day') ? [dayView] : [0, 1, 2, 3, 4, 5, 6], att = '', count = 0; var seenBad = {}; scope.forEach(function (dd) { FAC.forEach(function (f) { A[f.n][dd].forEach(function (n) { if (dirStatus(n) === 'inactive' && !seenBad[n]) { seenBad[n] = 1; count++; att += '<div class="att"><div class="ic c">⚠</div><div class="b"><div class="t">' + esc(n) + ' — inactive in directory</div><div class="d">On the schedule but linked to an inactive staff record</div></div><span class="go" data-emp="' + esc(n) + '">Review</span></div>'; } }); }); }); scope.forEach(function (dd) { var m = dayMap(dd); Object.keys(m).forEach(function (n) { if (m[n].length > 1) { count++; att += '<div class="att"><div class="ic c">⚠</div><div class="b"><div class="t">' + esc(n) + ' double-booked</div><div class="d">' + DAYS[dd].d + ' ' + DAYS[dd].dt + ' · Homes ' + m[n].join(' + ') + '</div></div></div>'; } }); }); scope.forEach(function (dd) { FAC.forEach(function (f) { (CARDMETA[f.n] && CARDMETA[f.n][dd] ? CARDMETA[f.n][dd] : []).forEach(function (cm) { if (cm.ns) { count++; att += '<div class="att"><div class="ic c">⚠</div><div class="b"><div class="t">' + esc(cm.name) + ' — non-standard hours</div><div class="d">' + DAYS[dd].d + ' ' + DAYS[dd].dt + ' · H' + f.n + ' · ' + esc(cm.ns.timesLabel) + (cm.ns.coverageGap ? ' · ' + esc(cm.ns.coverageGap) : '') + '</div></div><span class="go" data-h="' + f.n + '" data-d="' + dd + '">View →</span></div>'; } }); }); }); FAC.forEach(function (f) { var g = []; scope.forEach(function (dd) { if (A[f.n][dd].length < f.slots) g.push(dd); }); if (g.length) { count++; att += '<div class="att"><div class="ic g">+</div><div class="b"><div class="t">Home ' + f.n + ' · ' + esc(f.name) + '</div><div class="d">Needs coverage: ' + g.map(function (dd) { return DAYS[dd].d; }).join(', ') + '</div></div><span class="go" data-h="' + f.n + '" data-d="' + g[0] + '">Fill →</span></div>'; } }); scheduledNames().forEach(function (n) { if (personHours(n) > 40) { count++; att += '<div class="att"><div class="ic g">⏱</div><div class="b"><div class="t">' + esc(n) + ' overtime risk</div><div class="d">' + personHours(n) + 'h this period</div></div></div>'; } }); Object.keys(META).forEach(function (n) { var o = META[n].off; if (o) { count++; att += '<div class="att"><div class="ic b">◷</div><div class="b"><div class="t">' + esc(n) + ' — ' + esc(fmtOff(o)) + '</div><div class="d">Excluded from suggestions</div></div></div>'; } }); byId('attention').innerHTML = att || '<div class="empty">All homes covered, nothing flagged</div>'; byId('attcnt').textContent = count; root.querySelectorAll('.att .go').forEach(function (el) { el.onclick = function (ev) { if (el.getAttribute('data-emp')) { openEmp(el.getAttribute('data-emp')); return; } var home = +el.getAttribute('data-h'), dd = +el.getAttribute('data-d'); var s = root.querySelector('.slot[data-h="' + home + '"][data-d="' + dd + '"],.dslot[data-h="' + home + '"][data-d="' + dd + '"]'); if (s) s.click(); else openAdd(home, dd, ev); }; }); var d = (view === 'day') ? dayView : TODAY; var poolHTML = POOL.map(function (n) { var off = offOnDay(n, d); if (dayMap(d)[n]) return ''; return '<div class="pchip' + (off ? ' off' : '') + '" draggable="' + (off ? 'false' : 'true') + '" data-drag="' + esc(n) + '" data-fh="pool" data-empopen="' + esc(n) + '">' + avatar(n, 22) + esc(String(n).split(' ')[0]) + ' ' + esc((String(n).split(' ')[1] || '')) + '<span class="hrs">' + (off ? 'OFF' : personHours(n) + 'h') + '</span></div>'; }).filter(Boolean).join(''); byId('pool').innerHTML = poolHTML || '<div class="empty">Everyone scheduled or off</div>'; }
  function renderStats() { var s = (view === 'day') ? dayStats(dayView) : weekStats(); var pct = s.need ? Math.round(s.filled / s.need * 100) : 0; byId('k-cov').textContent = pct + '%'; byId('k-ring').style.setProperty('--p', pct); byId('k-ring-n').textContent = pct; byId('k-open').textContent = s.open; byId('k-clash').textContent = s.flag; byId('k-avail').textContent = availableOn((view === 'day') ? dayView : TODAY).length; }

  var view = 'week', dayView = 0;
  function weekRangeLabel() { var s = weekStart, e = addDays(weekStart, 6); if (s.getMonth() === e.getMonth()) return MO_S[s.getMonth()] + ' ' + s.getDate() + '–' + e.getDate(); return MO_S[s.getMonth()] + ' ' + s.getDate() + ' – ' + MO_S[e.getMonth()] + ' ' + e.getDate(); }
  function setLabel() {
    var l = byId('dlabel'), t = byId('mtitle');
    if (view === 'day') { var dd = DAYS[dayView]; l.textContent = dd.d + ' ' + dd.dt; t.innerHTML = '<span class="thin">' + WD_L[dayView] + '</span> ' + MO_S[dd.dobj.getMonth()] + ' ' + dd.dobj.getDate(); }
    else if (view === 'week') { l.textContent = weekRangeLabel(); t.innerHTML = 'Week of <span class="thin">' + weekRangeLabel() + '</span>'; }
    else { var a = addDays(weekStart, 3); l.textContent = MO_L[a.getMonth()] + ' ' + a.getFullYear(); t.innerHTML = '<span class="thin">' + MO_L[a.getMonth()] + '</span> ' + a.getFullYear(); }
  }

  // ── pay-period indicator ──
  // The inclusive [start,end] service-date range currently on screen.
  function viewedRange() {
    if (view === 'day') return { s: DAYS[dayView].iso, e: DAYS[dayView].iso };
    if (view === 'week') return { s: DAYS[0].iso, e: DAYS[6].iso };
    var a = addDays(weekStart, 3), y = a.getFullYear(), m = a.getMonth();
    return { s: ymd(new Date(y, m, 1)), e: ymd(new Date(y, m + 1, 0)) }; // full month
  }
  // "Jul 11-24" (same month) or "Jun 27-Jul 10" (spanning months).
  function ppRange(startISO, endISO) {
    var s = parseISO(startISO), e = parseISO(endISO);
    if (s.getMonth() === e.getMonth()) return MO_S[s.getMonth()] + ' ' + s.getDate() + '-' + e.getDate();
    return MO_S[s.getMonth()] + ' ' + s.getDate() + '-' + MO_S[e.getMonth()] + ' ' + e.getDate();
  }
  // lock_at rendered as its America/Los_Angeles calendar date, e.g. "Jul 25".
  function ppClose(lockISO) {
    try {
      // Tolerate "YYYY-MM-DD hh:mm:ss-07" (space + minutes-less offset) as well
      // as the canonical ISO the client returns.
      var iso = String(lockISO).replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
      var d = new Date(iso);
      if (isNaN(d.getTime())) return null;
      return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' }).format(d);
    } catch { return null; }
  }
  function renderPayPeriod() {
    var el = byId('payperiod'); if (!el) return;
    var r = viewedRange();
    // Every pay period overlapping the viewed range, earliest first.
    var hits = (PAYPERIODS || [])
      .filter(function (p) { return p.period_start && p.period_end && p.period_start <= r.e && p.period_end >= r.s; })
      .sort(function (a, b) { return a.period_start < b.period_start ? -1 : (a.period_start > b.period_start ? 1 : 0); });
    if (!hits.length) { el.className = 'payperiod muted'; el.textContent = 'Pay period: not set'; return; }
    el.className = 'payperiod';
    if (hits.length === 1) {
      var p = hits[0];
      var close = p.lock_at ? ppClose(p.lock_at) : null;
      el.textContent = 'Pay period: ' + ppRange(p.period_start, p.period_end) + (close ? ' · closes ' + close : '');
    } else {
      el.textContent = 'Pay periods: ' + hits.map(function (p) { return ppRange(p.period_start, p.period_end); }).join(' / ');
    }
  }

  function render() { if (!DAYS.length) { return; } if (view === 'week') renderWeek(); else if (view === 'day') renderDay(); else renderMonth(); renderStats(); renderRail(); renderPayPeriod(); root.querySelector('.strip').style.display = 'grid'; if (view !== 'month') { byId('railpanels').style.display = 'flex'; byId('layoutgrid').style.gridTemplateColumns = ''; } else { byId('railpanels').style.display = 'none'; byId('layoutgrid').style.gridTemplateColumns = '1fr'; } setLabel(); }
  function setView(v) { view = v;[].forEach.call(root.querySelectorAll('#seg button'), function (b) { b.classList.toggle('on', b.getAttribute('data-v') === v); }); render(); }
  root.querySelectorAll('#seg button').forEach(function (b) { b.onclick = function () { setView(b.getAttribute('data-v')); }; });

  // prev/next navigate the displayed period and re-fetch. Navigation is never
  // blocked — any week (past the loaded history, into the future) can be opened;
  // an empty week simply renders a full, fillable grid.
  function go(delta) {
    if (view === 'day') { var nd = dayView + delta; while (nd < 0) { weekStart = addDays(weekStart, -7); nd += 7; } while (nd > 6) { weekStart = addDays(weekStart, 7); nd -= 7; } dayView = nd; loadWeek(weekStart); }
    else if (view === 'week') { weekStart = addDays(weekStart, 7 * delta); loadWeek(weekStart); }
    else { var a = addDays(weekStart, 3); var nm = new Date(a.getFullYear(), a.getMonth() + delta, 15); weekStart = saturdayOf(nm); loadWeek(weekStart); }
  }
  byId('prev').onclick = function () { go(-1); };
  byId('next').onclick = function () { go(1); };
  byId('theme').onclick = function () { var r = root; r.setAttribute('data-theme', r.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); };
  __on('keydown', function (e) { if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { if (e.key === 'Escape') e.target.blur(); return; } var bb = e.target.closest && e.target.closest('.brkbtn'); if (bb && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) { e.preventDefault(); e.stopPropagation(); showBrk(bb); return; } if (e.key === '1') setView('day'); else if (e.key === '2') setView('week'); else if (e.key === '3') setView('month'); else if (e.key === '/') { e.preventDefault(); byId('q').focus(); } else if (e.key === 'Escape') { closeDrawer(); closePop(); closeModal(); editpop.style.display = 'none'; calpop.style.display = 'none'; } });

  // ── live loaders ──
  function buildDays(ws) { DAYS = []; for (var i = 0; i < 7; i++) { var dt = addDays(ws, i); DAYS.push({ d: DOW[i], dt: (dt.getMonth() + 1) + '/' + dt.getDate(), iso: ymd(dt), dobj: dt }); } var ti = dayIndex(ymd(realToday)); todayCol = ti; TODAY = ti >= 0 ? ti : 0; }

  // A stored `time` ("HH:MM:SS" | "HH:MM" | null) as compact "H:MM".
  function fmtBrk(t) { if (!t) return ''; var p = String(t).split(':'); return (+p[0]) + ':' + p[1]; }
  // The row's auto-staggered break windows as "7:30–8:30, 12:00–13:00, …".
  function brkWins(r) {
    return [[r.break_1_start, r.break_1_end], [r.break_2_start, r.break_2_end], [r.break_3_start, r.break_3_end]]
      .map(function (p) { return (p[0] && p[1]) ? (fmtBrk(p[0]) + '–' + fmtBrk(p[1])) : null; })
      .filter(Boolean).join(', ');
  }

  function applyWeek(rows, timeOff) {
    var slotSeen = {}, byHomeDay = {}, nameInfo = {};
    CARDMETA = {}; SLOTUSED = {}; AID_META = {};
    function emptyDays() { return [[], [], [], [], [], [], []]; }
    function emptyUsed() { return [{}, {}, {}, {}, {}, {}, {}]; }
    // Rows grouped per (home, day) so a PARTIAL DAY / HANDOVER — two caregivers
    // dividing one day at one home — is judged against the people who actually
    // cover the rest of the day, instead of each leg reading as an uncovered home.
    var ROWS_BY_CELL = {};
    rows.forEach(function (r) {
      var ck = r.facility_id + '|' + r.service_date;
      (ROWS_BY_CELL[ck] || (ROWS_BY_CELL[ck] = [])).push(r);
    });
    rows.forEach(function (r) {
      var f = FACS_BY_ID[r.facility_id]; if (!f) return; var hn = parseInt(f.home_number, 10); if (isNaN(hn)) return;
      var di = dayIndex(r.service_date); if (di < 0) return;
      if (!byHomeDay[hn]) byHomeDay[hn] = emptyDays();
      if (!SLOTUSED[hn]) SLOTUSED[hn] = emptyUsed();
      var stf = r.staff_id ? STAFF_BY_ID[r.staff_id] : null;
      var rawSN = (r.source_name == null || r.source_name === '') ? null : r.source_name;
      // Display name: the linked staff record wins (first + last), falling back
      // to the raw spreadsheet text ONLY when the row is unlinked. A row that is
      // neither linked nor named renders "Unassigned" — never a bare blank.
      var sn = stf ? (stf.name || rawSN || 'Unassigned') : (rawSN != null ? rawSN : 'Unassigned');
      var slot = r.slot || 1;
      byHomeDay[hn][di].push({ name: sn, slot: slot, id: r.id, staff_id: r.staff_id || null, linked: !!stf, br: brkWins(r), bm: !!r.breaks_manual, bmr: r.breaks_manual_reason || '', ns: evaluateShiftHours(r, siblingCoverage(r, ROWS_BY_CELL[r.facility_id + '|' + r.service_date] || [])) });
      SLOTUSED[hn][di][slot] = true;
      slotSeen[hn] = Math.max(slotSeen[hn] || 1, slot);
      // AID_META restores the ORIGINAL row on undo — keep the raw source_name.
      if (r.id) AID_META[r.id] = { facility_id: r.facility_id, service_date: r.service_date, slot: slot, staff_id: r.staff_id || null, source_name: rawSN };
      if (!nameInfo[sn]) nameInfo[sn] = stf ? { staff_id: r.staff_id, ph: stf.ph, em: stf.em, st: stf.st, role: stf.role, linked: true } : { staff_id: null, ph: null, em: null, st: 'active', role: null, linked: false };
    });
    // FAC = the stable 29 homes (so empty/future weeks render a full grid),
    // merged with any home present in the rows that isn't in the canonical list.
    var byN = {}; HOMES.forEach(function (hm) { byN[hm.n] = { n: hm.n, name: hm.name, llc: hm.llc, cap: hm.cap, slots: 1, status: hm.status, id: hm.id, notes: [] }; });
    Object.keys(byHomeDay).forEach(function (k) { var hn = +k; if (byN[hn]) return; var found = null; Object.keys(FACS_BY_ID).forEach(function (id) { var ff = FACS_BY_ID[id]; if (parseInt(ff.home_number, 10) === hn) found = ff; }); if (found) byN[hn] = { n: hn, name: found.name, llc: found.llc, cap: found.capacity, slots: 1, status: found.status, id: found.id, notes: [] }; });
    FAC = Object.keys(byN).map(function (k) { return byN[k]; }).sort(function (a, b) { return a.n - b.n; });
    FAC.forEach(function (f) { f.slots = Math.max(1, slotSeen[f.n] || 1); });
    A = {}; FAC.forEach(function (f) { A[f.n] = []; CARDMETA[f.n] = []; if (!SLOTUSED[f.n]) SLOTUSED[f.n] = emptyUsed(); for (var d = 0; d < 7; d++) { var cell = (byHomeDay[f.n] && byHomeDay[f.n][d]) || []; cell.sort(function (a, b) { return a.slot - b.slot; }); A[f.n][d] = cell.map(function (c) { return c.name; }); CARDMETA[f.n][d] = cell; } });
    // DIR/DIRMAP: full staff directory + per-name (source_name) supplementary
    DIR = STAFF.slice(); DIRMAP = {}; DIR.forEach(function (s) { DIRMAP[s.name] = { n: s.name, ph: s.ph, em: s.em, st: s.st, role: s.role, staff_id: s.id, linked: true }; });
    NAMEINFO = nameInfo;
    Object.keys(nameInfo).forEach(function (sn) { var ni = nameInfo[sn]; DIRMAP[sn] = { n: sn, ph: ni.ph, em: ni.em, st: ni.st, role: ni.role, staff_id: ni.staff_id, linked: ni.linked }; });
    // POOL: active staff not scheduled this week (by name or by linked id)
    var schedSet = {}; FAC.forEach(function (f) { for (var d = 0; d < 7; d++) A[f.n][d].forEach(function (n) { schedSet[n] = 1; }); });
    var schedIds = {}; Object.keys(nameInfo).forEach(function (sn) { if (nameInfo[sn].staff_id) schedIds[nameInfo[sn].staff_id] = 1; });
    POOL = STAFF.filter(function (s) { return s.st === 'active' && !s.dnr && !schedSet[s.name] && !schedIds[s.id]; }).map(function (s) { return s.name; });
    // META: reset per week; map any time_off overlapping the week to off blocks
    META = {};
    (timeOff || []).forEach(function (t) {
      Object.keys(nameInfo).forEach(function (sn) {
        if (nameInfo[sn].staff_id && nameInfo[sn].staff_id === t.staff_id) {
          var days = []; for (var d = 0; d < 7; d++) { var iso = DAYS[d].iso; if (iso >= t.starts_on && (!t.ends_on || iso <= t.ends_on)) days.push(d); }
          if (days.length) ensure(sn).off = (days.length === 7) ? { scope: 'week', reason: t.reason, anchor: 0, note: t.note } : { scope: 'range', reason: t.reason, days: days, anchor: days[0], note: t.note };
        }
      });
    });
  }

  // Header counts key off staff_id, not the display label:
  //   caregivers on the board = COUNT(DISTINCT staff_id) WHERE staff_id NOT NULL
  //   unlinked                = COUNT(*) rows WHERE staff_id IS NULL
  function updateMsub() {
    var staffIds = {}, unlinked = 0;
    FAC.forEach(function (f) {
      for (var d = 0; d < 7; d++) {
        (CARDMETA[f.n] && CARDMETA[f.n][d] ? CARDMETA[f.n][d] : []).forEach(function (c) {
          if (c.staff_id) staffIds[c.staff_id] = 1; else unlinked++;
        });
      }
    });
    var caregivers = Object.keys(staffIds).length;
    byId('msub').innerHTML = FAC.length + ' home' + (FAC.length === 1 ? '' : 's') + ' · ' + caregivers + ' caregiver' + (caregivers === 1 ? '' : 's') + ' on the board · <b>' + unlinked + '</b> unlinked';
  }

  function loadWeek(ws, after) {
    weekStart = saturdayOf(ws); var wsISO = ymd(weekStart), weISO = ymd(addDays(weekStart, 6));
    var seq = ++loadSeq;
    byId('stage').innerHTML = '<div class="empty" style="padding:34px">Loading schedule…</div>';
    Promise.all([api.getWeek(wsISO, weISO), api.getWeekUnavailability ? api.getWeekUnavailability(wsISO, weISO) : Promise.resolve([])]).then(function (res) {
      if (disposed || seq !== loadSeq) return;
      buildDays(weekStart); applyWeek(res[0] || [], res[1] || []); render(); updateMsub(); if (after) after();
    }).catch(function (e) { if (disposed || seq !== loadSeq) return; byId('stage').innerHTML = '<div class="empty" style="padding:34px">Could not load schedule — ' + esc((e && e.message) || e) + '</div>'; });
  }

  function boot() {
    byId('stage').innerHTML = '<div class="empty" style="padding:34px">Loading live schedule…</div>';
    api.getBootstrap().then(function (b) {
      if (disposed) return;
      STAFF = b.staff || []; STAFF_BY_ID = {}; STAFF.forEach(function (s) { STAFF_BY_ID[s.id] = s; });
      FACS_BY_ID = b.facById || {}; RANGE = b.range || { min: null, max: null };
      HOMES = b.homes || []; HOMES_BY_N = {}; HOMES.forEach(function (hm) { HOMES_BY_N[hm.n] = hm; });
      LLCLABELS = b.llcLabels || {}; PAYPERIODS = b.payPeriods || [];
      DOCNOUNS = b.docNounByFacility || {};
      // LLC filter options: friendly display names, alphabetical, "All LLCs"
      // pinned first (static option in SHELL_HTML). Only eligible LLCs (≥1
      // active 'main' facility) are included — computed in getBootstrap.
      if (!llcReady) { (b.llcOptions || []).forEach(function (o) { var op = document.createElement('option'); op.value = o.code; op.textContent = o.name; sel.appendChild(op); }); llcReady = true; }
      // default to the most recent loaded week
      if (RANGE.max) weekStart = saturdayOf(parseISO(RANGE.max));
      dayView = todayCol >= 0 ? todayCol : 0;
      loadWeek(weekStart);
    }).catch(function (e) { if (disposed) return; byId('stage').innerHTML = '<div class="empty" style="padding:34px">Could not connect to the schedule — ' + esc((e && e.message) || e) + '</div>'; });
  }
  boot();

  return function cleanup() {
    disposed = true;
    __listeners.forEach(function (l) { document.removeEventListener(l[0], l[1]); });
    __listeners = [];
  };
}

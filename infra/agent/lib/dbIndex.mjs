// Database knowledge, folded from the committed migrations. PURE apart from reading files: no network, no database.
//
// WHY THIS EXISTS. The architecture index (archIndex.mjs) maps the SOURCE: modules, imports, routes, and the names of the tables
// and RPCs each file touches. It knows nothing about the database those names refer to - what columns a table has, which
// constraint would refuse a write, which policy decides who may read it, which trigger fires, which function is SECURITY DEFINER.
// An agent asked "can a former resident be entered as a lead again?" has to know that `lead` has a duplicate-person guard trigger
// and a CHECK on its status before it can answer. This module folds the 459 committed migrations, in version order, into a
// current-state model of the schema, and records WHICH FILE each fact came from.
//
// WHAT IT IS NOT. It is not the live database. Two things make the repo-derived model incomplete, and both are recorded rather
// than hidden (see CLAUDE.md section 0A):
//   * the base tables (accounting_invoice, task, staff, llc, vendor, ...) predate the migration ledger and exist in NO committed
//     file, so they appear here only through the ALTERs that touched them later;
//   * 239 migrations were applied directly over the MCP before #806 recovered them, and DO blocks / dynamic SQL cannot be folded
//     statically at all.
// `docs/agent/context/db-baseline.json` carries the live-read facts for exactly those gaps, and `compareWithBaseline` reports
// the difference. Every answer from this module is a candidate to verify, never a proof.

import fs from "node:fs";
import path from "node:path";
import { splitStatements, splitTopLevel, firstParenBody, normalizeStatement } from "./sqlStatements.mjs";

export const DB_INDEX_VERSION = 1;
const MIGRATION_RE = /^(\d{14})_([A-Za-z0-9_.-]+)\.sql$/;
const CONSTRAINT_START = /^(constraint\b|primary key\b|unique\b|check\b|foreign key\b|exclude\b)/i;
const TYPE_ENDS = /\s+(?:not\s+null|null\b|default\b|references\b|check\b|unique\b|primary\s+key|generated\b|collate\b|constraint\b|storage\b|compression\b|deferrable\b|initially\b)/i;

const unqual = (n) => String(n ?? "").replace(/^(public|auth|storage|extensions|cron|vault|graphql|realtime)\./i, "").replace(/^"(.*)"$/, "$1").toLowerCase();
const qual = (n) => {
  const s = String(n ?? "").replace(/"/g, "").toLowerCase();
  return s.includes(".") ? s : `public.${s}`;
};
const touch = (o, file) => { if (o && !o.touched_in.includes(file)) o.touched_in.push(file); };

/** List the migration files in ledger (version) order. */
export function migrationFiles(root) {
  const dir = path.join(root, "supabase/migrations");
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => MIGRATION_RE.test(n)).sort().map((n) => ({ path: `supabase/migrations/${n}`, version: n.slice(0, 14), name: n }));
}

function parseColumnDef(def) {
  const m = /^("?[A-Za-z_][\w$]*"?)\s+([\s\S]+)$/.exec(def.trim());
  if (!m) return null;
  const name = m[1].replace(/"/g, "").toLowerCase();
  if (CONSTRAINT_START.test(def)) return null;
  const rest = m[2];
  // The type runs from the column name to the first column-constraint keyword. Cutting at a comma instead would lose
  // numeric(12,2), and taking the whole remainder would record "uuid primary key" as a type.
  const cut = rest.search(TYPE_ENDS);
  const type = (cut === -1 ? rest : rest.slice(0, cut)).trim().toLowerCase().replace(/\s+/g, " ");
  const notNull = /\bnot\s+null\b/i.test(rest);
  const def_ = /\bdefault\s+(.+?)(?=\s+(?:not\s+null|references|check|unique|primary\s+key|generated)\b|$)/i.exec(rest)?.[1]?.trim() ?? null;
  const refs = /\breferences\s+([\w".]+)\s*(?:\(\s*([\w", ]+)\s*\))?/i.exec(rest);
  return {
    name,
    type,
    nullable: !notNull && !/\bprimary\s+key\b/i.test(rest),
    default: def_ && def_.length < 200 ? def_ : def_ ? `${def_.slice(0, 197)}...` : null,
    references: refs ? { table: unqual(refs[1]), columns: (refs[2] ?? "").split(",").map((c) => c.replace(/"/g, "").trim()).filter(Boolean) } : null,
    primary_key: /\bprimary\s+key\b/i.test(rest) || null,
  };
}

function tableOf(model, name, file, { create = false } = {}) {
  const key = unqual(name);
  if (!key) return null;
  const t = (model.tables[key] ??= { name: key, created_in: create ? file : null, dropped_in: null, touched_in: [], rls: null, columns: {}, constraints: {}, indexes: {}, triggers: [], policies: [] });
  if (create && !t.created_in) t.created_in = file;
  if (t.dropped_in && create) { t.dropped_in = null; t.recreated_in = file; }
  touch(t, file);
  return t;
}

/**
 * Strip the plpgsql wrapper off a statement found INSIDE a DO block, so the DDL it performs can be read:
 *   "perform cron.schedule(...)"                      -> "cron.schedule(...)"
 *   "if not exists (...) then create policy p on t"    -> "create policy p on t"
 *   "execute 'alter table x add column y text'"        -> "alter table x add column y text"
 * Returns null when what is left is dynamic (execute format(...), a built string) and cannot be read statically.
 */
export function prepareInner(sql) {
  let s = normalizeStatement(sql);
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(/^(?:begin|declare|end\s+if|end\s+loop|end)\b\s*/i, "");
    s = s.replace(/^(?:els?e|elsif\s+[\s\S]*?\bthen|if\s+[\s\S]*?\bthen|while\s+[\s\S]*?\bloop|for\s+[\s\S]*?\bloop)\s+/i, "");
    s = s.replace(/^perform\s+/i, "");
    s = s.replace(/\s+end\s+if$/i, "");
    const ex = /^execute\s+([\s\S]+)$/i.exec(s);
    if (ex) {
      const str = /^'((?:[^']|'')*)'$/.exec(ex[1].trim());
      if (!str) return null;                                  // execute format(...) / a variable: dynamic, not readable
      s = str[1].replace(/''/g, "'").trim();
    }
    if (s === before) break;
  }
  return s.trim() || null;
}

/** Fold one statement into the model. Exported so a test can drive single statements. */
export function foldStatement(model, sql, file, line = 0, depth = 0) {
  const s = normalizeStatement(sql);
  const low = s.toLowerCase();
  let m;

  // A DO block is plpgsql, not DDL - but the repository uses it for guarded DDL (create policy if missing, cron.schedule,
  // grants behind a role check). Read what it performs, one level deep, and record the block either way: anything dynamic
  // inside it is a hole in this model, and a hole that is counted is one an agent can be told about.
  if (/^do\b/i.test(low)) {
    const body = /\$([A-Za-z_]\w*)?\$([\s\S]*)\$\1?\$/.exec(sql.replace(/^\s*do\s*/i, ""));
    let read = 0, dynamic = 0;
    if (body && depth === 0) {
      for (const st of splitStatements(body[2])) {
        const inner = prepareInner(st.sql);
        if (!inner) { dynamic++; continue; }
        if (!/^(create|alter|drop|grant|revoke|comment|insert|update|delete|cron\.|select\s+cron\.)/i.test(inner)) continue;
        read++;
        foldStatement(model, inner, file, line + st.line - 1, depth + 1);
      }
    }
    model.dynamic_blocks.push({ file, line, statements_read: read, statements_dynamic: dynamic });
    return;
  }

  if ((m = /^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([\w".]+)/i.exec(s))) {
    const t = tableOf(model, m[1], file, { create: true });
    const body = firstParenBody(s);
    if (t && body) for (const part of splitTopLevel(body)) {
      if (CONSTRAINT_START.test(part)) {
        const cn = /^constraint\s+([\w"]+)\s+(.*)$/i.exec(part);
        const name = cn ? cn[1].replace(/"/g, "").toLowerCase() : `${t.name}_${Object.keys(t.constraints).length}_inline`;
        t.constraints[name] = { kind: (/(primary key|unique|check|foreign key|exclude)/i.exec(part)?.[1] ?? "other").toLowerCase(), expr: (cn ? cn[2] : part).slice(0, 400), in: file };
        continue;
      }
      const col = parseColumnDef(part);
      if (col) t.columns[col.name] = { ...col, added_in: file };
    }
    return;
  }

  if ((m = /^alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?([\w".]+)\s+(.*)$/i.exec(s))) {
    const t = tableOf(model, m[1], file);
    if (!t) return;
    for (const action of splitTopLevel(m[2])) {
      const a = action.trim();
      let x;
      if ((x = /^add\s+column\s+(?:if\s+not\s+exists\s+)?(.*)$/i.exec(a))) {
        const col = parseColumnDef(x[1]);
        if (col) t.columns[col.name] = { ...(t.columns[col.name] ?? {}), ...col, added_in: t.columns[col.name]?.added_in ?? file, changed_in: t.columns[col.name] ? file : undefined };
      } else if ((x = /^drop\s+column\s+(?:if\s+exists\s+)?([\w"]+)/i.exec(a))) {
        const c = x[1].replace(/"/g, "").toLowerCase();
        if (t.columns[c]) t.columns[c].dropped_in = file; else t.columns[c] = { name: c, dropped_in: file, added_in: null };
      } else if ((x = /^alter\s+column\s+([\w"]+)\s+(.*)$/i.exec(a))) {
        const c = x[1].replace(/"/g, "").toLowerCase();
        const col = (t.columns[c] ??= { name: c, type: null, nullable: null, default: null, added_in: null });
        col.changed_in = file;
        if (/^set\s+not\s+null/i.test(x[2])) col.nullable = false;
        if (/^drop\s+not\s+null/i.test(x[2])) col.nullable = true;
        if (/^type\s+/i.test(x[2])) col.type = x[2].replace(/^type\s+/i, "").split(/\s+using\b/i)[0].trim().toLowerCase();
        if (/^set\s+default\s+/i.test(x[2])) col.default = x[2].replace(/^set\s+default\s+/i, "").slice(0, 200);
        if (/^drop\s+default/i.test(x[2])) col.default = null;
      } else if ((x = /^add\s+constraint\s+([\w"]+)\s+(.*)$/i.exec(a))) {
        t.constraints[x[1].replace(/"/g, "").toLowerCase()] = { kind: (/(primary key|unique|check|foreign key|exclude)/i.exec(x[2])?.[1] ?? "other").toLowerCase(), expr: x[2].slice(0, 400), in: file };
      } else if ((x = /^drop\s+constraint\s+(?:if\s+exists\s+)?([\w"]+)/i.exec(a))) {
        const n = x[1].replace(/"/g, "").toLowerCase();
        if (t.constraints[n]) t.constraints[n].dropped_in = file; else t.constraints[n] = { kind: "unknown", dropped_in: file, in: null };
      } else if (/^enable\s+row\s+level\s+security/i.test(a)) t.rls = { enabled: true, in: file };
      else if (/^disable\s+row\s+level\s+security/i.test(a)) t.rls = { enabled: false, in: file };
      else if (/^force\s+row\s+level\s+security/i.test(a)) t.rls = { enabled: true, forced: true, in: file };
      else if ((x = /^rename\s+to\s+([\w"]+)/i.exec(a))) {
        // A rename is NOT a creation: the table keeps its identity, its columns and its (possibly unknown) origin. Treating it as a
        // creation made `task` - renamed from `compliance_task`, which predates the ledger - look as if a committed file created it.
        const to = unqual(x[1]);
        t.renamed_to = to;
        model.tables[to] = { ...t, name: to, renamed_from: t.name, columns: { ...t.columns }, constraints: { ...t.constraints }, indexes: { ...t.indexes }, policies: [...t.policies], triggers: [...t.triggers], touched_in: [...t.touched_in] };
        delete model.tables[t.name];
        model.table_renames.push({ from: t.name, to, in: file });
      }
      else if ((x = /^rename\s+column\s+([\w"]+)\s+to\s+([\w"]+)/i.exec(a))) {
        const from = x[1].replace(/"/g, "").toLowerCase(), to = x[2].replace(/"/g, "").toLowerCase();
        t.columns[to] = { ...(t.columns[from] ?? { name: to, type: null }), name: to, renamed_from: from, changed_in: file };
        delete t.columns[from];
      }
    }
    return;
  }

  if ((m = /^drop\s+table\s+(?:if\s+exists\s+)?([\w".,\s]+?)(?:\s+cascade|\s+restrict)?$/i.exec(s))) {
    for (const n of m[1].split(",")) { const t = model.tables[unqual(n)]; if (t) { t.dropped_in = file; touch(t, file); } }
    return;
  }

  if ((m = /^create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?([\w".]+)/i.exec(s))) {
    const k = unqual(m[1]);
    const v = (model.views[k] ??= { name: k, created_in: file, touched_in: [], materialized: /materialized/i.test(s) });
    v.definition_chars = s.length; touch(v, file);
    v.reads = [...new Set([...s.matchAll(/\b(?:from|join)\s+([\w".]+)/gi)].map((x) => unqual(x[1])).filter((n) => n && !/^\(/.test(n)))].slice(0, 30);
    return;
  }
  if ((m = /^drop\s+view\s+(?:if\s+exists\s+)?([\w".]+)/i.exec(s))) { const v = model.views[unqual(m[1])]; if (v) { v.dropped_in = file; touch(v, file); } return; }

  if ((m = /^create\s+(?:or\s+replace\s+)?function\s+([\w".]+)\s*\(/i.exec(s))) {
    const name = unqual(m[1]);
    const args = (firstParenBody(s) ?? "").trim();
    const argTypes = splitTopLevel(args).map((a) => {
      const t = /^(?:(?:in|out|inout|variadic)\s+)?(?:([\w"]+)\s+)?(.+?)(?:\s+default\s+.*)?$/i.exec(a.trim());
      return (t?.[2] ?? a).trim().toLowerCase();
    }).filter(Boolean);
    const key = `${name}(${argTypes.join(",")})`;
    const f = (model.functions[key] ??= { name, signature: key, arg_types: argTypes, created_in: file, touched_in: [] });
    f.returns = (/\breturns\s+(setof\s+)?([\w".\[\] ]+?)(?=\s+(?:language|as|stable|immutable|volatile|security|set|strict|parallel|cost|rows|window|\$)|$)/i.exec(s)?.[0] ?? "").replace(/^returns\s+/i, "").trim().toLowerCase() || null;
    f.language = /\blanguage\s+([\w]+)/i.exec(s)?.[1]?.toLowerCase() ?? null;
    f.security = /\bsecurity\s+definer\b/i.test(s) ? "definer" : /\bsecurity\s+invoker\b/i.test(s) ? "invoker" : null;
    f.volatility = /\b(immutable|stable|volatile)\b/i.exec(s)?.[1]?.toLowerCase() ?? null;
    f.search_path = /\bset\s+search_path\s*=\s*([^;$]+?)(?=\s+as\b|$)/i.exec(s)?.[1]?.trim() ?? null;
    f.body_chars = s.length;
    f.raises_42501 = /42501/.test(s) || null;                       // refuses the caller: an access rule lives in the body
    f.reads_tables = [...new Set([...s.matchAll(/\b(?:from|join|into|update|delete\s+from)\s+(?:only\s+)?([\w".]+)/gi)].map((x) => unqual(x[1])).filter((n) => n && !/^(select|lateral|unnest|jsonb|generate|\()/.test(n)))].slice(0, 40);
    f.calls_functions = [...new Set([...s.matchAll(/\bpublic\.([a-z_]\w*)\s*\(/gi)].map((x) => x[1].toLowerCase()))].filter((n) => n !== name.replace(/^public\./, "")).slice(0, 30);
    touch(f, file);
    return;
  }
  if ((m = /^drop\s+function\s+(?:if\s+exists\s+)?([\w".]+)/i.exec(s))) {
    const name = unqual(m[1]);
    for (const [k, f] of Object.entries(model.functions)) if (f.name === name) { f.dropped_in = file; touch(f, k === k ? file : file); }
    model.function_drops.push({ name, file });
    return;
  }

  if ((m = /^create\s+policy\s+("(?:[^"]|"")+"|[\w]+)\s+on\s+([\w".]+)\s*(.*)$/i.exec(s))) {
    const pname = m[1].replace(/^"(.*)"$/, "$1").replace(/""/g, '"').toLowerCase();
    const table = unqual(m[2]);
    const rest = m[3];
    const key = `${table}.${pname}`;
    const p = (model.policies[key] ??= { name: pname, table, created_in: file, touched_in: [] });
    p.permissive = /\bas\s+restrictive\b/i.test(rest) ? "restrictive" : "permissive";
    p.command = (/\bfor\s+(all|select|insert|update|delete)\b/i.exec(rest)?.[1] ?? "all").toLowerCase();
    p.roles = (/\bto\s+([\w, ]+?)(?=\s+(?:using|with check)\b|$)/i.exec(rest)?.[1] ?? "").split(",").map((r) => r.trim()).filter(Boolean);
    p.using = /\busing\s*\(/i.test(rest) ? firstParenBody(rest.slice(rest.toLowerCase().indexOf("using")))?.slice(0, 400) ?? null : null;
    const wc = rest.toLowerCase().indexOf("with check");
    p.with_check = wc === -1 ? null : firstParenBody(rest.slice(wc))?.slice(0, 400) ?? null;
    touch(p, file);
    const t = model.tables[table]; if (t && !t.policies.includes(pname)) t.policies.push(pname);
    return;
  }
  if ((m = /^drop\s+policy\s+(?:if\s+exists\s+)?("(?:[^"]|"")+"|[\w]+)\s+on\s+([\w".]+)/i.exec(s))) {
    const key = `${unqual(m[2])}.${m[1].replace(/^"(.*)"$/, "$1").toLowerCase()}`;
    const p = model.policies[key]; if (p) { p.dropped_in = file; touch(p, file); }
    return;
  }

  if ((m = /^create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+([\w"]+)\s+(before|after|instead\s+of)\s+([\w\s,]+?)\s+on\s+([\w".]+)\s*(.*)$/i.exec(s))) {
    const name = m[1].replace(/"/g, "").toLowerCase();
    const table = unqual(m[4]);
    const key = `${table}.${name}`;
    const tr = (model.triggers[key] ??= { name, table, created_in: file, touched_in: [] });
    tr.timing = m[2].toLowerCase().replace(/\s+/g, " ");
    tr.events = m[3].toLowerCase().split(/\s+or\s+/).map((e) => e.trim().split(/\s+/)[0]).filter(Boolean);
    tr.for_each = /\bfor\s+each\s+(row|statement)\b/i.exec(m[5])?.[1]?.toLowerCase() ?? "statement";
    tr.when = /\bwhen\s*\(/i.test(m[5]) ? firstParenBody(m[5].slice(m[5].toLowerCase().indexOf("when")))?.slice(0, 300) ?? null : null;
    tr.function = unqual(/\bexecute\s+(?:function|procedure)\s+([\w".]+)/i.exec(m[5])?.[1] ?? "");
    touch(tr, file);
    const t = model.tables[table]; if (t && !t.triggers.includes(name)) t.triggers.push(name);
    return;
  }
  if ((m = /^drop\s+trigger\s+(?:if\s+exists\s+)?([\w"]+)\s+on\s+([\w".]+)/i.exec(s))) {
    const key = `${unqual(m[2])}.${m[1].replace(/"/g, "").toLowerCase()}`;
    const tr = model.triggers[key]; if (tr) { tr.dropped_in = file; touch(tr, file); }
    return;
  }

  if ((m = /^create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?([\w"]+)\s+on\s+(?:only\s+)?([\w".]+)\s*(.*)$/i.exec(s))) {
    const t = tableOf(model, m[3], file);
    if (t) t.indexes[m[2].replace(/"/g, "").toLowerCase()] = { unique: !!m[1], expr: (firstParenBody(m[4]) ?? "").slice(0, 300), where: /\bwhere\b/i.test(m[4]) ? m[4].slice(m[4].toLowerCase().lastIndexOf("where") + 5).trim().slice(0, 200) : null, in: file };
    return;
  }

  if ((m = /\bcron\.schedule\s*\(\s*'((?:[^']|'')+)'\s*,\s*'((?:[^']|'')+)'/i.exec(s))) {
    const job = m[1].replace(/''/g, "'");
    const c = (model.crons[job] ??= { jobname: job, created_in: file, touched_in: [] });
    c.schedule = m[2];
    c.calls_edge_function = /functions\/v1\/([\w-]+)/i.exec(s)?.[1] ?? null;
    c.calls_sql_function = c.calls_edge_function ? null : (/\bselect\s+(?:public\.)?([a-z_]\w*)\s*\(/i.exec(s.slice(s.toLowerCase().indexOf("cron.schedule")))?.[1] ?? null);
    touch(c, file);
    return;
  }
  if ((m = /\bcron\.(unschedule|alter_job)\b/i.exec(s))) {
    const job = /'((?:[^']|'')+)'/.exec(s)?.[1];
    const active = /\bactive\s*:?=\s*(true|false)\b/i.exec(s)?.[1];
    if (job && model.crons[job]) { const c = model.crons[job]; touch(c, file); if (m[1].toLowerCase() === "unschedule") c.unscheduled_in = file; if (active) c.active = active.toLowerCase() === "true"; }
    else model.cron_changes.push({ file, action: m[1].toLowerCase(), job: job ?? null, active: active ?? null });
    return;
  }

  if ((m = /^(grant|revoke)\s+([\s\S]+?)\s+on\s+(?:(function|table|sequence|schema|all\s+tables\s+in\s+schema)\s+)?([\s\S]+?)\s+(?:to|from)\s+([\w", ]+)$/i.exec(s))) {
    model.grants.push({ action: m[1].toLowerCase(), privileges: m[2].toLowerCase().slice(0, 80), object_kind: (m[3] ?? "table").toLowerCase(), object: m[4].replace(/\s+/g, " ").slice(0, 160), roles: m[5].split(",").map((r) => r.replace(/"/g, "").trim()), in: file });
    return;
  }

  if ((m = /^(insert\s+into|update|delete\s+from)\s+(?:only\s+)?([\w".]+)/i.exec(s))) {
    model.data_changes.push({ file, kind: m[1].toLowerCase().replace(/\s+/g, " "), table: unqual(m[2]) });
    return;
  }

  if ((m = /^comment\s+on\s+(\w+)\s+([\s\S]+?)\s+is\s+'((?:[^']|'')*)'$/i.exec(s))) {
    model.comments.push({ kind: m[1].toLowerCase(), object: unqual(m[2].split("(")[0]), text: m[3].replace(/''/g, "'").slice(0, 300), in: file });
    return;
  }

  if ((m = /^alter\s+policy\s+("(?:[^"]|"")+"|[\w]+)\s+on\s+([\w".]+)\s+(.*)$/i.exec(s))) {
    const key = `${unqual(m[2])}.${m[1].replace(/^"(.*)"$/, "$1").toLowerCase()}`;
    const p = model.policies[key];
    const ren = /^rename\s+to\s+("(?:[^"]|"")+"|[\w]+)/i.exec(m[3]);
    if (p) {
      touch(p, file);
      if (ren) { const to = ren[1].replace(/^"(.*)"$/, "$1").toLowerCase(); model.policies[`${p.table}.${to}`] = { ...p, name: to, renamed_from: p.name }; delete model.policies[key]; }
      else {
        if (/\busing\s*\(/i.test(m[3])) p.using = firstParenBody(m[3].slice(m[3].toLowerCase().indexOf("using")))?.slice(0, 400) ?? p.using;
        const wc = m[3].toLowerCase().indexOf("with check");
        if (wc !== -1) p.with_check = firstParenBody(m[3].slice(wc))?.slice(0, 400) ?? p.with_check;
        p.altered_in = file;
      }
    } else model.policy_changes.push({ file, policy: key, change: m[3].slice(0, 120) });
    return;
  }
  if ((m = /^drop\s+index\s+(?:concurrently\s+)?(?:if\s+exists\s+)?([\w".]+)/i.exec(s))) {
    const n = unqual(m[1]);
    for (const t of Object.values(model.tables)) if (t.indexes[n]) { t.indexes[n].dropped_in = file; touch(t, file); }
    return;
  }
  if ((m = /^comment\s+on\s+(\w+)\s+([\s\S]+?)\s+is\b/i.exec(s))) { model.comments.push({ kind: m[1].toLowerCase(), object: unqual(m[2].split("(")[0]), text: null, in: file }); return; }
  if (/^(notify|begin|commit|rollback|set\b|reset\b|analyze\b|vacuum\b|refresh\s+materialized|create\s+extension|create\s+schema|create\s+sequence|alter\s+sequence|alter\s+function|alter\s+default\s+privileges|security\s+label|with\b|create\s+temp|create\s+type|alter\s+type|create\s+trigger\s+if|alter\s+publication|create\s+publication|alter\s+table\s+if|select\b|truncate\b|alter\s+index|alter\s+view|alter\s+materialized)/i.test(low)) {
    model.ignored.push({ file, kind: low.split(/\s+/).slice(0, 2).join(" ") });
    return;
  }

  model.unclassified.push({ file, line, head: s.slice(0, 80) });
}

/** Fold a list of { path, sql } (already in ledger order) into the schema model. */
export function foldSql(files) {
  const model = {
    schema_version: DB_INDEX_VERSION, migrations: files.length,
    tables: {}, views: {}, functions: {}, policies: {}, triggers: {}, crons: {},
    grants: [], data_changes: [], comments: [], dynamic_blocks: [], cron_changes: [], function_drops: [], policy_changes: [], table_renames: [], ignored: [], unclassified: [],
  };
  for (const f of files) {
    for (const st of splitStatements(f.sql)) {
      try { foldStatement(model, st.sql, f.path, st.line); }
      catch (e) { model.unclassified.push({ file: f.path, line: st.line, head: `parse error: ${String(e.message).slice(0, 60)}` }); }
    }
  }
  model.counts = {
    tables: Object.values(model.tables).filter((t) => !t.dropped_in).length,
    tables_created_in_repo: Object.values(model.tables).filter((t) => t.created_in && !t.dropped_in).length,
    tables_altered_only: Object.values(model.tables).filter((t) => !t.created_in && !t.dropped_in).length,
    views: Object.values(model.views).filter((v) => !v.dropped_in).length,
    functions: Object.values(model.functions).filter((f) => !f.dropped_in).length,
    policies: Object.values(model.policies).filter((p) => !p.dropped_in).length,
    triggers: Object.values(model.triggers).filter((t) => !t.dropped_in).length,
    crons: Object.keys(model.crons).length,
    dynamic_blocks: model.dynamic_blocks.length,
    statements_read_in_do_blocks: model.dynamic_blocks.reduce((n, b) => n + (b.statements_read ?? 0), 0),
    statements_dynamic_in_do_blocks: model.dynamic_blocks.reduce((n, b) => n + (b.statements_dynamic ?? 0), 0),
    unclassified: model.unclassified.length,
  };
  return model;
}

export function buildDbIndex({ root }) {
  const files = migrationFiles(root).map((f) => {
    let sql = "";
    try { sql = fs.readFileSync(path.join(root, f.path), "utf8"); } catch { /* unreadable */ }
    return { path: f.path, version: f.version, sql };
  });
  const model = foldSql(files);
  model.last_migration = files.at(-1)?.version ?? null;
  return model;
}

// ---- queries (pure over a model) -------------------------------------------------------------------------------------

/** Everything the repository knows about one table, with the file each fact came from. */
export function describeTable(model, name) {
  const t = model.tables[unqual(name)];
  if (!t) return null;
  const policies = Object.values(model.policies).filter((p) => p.table === t.name && !p.dropped_in);
  const triggers = Object.values(model.triggers).filter((x) => x.table === t.name && !x.dropped_in);
  const columns = Object.values(t.columns).filter((c) => !c.dropped_in);
  return {
    table: t.name,
    created_in: t.created_in,
    predates_the_ledger: !t.created_in || null,          // exists in live but no CREATE TABLE in any committed file
    rls: t.rls,
    columns,
    column_count: columns.length,
    constraints: Object.entries(t.constraints).filter(([, c]) => !c.dropped_in).map(([name, c]) => ({ name, ...c })),
    indexes: Object.entries(t.indexes).map(([name, i]) => ({ name, ...i })),
    policies: policies.map((p) => ({ name: p.name, command: p.command, permissive: p.permissive, roles: p.roles, using: p.using, with_check: p.with_check, in: p.created_in })),
    triggers: triggers.map((x) => ({ name: x.name, timing: x.timing, events: x.events, for_each: x.for_each, function: x.function, when: x.when, in: x.created_in })),
    data_migrations: model.data_changes.filter((d) => d.table === t.name).slice(-10),
    touched_by_migrations: t.touched_in.length,
    last_touched_in: t.touched_in.at(-1) ?? null,
  };
}

/** Functions whose name matches, newest definition first (a function is usually replaced many times). */
export function describeFunction(model, name) {
  const want = unqual(name);
  return Object.values(model.functions).filter((f) => f.name === want || f.name.endsWith(`.${want}`)).map((f) => ({ ...f, touched_by_migrations: f.touched_in.length, last_defined_in: f.touched_in.at(-1) ?? f.created_in }));
}

/** Who writes to / reads from a table inside the database (functions, triggers, views), and which policies gate it. */
export function tableUsers(model, name) {
  const t = unqual(name);
  return {
    functions: Object.values(model.functions).filter((f) => !f.dropped_in && f.reads_tables?.includes(t)).map((f) => ({ signature: f.signature, security: f.security, last_defined_in: f.touched_in.at(-1) ?? f.created_in })),
    triggers: Object.values(model.triggers).filter((x) => !x.dropped_in && x.table === t).map((x) => ({ name: x.name, function: x.function })),
    views: Object.values(model.views).filter((v) => !v.dropped_in && v.reads?.includes(t)).map((v) => v.name),
    crons: Object.values(model.crons).filter((c) => c.calls_sql_function && Object.values(model.functions).some((f) => f.name === c.calls_sql_function && f.reads_tables?.includes(t))).map((c) => c.jobname),
  };
}

/** Free-text search across database objects. Returns candidates to read, ranked, never a conclusion. */
export function searchDb(model, query, limit = 20) {
  const ts = [...new Set(String(query).toLowerCase().split(/[^a-z0-9_]+/).filter((x) => x.length > 2))];
  const hit = (name, extra = "") => ts.reduce((n, t) => n + (name.includes(t) ? 3 : 0) + (extra.includes(t) ? 1 : 0), 0);
  const rank = (arr) => arr.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit).map(({ score, ...r }) => r);
  return {
    tables: rank(Object.values(model.tables).filter((t) => !t.dropped_in).map((t) => ({ name: t.name, columns: Object.keys(t.columns).length, score: hit(t.name, Object.keys(t.columns).join(" ")) }))),
    functions: rank(Object.values(model.functions).filter((f) => !f.dropped_in).map((f) => ({ name: f.signature, security: f.security, score: hit(f.name) }))),
    triggers: rank(Object.values(model.triggers).filter((x) => !x.dropped_in).map((x) => ({ name: `${x.table}.${x.name}`, score: hit(`${x.table}.${x.name}`, x.function ?? "") }))),
    crons: rank(Object.values(model.crons).map((c) => ({ name: c.jobname, schedule: c.schedule, score: hit(c.jobname, `${c.calls_edge_function ?? ""} ${c.calls_sql_function ?? ""}`) }))),
  };
}

/**
 * The repo-derived model against the live-read baseline. Reports what the repository cannot see (objects that exist live with no
 * committed file) and what the repository claims that live does not have (a migration that never reached production, or a
 * baseline that is older than the migration). Never guesses: an empty baseline returns "unknown".
 */
export function compareWithBaseline(model, baseline) {
  if (!baseline || !Array.isArray(baseline.tables)) return { known: false, reason: "no live baseline is committed" };
  const live = new Map(baseline.tables.map((t) => [t.name, t]));
  const repo = new Map(Object.entries(model.tables).filter(([, t]) => !t.dropped_in));
  const liveOnly = [...live.keys()].filter((n) => !repo.has(n)).sort();
  const repoOnly = [...repo.keys()].filter((n) => !live.has(n)).sort();
  const noCreateFile = [...live.keys()].filter((n) => repo.get(n) && !repo.get(n).created_in).sort();
  const columnGaps = [];
  for (const [name, t] of live) {
    const r = repo.get(name);
    if (!r || typeof t.column_count !== "number") continue;
    const repoCols = Object.values(r.columns).filter((c) => !c.dropped_in).length;
    if (repoCols !== t.column_count) columnGaps.push({ table: name, live: t.column_count, from_migrations: repoCols });
  }
  return {
    known: true,
    baseline_read_at: baseline.read_at ?? null,
    baseline_last_migration: baseline.last_migration_in_ledger ?? baseline.last_migration ?? null,
    model_last_migration: model.last_migration,
    behind_baseline: !!(baseline.last_migration_in_ledger && model.last_migration && model.last_migration < baseline.last_migration_in_ledger),
    live_only_tables: liveOnly,
    repo_only_tables: repoOnly,
    tables_without_a_create_file: noCreateFile,
    column_count_gaps: columnGaps.sort((a, b) => Math.abs(b.live - b.from_migrations) - Math.abs(a.live - a.from_migrations)).slice(0, 40),
  };
}

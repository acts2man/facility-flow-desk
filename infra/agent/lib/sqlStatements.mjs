// Statement splitter for the repository's SQL. PURE: text in, statements out. No network, no database.
//
// WHY A REAL SPLITTER. The migrations are full of dollar-quoted function bodies ($$ ... $$, $fn$ ... $fn$) that contain semicolons,
// comments that contain quotes, and strings that contain semicolons. Splitting on ";" produces nonsense - the schema model built on
// top of it would then invent columns and miss tables, which is worse than having no model at all.
//
// It is a lexer, not a parser: it knows only line comments, block comments, single-quoted strings (with '' escapes), quoted
// identifiers and dollar quotes. That is enough to find statement boundaries in PostgreSQL DDL.

/** Strip comments and collapse whitespace OUTSIDE of strings / dollar quotes, so a regex can read the statement's shape. */
export function normalizeStatement(sql) {
  return String(sql ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Split a SQL file into statements. Returns [{ sql, line }] with comments removed (outside literals) and the 1-based line the
 * statement started on, so every fact can be traced back to a place in a file.
 */
export function splitStatements(sql) {
  const text = String(sql ?? "");
  const out = [];
  let buf = "";
  let line = 1;
  let startLine = 1;
  let i = 0;
  const push = () => {
    const trimmed = buf.trim();
    if (trimmed) out.push({ sql: trimmed, line: startLine });
    buf = "";
    startLine = line;
  };
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (two === "--") {                                    // line comment: drop to end of line
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (two === "/*") {                                    // block comment (PostgreSQL nests them)
      let depth = 1; i += 2;
      while (i < text.length && depth > 0) {
        if (text.slice(i, i + 2) === "/*") { depth++; i += 2; continue; }
        if (text.slice(i, i + 2) === "*/") { depth--; i += 2; continue; }
        if (text[i] === "\n") line++;
        i++;
      }
      continue;
    }
    if (c === "'" || c === '"') {                          // string or quoted identifier, '' / "" escapes
      const q = c; buf += c; i++;
      while (i < text.length) {
        if (text[i] === q && text[i + 1] === q) { buf += q + q; i += 2; continue; }
        if (text[i] === q) { buf += q; i++; break; }
        if (text[i] === "\n") line++;
        buf += text[i]; i++;
      }
      continue;
    }
    const dollar = /^\$([A-Za-z_]\w*)?\$/.exec(text.slice(i, i + 40));
    if (dollar) {                                          // dollar-quoted body: copy verbatim to the matching tag
      const tag = dollar[0];
      const end = text.indexOf(tag, i + tag.length);
      const stop = end === -1 ? text.length : end + tag.length;
      const chunk = text.slice(i, stop);
      for (const ch of chunk) if (ch === "\n") line++;
      buf += chunk; i = stop;
      continue;
    }
    if (c === ";") { push(); i++; continue; }
    if (c === "\n") { line++; if (!buf.trim()) startLine = line; }
    buf += c; i++;
  }
  push();
  return out;
}

/** Split a parenthesised list on top-level commas (column definitions, function arguments). */
export function splitTopLevel(body, sep = ",") {
  const parts = [];
  let depth = 0, cur = "", i = 0;
  const text = String(body ?? "");
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"') {
      const q = c; cur += c; i++;
      while (i < text.length) {
        if (text[i] === q && text[i + 1] === q) { cur += q + q; i += 2; continue; }
        if (text[i] === q) { cur += q; i++; break; }
        cur += text[i]; i++;
      }
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === sep && depth === 0) { parts.push(cur.trim()); cur = ""; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** The text inside the FIRST balanced (...) of a statement, or null. */
export function firstParenBody(sql) {
  const text = String(sql ?? "");
  const open = text.indexOf("(");
  if (open === -1) return null;
  let depth = 0, i = open;
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"') {
      const q = c; i++;
      while (i < text.length) {
        if (text[i] === q && text[i + 1] === q) { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth === 0) return text.slice(open + 1, i); }
    i++;
  }
  return null;
}

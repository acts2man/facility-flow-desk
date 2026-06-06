import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function normalizeStaffName(first: string, last: string): string {
  const norm = (s: string) => (s || '').trim().toLowerCase()
    .replace(/[.,']/g, ' ')
    .replace(/\s+(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `${norm(first)} ${norm(last)}`.trim();
}

const ROLE_MAPPING: Record<string, string> = {
  'caregiver':               'caregiver',
  'primary caregiver':       'primary_caregiver',
  'licensee':                'licensee',
  'roaming administrator':   'roaming_administrator',
  'stationed administrator': 'stationed_administrator',
  'reliever volunteer':      'reliever_volunteer',
  'reliever volunteers':     'reliever_volunteer',
  'care home director':      'care_home_director',
  'care_home_director':      'care_home_director',
};

function mapRole(csvValue: string): string {
  const key = (csvValue || '').trim().toLowerCase();
  return ROLE_MAPPING[key] || 'caregiver';
}

async function fetchAll(entity: any, pageSize = 100) {
  const results: any[] = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
    await new Promise(r => setTimeout(r, 100));
  }
  return results;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { rows, column_mapping, headers } = await req.json();
    if (!rows || !column_mapping) {
      return Response.json({ error: 'Missing rows or column_mapping' }, { status: 400 });
    }

    // Fetch facilities and existing contractors in parallel
    const [facilities, existingContractors] = await Promise.all([
      fetchAll(base44.entities.Facility),
      fetchAll(base44.entities.Staff),
    ]);

    // Facility lookup: lowercase name → facility
    const facilityByName: Record<string, any> = {};
    for (const f of facilities) {
      facilityByName[f.name.trim().toLowerCase()] = f;
    }

    // Staff dedup lookup: normalized full name → {key, first, last, id, record}
    const contractorKeys: Array<{ key: string; first: string; last: string; id: string; record: any }> =
      existingContractors.map((c: any) => ({
        key: normalizeStaffName(c.first_name || '', c.last_name || ''),
        first: c.first_name || '',
        last: c.last_name || '',
        id: c.id,
        record: c,
      }));

    const results: any[] = [];

    for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
      const row: string[] = rows[rowIdx];
      const issues: Array<{ severity: 'error' | 'warning'; message: string; field?: string }> = [];

      // Map columns to field keys
      const mapped: Record<string, string> = {};
      (column_mapping as string[]).forEach((key: string, ci: number) => {
        if (key !== '_skip') mapped[key] = (row[ci] ?? '').trim();
      });

      // ── Required fields ─────────────────────────────────────────
      if (!mapped.first_name) {
        issues.push({ severity: 'error', message: 'First name is required', field: 'first_name' });
      }
      if (!mapped.last_name) {
        issues.push({ severity: 'error', message: 'Last name is required', field: 'last_name' });
      }

      // ── Primary facility ─────────────────────────────────────────
      const primaryName = mapped.primary_facility || '';
      let resolvedPrimaryId: string | null = null;

      if (!primaryName) {
        const notes = (mapped.import_notes || '').toLowerCase();
        if (notes.includes('no facility assignment')) {
          issues.push({
            severity: 'warning',
            message: "No facility assigned — will import as unassigned.",
            field: 'primary_facility',
          });
        }
      } else {
        const fac = facilityByName[primaryName.toLowerCase()];
        if (fac) {
          resolvedPrimaryId = fac.id;
        } else {
          issues.push({
            severity: 'warning',
            message: `Facility '${primaryName}' not found in CRM. Click to map manually.`,
            field: 'primary_facility',
          });
        }
      }

      // ── Additional facilities ────────────────────────────────────
      const addlRaw = mapped.additional_facilities || '';
      const resolvedAddlIds: string[] = [];
      const addlNames: string[] = [];
      if (addlRaw) {
        for (const name of addlRaw.split(';').map((n: string) => n.trim()).filter(Boolean)) {
          addlNames.push(name);
          const fac = facilityByName[name.toLowerCase()];
          if (fac) {
            resolvedAddlIds.push(fac.id);
          } else {
            issues.push({
              severity: 'warning',
              message: `Additional facility '${name}' not found.`,
              field: 'additional_facilities',
            });
          }
        }
      }

      // ── Phone (10 digits after stripping non-numeric) ────────────
      const phone = mapped.phone || '';
      if (phone) {
        const phoneDigits = phone.replace(/\D/g, '');
        if (phoneDigits.length !== 10) {
          issues.push({ severity: 'warning', message: 'Phone format unrecognized — will import as-is.', field: 'phone' });
        }
      }

      // ── Email ────────────────────────────────────────────────────
      const email = mapped.email || '';
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        issues.push({ severity: 'warning', message: 'Email format invalid.', field: 'email' });
      }

      // ── TIN ─────────────────────────────────────────────────────
      const tinType = (mapped.tin_type || '').toLowerCase();
      const tinRaw = (mapped.tin_encrypted || '').replace(/\D/g, '');
      if ((tinType === 'ssn' || tinType === 'itin') && mapped.tin_encrypted && tinRaw.length !== 9) {
        issues.push({ severity: 'warning', message: 'ID Number not 9 digits — will import without TIN.', field: 'tin_encrypted' });
      }

      // ── Pay rate ─────────────────────────────────────────────────
      const payRateRaw = mapped.pay_rate || '';
      if (payRateRaw && isNaN(parseFloat(payRateRaw))) {
        issues.push({ severity: 'warning', message: 'Pay rate not a number — will import as 0.', field: 'pay_rate' });
      }

      // ── Deduplication ────────────────────────────────────────────
      let dupStatus: 'none' | 'duplicate' | 'possible_match' = 'none';
      let dupMatchName = '';
      let matchRecord: any = null;

      if (mapped.first_name && mapped.last_name) {
        const normKey = normalizeStaffName(mapped.first_name, mapped.last_name);

        const exact = contractorKeys.find(c => c.key === normKey);
        if (exact) {
          dupStatus = 'duplicate';
          dupMatchName = `${exact.first} ${exact.last}`;
          matchRecord = {
            id: exact.record.id,
            first_name: exact.first,
            last_name: exact.last,
            role: exact.record.role || '',
            phone: exact.record.phone || '',
            email: exact.record.email || '',
            assigned_facility_ids: exact.record.assigned_facility_ids || [],
            status: exact.record.status || 'active',
          };
          issues.push({
            severity: 'error',
            message: `Exact duplicate of ${dupMatchName}`,
            field: 'name',
          });
        } else {
          const fuzzy = contractorKeys.find(c => levenshtein(normKey, c.key) <= 2);
          if (fuzzy) {
            dupStatus = 'possible_match';
            dupMatchName = `${fuzzy.first} ${fuzzy.last}`;
            matchRecord = {
              id: fuzzy.record.id,
              first_name: fuzzy.first,
              last_name: fuzzy.last,
              role: fuzzy.record.role || '',
              phone: fuzzy.record.phone || '',
              email: fuzzy.record.email || '',
              assigned_facility_ids: fuzzy.record.assigned_facility_ids || [],
              status: fuzzy.record.status || 'active',
            };
            issues.push({
              severity: 'warning',
              message: `Possible match: ${dupMatchName}`,
              field: 'name',
            });
          }
        }
      }

      // ── Row status ────────────────────────────────────────────────
      // duplicate → 'duplicate'  (will skip; does NOT block Continue)
      // missing required field   → 'error'     (must fix; blocks Continue)
      // warnings only            → 'warning'
      // clean                    → 'new'
      let status: 'new' | 'warning' | 'error' | 'duplicate';
      if (dupStatus === 'duplicate') {
        status = 'duplicate';
      } else if (issues.some(i => i.severity === 'error')) {
        status = 'error';
      } else if (issues.length > 0) {
        status = 'warning';
      } else {
        status = 'new';
      }

      results.push({
        rowIndex: rowIdx,
        first_name: mapped.first_name || '',
        last_name: mapped.last_name || '',
        normalized_role: mapRole(mapped.role || ''),
        primary_facility_name: primaryName,
        resolved_primary_facility_id: resolvedPrimaryId,
        additional_facility_count: addlNames.length,
        resolved_additional_facility_ids: resolvedAddlIds,
        status,
        dup_status: dupStatus,
        dup_match_name: dupMatchName,
        match_record: matchRecord,
        issues,
        mapped,
      });
    }

    const summary = {
      total: results.length,
      new: results.filter(r => r.status === 'new').length,
      duplicates: results.filter(r => r.status === 'duplicate').length,
      possible_matches: results.filter(r => r.dup_status === 'possible_match').length,
      warnings_total: results.filter(r => r.status === 'warning').length,
      errors: results.filter(r => r.status === 'error').length,
      unassigned_facility: results.filter(r => !r.primary_facility_name).length,
    };

    // Abandon any stale validated batches from this user before creating a new one (prevents 500 on re-validation)
    try {
      const stale = await (base44.entities as any).ImportBatch.filter({
        started_by: user.id,
        entity_type: 'staff',
        status: 'validated',
      });
      for (const b of (stale || [])) {
        await (base44.entities as any).ImportBatch.update(b.id, {
          status: 'abandoned',
          abandoned_at: new Date().toISOString(),
          abandoned_reason: 'superseded_by_re_validation',
        });
      }
    } catch { /* non-fatal */ }

    // ImportBatch — non-fatal if entity not yet registered
    let batchId: string | null = null;
    try {
      const batch = await (base44.entities as any).ImportBatch.create({
        entity_type: 'staff',
        total_rows: results.length,
        validation_results: JSON.stringify({
          summary,
          rows: results.map(r => ({ ...r, mapped: undefined, match_record: undefined })),
        }),
        field_mappings: JSON.stringify(column_mapping),
        started_by: user.id,
        started_at: new Date().toISOString(),
        status: 'validated',
      });
      batchId = batch?.id ?? null;
    } catch {
      // ImportBatch entity not yet registered — non-fatal
    }

    return Response.json({ success: true, results, summary, batch_id: batchId });
  } catch (err: any) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});

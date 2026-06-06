import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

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
  return ROLE_MAPPING[(csvValue || '').trim().toLowerCase()] || 'caregiver';
}

function mapRateType(csv: string): string {
  const v = (csv || '').trim().toLowerCase();
  if (v === 'per day' || v === 'daily') return 'daily';
  if (v === 'hourly') return 'hourly';
  if (v === 'per visit') return 'per_visit';
  return 'daily';
}

function mapPayFrequency(csv: string): string {
  const v = (csv || '').trim().toLowerCase();
  if (v === 'bi-weekly' || v === 'biweekly') return 'biweekly';
  if (v === 'weekly') return 'weekly';
  if (v === 'monthly') return 'monthly';
  if (v.includes('semi')) return 'semimonthly';
  return '';
}

async function getEncKey() {
  const raw = Deno.env.get('SSN_ENCRYPTION_KEY') || '';
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(raw.padEnd(32, '0').slice(0, 32)),
    { name: 'AES-GCM' }, false, ['encrypt']
  );
}

async function encryptTin(digits: string): Promise<string> {
  const key = await getEncKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(digits)
  );
  const ivHex = Array.from(iv).map(b => b.toString(16).padStart(2, '0')).join('');
  const encHex = Array.from(new Uint8Array(enc)).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${ivHex}:${encHex}`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { validated_rows, facility_overrides = {}, batch_id } = await req.json();
    if (!validated_rows?.length) {
      return Response.json({ error: 'Missing validated_rows' }, { status: 400 });
    }

    let created = 0, skipped_duplicate = 0, skipped_error = 0, unassigned = 0;
    const errors: Array<{ rowIndex: number; name: string; error: string }> = [];

    for (const row of validated_rows) {
      if (row.status === 'error') { skipped_error++; continue; }

      if (row.dup_status === 'duplicate') {
        skipped_duplicate++;
        try {
          await (base44.entities as any).AuditLog.create({
            action: 'skipped_during_import',
            entity_type: 'staff',
            entity_id: row.match_record?.id || '',
            performed_by: user.id,
            details: JSON.stringify({
              reason: 'exact_duplicate',
              name: `${row.first_name} ${row.last_name}`,
              rowIndex: row.rowIndex,
            }),
          });
        } catch { /* non-fatal */ }
        continue;
      }

      try {
        const m = row.mapped || {};
        const role = mapRole(m.role || '');

        // Resolve facility IDs
        const overrideVal = facility_overrides[String(row.rowIndex)];
        let facilityIds: string[] = [];
        if (overrideVal && overrideVal !== 'skip') {
          facilityIds = [overrideVal];
        } else if (row.resolved_primary_facility_id) {
          facilityIds = [row.resolved_primary_facility_id];
        }
        for (const id of (row.resolved_additional_facility_ids || [])) {
          if (!facilityIds.includes(id)) facilityIds.push(id);
        }

        const needsFacility = facilityIds.length === 0;
        if (needsFacility) unassigned++;

        const payload: Record<string, any> = {
          first_name: row.first_name,
          last_name: row.last_name,
          role,
          status: (m.active || '').toLowerCase() === 'inactive' ? 'inactive' : 'active',
          assigned_facility_ids: facilityIds,
          needs_facility_assignment: needsFacility,
          import_source: 'csv_import',
          phone: m.phone || '',
          email: m.email || '',
          address_street: m.street || '',
          address_city: m.city || '',
          address_state: m.state || '',
          address_zip: m.zip || '',
        };

        // Set primary facility when available
        if (facilityIds[0]) payload.assigned_facility_id = facilityIds[0];

        // Pay fields
        const payRate = parseFloat(m.pay_rate || '');
        if (!isNaN(payRate)) payload.pay_rate = payRate;
        if (m.rate_type) payload.pay_rate_type = mapRateType(m.rate_type);
        const freq = mapPayFrequency(m.pay_frequency || '');
        if (freq) payload.pay_frequency = freq;

        // TIN encryption
        const tinType = (m.tin_type || '').toLowerCase();
        const tinRaw = (m.tin_encrypted || '').replace(/\D/g, '');
        if ((tinType === 'ssn' || tinType === 'itin' || tinType === 'ein') && tinRaw.length === 9) {
          payload.tax_id_type = tinType;
          payload.tax_id_encrypted = await encryptTin(tinRaw);
          payload.tax_id_last4 = tinRaw.slice(-4);
        }

        if (batch_id) payload.import_batch_id = batch_id;
        if (m.import_notes) payload.import_notes = m.import_notes;

        const staff = await base44.entities.Staff.create(payload);
        created++;

        try {
          await (base44.entities as any).AuditLog.create({
            action: 'created_via_import',
            entity_type: 'staff',
            entity_id: staff.id,
            performed_by: user.id,
            details: JSON.stringify({
              name: `${row.first_name} ${row.last_name}`,
              role,
              rowIndex: row.rowIndex,
              batch_id: batch_id || null,
            }),
          });
        } catch { /* non-fatal */ }

      } catch (err: any) {
        errors.push({ rowIndex: row.rowIndex, name: `${row.first_name} ${row.last_name}`, error: err.message });
      }
    }

    if (batch_id) {
      try {
        await (base44.entities as any).ImportBatch.update(batch_id, {
          status: 'completed',
          completed_at: new Date().toISOString(),
          records_created: created,
          records_skipped: skipped_duplicate + skipped_error,
          records_errored: errors.length,
        });
      } catch { /* non-fatal */ }
    }

    return Response.json({
      success: true,
      created,
      skipped_duplicate,
      skipped_error,
      unassigned,
      errors,
      batch_id: batch_id || null,
    });
  } catch (err: any) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});

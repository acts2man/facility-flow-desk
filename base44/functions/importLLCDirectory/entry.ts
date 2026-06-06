import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

// Parse CSV text into rows
function parseCSV(csvText) {
  const lines = csvText.trim().split('\n');
  if (lines.length < 2) return [];
  
  const headers = lines[0].split(',').map(h => h.trim());
  const rows = [];
  
  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(',').map(v => v.trim());
    const row = {};
    headers.forEach((header, idx) => {
      row[header] = values[idx] || '';
    });
    rows.push(row);
  }
  
  return rows;
}

// Generate next LLC_ID
async function generateLLCId(base44) {
  const allLLCs = await base44.asServiceRole.entities.LLC.list('', 10000);
  const existingIds = allLLCs
    .map(llc => llc.llc_id)
    .filter(id => id && id.match(/^LLC-(\d+)$/))
    .map(id => parseInt(id.split('-')[1], 10))
    .sort((a, b) => b - a);
  
  const nextNum = (existingIds[0] || 0) + 1;
  return `LLC-${String(nextNum).padStart(4, '0')}`;
}

// Find or create LLC
async function findOrCreateLLC(base44, llcData) {
  const existing = await base44.asServiceRole.entities.LLC.filter({
    name: llcData.name
  });
  
  if (existing.length > 0) {
    // Update existing LLC with new data
    const updated = await base44.asServiceRole.entities.LLC.update(existing[0].id, llcData);
    return updated;
  }
  
  // Create new LLC
  const llcId = await generateLLCId(base44);
  const created = await base44.asServiceRole.entities.LLC.create({
    ...llcData,
    llc_id: llcId,
    status: 'active'
  });
  
  return created;
}

// Find or update facility in the Facility entity (single source of truth)
async function findOrCreateFacility(base44, facilityData, parentLLC) {
  // Match by address — the canonical dedup key for Facility records
  const address = facilityData.full_site_address;
  
  const existing = address
    ? await base44.asServiceRole.entities.Facility.filter({ address })
    : [];
  
  if (existing.length > 0) {
    // Update existing Facility record (preserve name/prefix, only update operational fields)
    await base44.asServiceRole.entities.Facility.update(existing[0].id, {
      capacity: facilityData.capacity || existing[0].capacity,
      care_home_license_number: facilityData.care_home_license_number || existing[0].care_home_license_number,
      llc_id: parentLLC.llc_id,
      status: 'active',
    });
    return { id: existing[0].id, created: false };
  }
  
  // Create new Facility record
  const created = await base44.asServiceRole.entities.Facility.create({
    name: facilityData.facility_name,
    address: facilityData.full_site_address,
    capacity: facilityData.capacity || null,
    care_home_license_number: facilityData.care_home_license_number || null,
    llc_id: parentLLC.llc_id,
    status: 'active',
  });
  
  return { id: created.id, created: true };
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }
    
    const { csvText } = await req.json();
    
    if (!csvText || typeof csvText !== 'string') {
      return Response.json({ error: 'CSV text required in payload' }, { status: 400 });
    }
    
    const rows = parseCSV(csvText);
    
    if (rows.length === 0) {
      return Response.json({
        success: true,
        llcsCreated: 0,
        llcsUpdated: 0,
        facilitiesCreated: 0,
        facilitiesUpdated: 0,
        skipped: 0,
        errors: [],
      });
    }
    
    let llcsCreated = 0;
    let llcsUpdated = 0;
    let facilitiesCreated = 0;
    let facilitiesUpdated = 0;
    let skipped = 0;
    const errors = [];
    const processedLLCs = new Map(); // Cache for LLC lookups
    
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      
      // Validate required fields
      const llcName = row['LLC']?.trim();
      const facilityName = row['DBA/Facility']?.trim();
      
      // Skip blank rows
      if (!llcName || !facilityName) {
        skipped++;
        continue;
      }
      
      try {
        // Find or create LLC
        let llcRecord;
        if (processedLLCs.has(llcName)) {
          llcRecord = processedLLCs.get(llcName);
        } else {
          const llcData = {
            name: llcName,
            ein: row['FEIN']?.trim() || null,
            principal_address: row['Principal Address']?.trim() || null,
            licensee: row['Licensee']?.trim() || null,
            ccld: row['CCLD']?.trim() || null,
          };
          
          const existing = await base44.asServiceRole.entities.LLC.filter({
            name: llcName
          });
          
          if (existing.length > 0) {
            // Update existing LLC
            await base44.asServiceRole.entities.LLC.update(existing[0].id, llcData);
            llcRecord = { ...existing[0], ...llcData };
            llcsUpdated++;
          } else {
            // Create new LLC
            llcRecord = await findOrCreateLLC(base44, llcData);
            llcsCreated++;
          }
          
          processedLLCs.set(llcName, llcRecord);
        }
        
        // Find or create facility
        const facilityData = {
          facility_name: facilityName,
          capacity: parseInt(row['CAPACITY'], 10) || null,
          home_number: row['Home #']?.trim() || null,
          full_site_address: row['FULL SITE ADDRESS']?.trim() || null,
          care_home_license_number: row['CARE HOME LICENSE #']?.trim() || null,
        };
        
        const result = await findOrCreateFacility(base44, facilityData, llcRecord);
        if (result.created) {
          facilitiesCreated++;
        } else {
          facilitiesUpdated++;
        }
      } catch (err) {
        errors.push({
          row: i + 2,
          llc: llcName,
          facility: facilityName,
          error: err.message,
        });
      }
    }
    
    return Response.json({
      success: true,
      llcsCreated,
      llcsUpdated,
      facilitiesCreated,
      facilitiesUpdated,
      skipped,
      errors,
      rowsProcessed: rows.length,
    });
  } catch (error) {
    return Response.json({
      error: error.message,
      stack: error.stack,
    }, { status: 500 });
  }
});
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Fetch all residents
    let residents = [];
    let skip = 0;
    const pageSize = 100;
    while (true) {
      const page = await base44.asServiceRole.entities.Resident.list('', pageSize, skip);
      residents.push(...page);
      if (page.length < pageSize) break;
      skip += pageSize;
      await new Promise(r => setTimeout(r, 100));
    }

    function generateMatchKey(firstName, lastName, dob) {
      return `${firstName.trim().toLowerCase()}|${lastName.trim().toLowerCase()}|${dob}`;
    }

    let updated = 0;
    let skipped = 0;

    for (const resident of residents) {
      if (!resident.first_name || !resident.last_name || !resident.date_of_birth) {
        skipped++;
        continue;
      }

      const matchKey = generateMatchKey(resident.first_name, resident.last_name, resident.date_of_birth);
      
      if (!resident.resident_match_key || resident.resident_match_key !== matchKey) {
        await base44.asServiceRole.entities.Resident.update(resident.id, {
          resident_match_key: matchKey,
        });
        updated++;
      }

      await new Promise(r => setTimeout(r, 50));
    }

    return Response.json({
      success: true,
      totalResidents: residents.length,
      updated,
      skipped,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
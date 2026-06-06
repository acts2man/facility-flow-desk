import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Fetch all categories
    const allCategories = await base44.asServiceRole.entities.ExpenseCategory.list('', 1000);
    
    // Group by code to find duplicates
    const byCode = {};
    const byName = {};
    const duplicateInfo = [];

    allCategories.forEach(cat => {
      const code = cat.code?.toString() || '';
      const name = (cat.name || '').toLowerCase().trim();

      if (code) {
        if (!byCode[code]) byCode[code] = [];
        byCode[code].push(cat);
      }
      
      if (name) {
        if (!byName[name]) byName[name] = [];
        byName[name].push(cat);
      }
    });

    // Identify duplicates
    const duplicateByCode = Object.entries(byCode).filter(([_, cats]) => cats.length > 1);
    const duplicateByName = Object.entries(byName).filter(([_, cats]) => cats.length > 1);

    // Merge strategy: keep the first (oldest), delete others
    const toDelete = new Set();
    const mergeMap = {}; // old_id -> keep_id

    // Handle code duplicates
    for (const [code, cats] of duplicateByCode) {
      cats.sort((a, b) => new Date(a.created_date || 0) - new Date(b.created_date || 0));
      const keep = cats[0];
      
      for (let i = 1; i < cats.length; i++) {
        const dup = cats[i];
        mergeMap[dup.id] = keep.id;
        toDelete.add(dup.id);
        duplicateInfo.push({
          action: 'merge',
          keeping: `${keep.code} - ${keep.name} (${keep.id})`,
          deleting: `${dup.code} - ${dup.name} (${dup.id})`,
          reason: 'duplicate_code'
        });
      }
    }

    // Handle name duplicates (only if not already handled by code)
    for (const [name, cats] of duplicateByName) {
      if (cats.length > 1 && !cats.some(c => toDelete.has(c.id))) {
        cats.sort((a, b) => new Date(a.created_date || 0) - new Date(b.created_date || 0));
        const keep = cats[0];
        
        for (let i = 1; i < cats.length; i++) {
          const dup = cats[i];
          mergeMap[dup.id] = keep.id;
          toDelete.add(dup.id);
          duplicateInfo.push({
            action: 'merge',
            keeping: `${keep.code} - ${keep.name} (${keep.id})`,
            deleting: `${dup.code} - ${dup.name} (${dup.id})`,
            reason: 'duplicate_name'
          });
        }
      }
    }

    // Remap TransactionAllocations before deleting
    let remappedCount = 0;
    for (const [oldId, newId] of Object.entries(mergeMap)) {
      const allocations = await base44.asServiceRole.entities.TransactionAllocation.filter({
        expense_category_id: oldId
      });
      
      for (const alloc of allocations) {
        await base44.asServiceRole.entities.TransactionAllocation.update(alloc.id, {
          expense_category_id: newId
        });
        remappedCount++;
      }
    }

    // Delete duplicates
    let deletedCount = 0;
    for (const catId of toDelete) {
      await base44.asServiceRole.entities.ExpenseCategory.delete(catId);
      deletedCount++;
    }

    return Response.json({
      success: true,
      duplicatesFound: duplicateInfo.length,
      deletedCount,
      remappedAllocations: remappedCount,
      details: duplicateInfo
    });
  } catch (error) {
    console.error('Cleanup error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
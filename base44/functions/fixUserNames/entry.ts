import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// A "generated username" looks like: no space, all lowercase, no capital letters
// A real name has at least one space OR starts with a capital letter
function looksLikeGeneratedUsername(name) {
  if (!name) return true;
  const trimmed = name.trim();
  // If it has a space and at least one capital letter, it's likely a real name
  if (trimmed.includes(' ') && /[A-Z]/.test(trimmed)) return false;
  // If it's all lowercase with no spaces, it's almost certainly a generated username
  return trimmed === trimmed.toLowerCase();
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  try {
    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin only' }, { status: 403 });
    }

    const users = await base44.asServiceRole.entities.User.list();

    const toFix = users.filter(u => {
      const hasRealName = u.first_name && u.last_name;
      const displayNameNeedsFixing = looksLikeGeneratedUsername(u.full_name);
      return hasRealName && displayNameNeedsFixing;
    });

    const results = [];

    for (const u of toFix) {
      const newFullName = `${u.first_name.trim()} ${u.last_name.trim()}`;
      await base44.asServiceRole.entities.User.update(u.id, { full_name: newFullName });
      results.push({ id: u.id, email: u.email, old: u.full_name, new: newFullName });
    }

    return Response.json({
      success: true,
      fixed: results.length,
      details: results
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
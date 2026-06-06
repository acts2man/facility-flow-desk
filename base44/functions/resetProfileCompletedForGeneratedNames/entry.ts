import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Detects generated usernames: all lowercase, no spaces
function looksLikeGeneratedUsername(name) {
  if (!name) return true;
  const trimmed = name.trim();
  if (trimmed.includes(' ') && /[A-Z]/.test(trimmed)) return false;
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

    // Target users who have first+last name but still have a generated display name
    const toReset = users.filter(u =>
      u.first_name && u.last_name && looksLikeGeneratedUsername(u.full_name)
    );

    const results = [];
    for (const u of toReset) {
      await base44.asServiceRole.entities.User.update(u.id, {
        profile_completed: false
      });
      results.push({ id: u.id, email: u.email, full_name: u.full_name });
    }

    return Response.json({
      success: true,
      reset: results.length,
      details: results,
      message: 'These users will be prompted to enter their name on next login.'
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
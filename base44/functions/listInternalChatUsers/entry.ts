/**
 * listInternalChatUsers
 *
 * Returns the org's user roster for internal-chat pickers (New Direct
 * Message, Group Chat, etc). Internal chat is available to ALL authenticated
 * users — this function is the access-correct alternative to the
 * `listAllUsers` admin-only endpoint.
 *
 * Uses asServiceRole to bypass row-level security so a regular user
 * (placement agent, caregiver, etc.) can see who they can message.
 *
 * Authorization: any authenticated user. The response always excludes the
 * caller so they don't see themselves in their own picker.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const me = await base44.auth.me();
    if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const all = await base44.asServiceRole.entities.User.list('-created_date', 500);

    // Slim down to picker-safe fields and drop the caller from the list.
    const meEmail = (me.email || '').toLowerCase();
    const users = (all || [])
      .filter(u => u.id !== me.id && (u.email || '').toLowerCase() !== meEmail)
      .filter(u => u.is_active !== false)
      .map(u => ({
        id: u.id,
        first_name: u.first_name || '',
        last_name: u.last_name || '',
        email: u.email || '',
        inbox_email: u.inbox_email || '',
        department: u.department || '',
        departments: Array.isArray(u.departments) ? u.departments : (u.department ? [u.department] : []),
        profile_picture_url: u.profile_picture_url || null,
      }));

    return Response.json({ users });
  } catch (err) {
    console.error('[listInternalChatUsers] failed:', err);
    return Response.json({ error: err.message }, { status: 500 });
  }
});

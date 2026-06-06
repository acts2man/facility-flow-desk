import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const users = await base44.entities.User.list("-created_date", 10);
  return Response.json(users.map(u => ({
    id: u.id,
    email: u.email,
    first_name: u.first_name,
    last_name: u.last_name,
    full_name: u.full_name,
    role: u.role
  })));
});
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  
  const updates = [
    { id: "69c9ba2457b5cc5d38044be4", first_name: "Mike", last_name: "Her" },
    { id: "69c9aecebbfdc2ccc1b199f2", first_name: "Nina", last_name: "Johnson" }
  ];
  
  for (const user of updates) {
    const fullName = `${user.first_name} ${user.last_name}`;
    await base44.entities.User.update(user.id, { full_name: fullName });
  }
  
  return Response.json({ success: true, message: "Full names fixed" });
});
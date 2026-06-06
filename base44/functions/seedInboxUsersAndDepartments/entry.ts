import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[seedInboxUsersAndDepartments]';

// Users to create if missing. `functional_role` is the canonical
// snake_case identifier stored on FunctionalAssignment.assigned_role —
// the View As gate (canImpersonate) matches on "executive_director" /
// "app_manager" exactly, so seeded ED users MUST have that exact string.
const USERS_TO_CREATE = [
  { first_name: 'Mike', last_name: 'Her', role: 'user', department: 'placement', functional_role: 'placement_agent' },
  { first_name: 'Jose', last_name: 'Aranda', role: 'user', department: 'placement', functional_role: 'placement_agent' },
  { first_name: 'Alyssa', last_name: 'Kerswell', role: 'user', department: 'resident_services', functional_role: 'resident_services_coordinator' },
  { first_name: 'Mark', last_name: 'Labella', role: 'user', department: 'admin', functional_role: 'executive_director' },
  { first_name: 'Javier', last_name: 'Castro', role: 'user', department: 'admin', functional_role: 'executive_director' },
  { first_name: 'Una', last_name: 'Waqalala', role: 'user', department: 'resident_services', functional_role: 'resident_services_coordinator' },
  { first_name: 'Esther', last_name: 'Waqalala', role: 'user', department: 'resident_services', functional_role: 'resident_services_coordinator' },
  { first_name: 'Debra', last_name: 'Saunikalou', role: 'user', department: 'admin', functional_role: 'executive_director' },
  { first_name: 'Nina', last_name: 'Johnson', role: 'user', department: 'admin', functional_role: 'executive_director' },
];

// Departments to create if missing
const DEPARTMENTS_TO_CREATE = [
  { name: 'Placement', department_key: 'placement' },
  { name: 'Accounting', department_key: 'accounting' },
  { name: 'Resident Services', department_key: 'resident_services' },
  { name: 'Billing', department_key: 'billing' },
  { name: 'Admin', department_key: 'admin' },
];

async function seedUsers(base44) {
  console.log(`${LOG} Starting user seeding...`);
  let created = 0;

  try {
    const allUsers = await base44.asServiceRole.entities.User.list();

    for (const userSpec of USERS_TO_CREATE) {
      const exists = allUsers.some(
        u => u.first_name === userSpec.first_name && u.last_name === userSpec.last_name
      );

      if (!exists) {
        try {
          const email = `${userSpec.first_name.toLowerCase()}.${userSpec.last_name.toLowerCase()}@sacseniorcarecrm.com`;

          await base44.users.inviteUser(email, userSpec.role);
          console.log(`${LOG} Invited user: ${userSpec.first_name} ${userSpec.last_name} (${email}) with role ${userSpec.role}`);
          created++;
        } catch (err) {
          console.error(`${LOG} Failed to invite ${userSpec.first_name} ${userSpec.last_name}:`, err.message);
        }
      } else {
        console.log(`${LOG} User already exists: ${userSpec.first_name} ${userSpec.last_name}`);
      }
    }
  } catch (err) {
    console.error(`${LOG} Error during user seeding:`, err.message);
  }

  console.log(`${LOG} User seeding complete. Created: ${created}`);
}

// Without a FunctionalAssignment record, AuthContext resolves
// actualFunctionalRole to null and the View As gate denies the user
// even if they're meant to be an Executive Director. This seeder
// guarantees every seeded user has an assignment with the canonical
// snake_case role string.
async function seedFunctionalAssignments(base44) {
  console.log(`${LOG} Starting FunctionalAssignment seeding...`);
  let created = 0;
  let updated = 0;

  try {
    for (const userSpec of USERS_TO_CREATE) {
      if (!userSpec.functional_role) continue;
      const email = `${userSpec.first_name.toLowerCase()}.${userSpec.last_name.toLowerCase()}@sacseniorcarecrm.com`;
      try {
        const existing = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: email });
        const current = existing?.[0];
        if (!current) {
          await base44.asServiceRole.entities.FunctionalAssignment.create({
            user_email: email,
            assigned_role: userSpec.functional_role,
            care_home_id: 'system',
          });
          console.log(`${LOG} Created FunctionalAssignment: ${email} -> ${userSpec.functional_role}`);
          created++;
        } else if (current.assigned_role !== userSpec.functional_role) {
          // Heal stale role values like "executive" or "Executive Director".
          await base44.asServiceRole.entities.FunctionalAssignment.update(current.id, {
            assigned_role: userSpec.functional_role,
          });
          console.log(`${LOG} Updated FunctionalAssignment: ${email} ${current.assigned_role} -> ${userSpec.functional_role}`);
          updated++;
        }
      } catch (err) {
        console.error(`${LOG} Failed to seed FunctionalAssignment for ${email}:`, err.message);
      }
    }
  } catch (err) {
    console.error(`${LOG} Error during FunctionalAssignment seeding:`, err.message);
  }

  console.log(`${LOG} FunctionalAssignment seeding complete. Created: ${created}, Updated: ${updated}`);
}

async function seedDepartments(base44) {
  console.log(`${LOG} Starting department seeding...`);
  let created = 0;

  try {
    const allInboxes = await base44.asServiceRole.entities.DepartmentInbox.list();

    for (const deptSpec of DEPARTMENTS_TO_CREATE) {
      const exists = allInboxes.some(d => d.department_key === deptSpec.department_key);

      if (!exists) {
        try {
          await base44.asServiceRole.entities.DepartmentInbox.create({
            name: deptSpec.name,
            department_key: deptSpec.department_key,
            inbound_email: `${deptSpec.department_key}@inbox.sacseniorcarecrm.com`,
            status: 'active',
          });
          console.log(`${LOG} Created department: ${deptSpec.name}`);
          created++;
        } catch (err) {
          console.error(`${LOG} Failed to create ${deptSpec.name}:`, err.message);
        }
      } else {
        console.log(`${LOG} Department already exists: ${deptSpec.name}`);
      }
    }
  } catch (err) {
    console.error(`${LOG} Error during department seeding:`, err.message);
  }

  console.log(`${LOG} Department seeding complete. Created: ${created}`);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    console.log(`${LOG} Starting seed process...`);

    await seedUsers(base44);
    await seedFunctionalAssignments(base44);
    await seedDepartments(base44);

    return Response.json({
      success: true,
      message: 'Seed process completed',
    });
  } catch (error) {
    console.error(`${LOG} FATAL ERROR:`, error.message);
    return Response.json({ success: false, error: error.message }, { status: 500 });
  }
});
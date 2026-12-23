-- Team Hub: file the Level 10 Playbook under the "Administrative Overseer" role box (child of that category) and let
-- administrator overseers (home_overseer) open that box. Audience stays: overseers, Team Leads, Home Directors, executives.
-- A child category is visible only when its parent is too (kb_category_visible), so home_overseer is added to the parent's list.
-- The parent's existing article ("Overseer Assignments") keeps its own target_roles, which do not include home_overseer, so it is not
-- opened to overseers by this change. Content only (two kb_category rows); idempotent.

update public.kb_category c
set parent_id = p.id
from public.kb_category p
where c.slug = 'level-10-playbook' and p.slug = 'your-role-administrative-overseer'
  and c.parent_id is distinct from p.id;

update public.kb_category
set visible_roles = visible_roles || array['home_overseer']
where slug = 'your-role-administrative-overseer'
  and not ('home_overseer' = any(visible_roles));

-- Team Hub: move the SOP "From new lead to placement" to the General category so the Resident Services Coordinator
-- can read it as well as placement staff. Moves one row (category only); idempotent; no-op if the article is missing.
update public.kb_article a
   set category_id = c.id
  from public.kb_category c
 where c.slug = 'general'
   and a.slug = 'from-new-lead-to-placement'
   and a.category_id is distinct from c.id;

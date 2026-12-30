-- Hold the lead-to-placement SOP out of Team Hub until launch (hidden, not deleted).
update public.kb_article
   set status = 'draft'
 where slug = 'from-new-lead-to-placement'
   and status is distinct from 'draft';

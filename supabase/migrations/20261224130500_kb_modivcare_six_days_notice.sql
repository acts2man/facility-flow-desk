-- Team Hub: Modivcare ride SOP now says to book at least 6 days ahead (was 5 business days). Content only (kb_article rows).
-- Idempotent: the replace() calls match nothing once the text has changed.

update public.kb_article
set body_markdown = replace(body_markdown, '- **Book at least 5 business days before the ride.**', '- **Book at least 6 days before the ride.**'),
    updated_at = now()
where slug = 'modivcare-rides-start-here'
  and body_markdown like '%Book at least 5 business days before the ride.%';

update public.kb_article
set body_markdown = replace(replace(body_markdown,
      'Book **at least 5 business days ahead**.', 'Book **at least 6 days ahead**.'),
      'It must be 5 business days out.', 'It must be at least 6 days out.'),
    updated_at = now()
where slug = 'modivcare-book-a-ride'
  and body_markdown like '%5 business days%';

-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.kb_article ADD COLUMN IF NOT EXISTS also_in_category_ids uuid[] NOT NULL DEFAULT '{}';

DROP POLICY IF EXISTS kb_article_select ON public.kb_article;
CREATE POLICY kb_article_select ON public.kb_article FOR SELECT TO authenticated
  USING (
    public.is_exec_or_home_director()
    OR (status = 'published'
        AND (public.kb_category_visible(category_id)
             OR EXISTS (SELECT 1 FROM unnest(also_in_category_ids) AS loc(id) WHERE public.kb_category_visible(loc.id)))
        AND (coalesce(cardinality(target_roles),0) = 0 OR public._has_functional_role(target_roles)))
  );

NOTIFY pgrst, 'reload schema';
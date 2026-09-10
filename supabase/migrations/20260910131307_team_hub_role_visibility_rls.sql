-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.kb_category_visible(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
  SELECT public.is_exec_or_home_director() OR EXISTS (
    SELECT 1 FROM kb_category c
    LEFT JOIN kb_category p ON p.id = c.parent_id
    WHERE c.id = p_id
      AND (coalesce(cardinality(c.visible_roles),0) = 0 OR public._has_functional_role(c.visible_roles))
      AND (p.id IS NULL OR coalesce(cardinality(p.visible_roles),0) = 0 OR public._has_functional_role(p.visible_roles))
  );
$f$;

DROP POLICY IF EXISTS kb_category_select ON public.kb_category;
CREATE POLICY kb_category_select ON public.kb_category FOR SELECT TO authenticated
  USING (public.kb_category_visible(id));

DROP POLICY IF EXISTS kb_article_select ON public.kb_article;
CREATE POLICY kb_article_select ON public.kb_article FOR SELECT TO authenticated
  USING (
    public.is_exec_or_home_director()
    OR (status = 'published'
        AND public.kb_category_visible(category_id)
        AND (coalesce(cardinality(target_roles),0) = 0 OR public._has_functional_role(target_roles)))
  );

NOTIFY pgrst, 'reload schema';

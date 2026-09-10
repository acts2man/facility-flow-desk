-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
DROP POLICY IF EXISTS authenticated_all ON public.kb_article;
CREATE POLICY kb_article_select ON public.kb_article FOR SELECT TO authenticated USING (status = 'published' OR public.is_exec_or_home_director());
CREATE POLICY kb_article_insert ON public.kb_article FOR INSERT TO authenticated WITH CHECK (public.is_exec_or_home_director());
CREATE POLICY kb_article_update ON public.kb_article FOR UPDATE TO authenticated USING (public.is_exec_or_home_director()) WITH CHECK (public.is_exec_or_home_director());
CREATE POLICY kb_article_delete ON public.kb_article FOR DELETE TO authenticated USING (public.is_exec_or_home_director());

DROP POLICY IF EXISTS authenticated_all ON public.kb_category;
CREATE POLICY kb_category_select ON public.kb_category FOR SELECT TO authenticated USING (true);
CREATE POLICY kb_category_insert ON public.kb_category FOR INSERT TO authenticated WITH CHECK (public.is_exec_or_home_director());
CREATE POLICY kb_category_update ON public.kb_category FOR UPDATE TO authenticated USING (public.is_exec_or_home_director()) WITH CHECK (public.is_exec_or_home_director());
CREATE POLICY kb_category_delete ON public.kb_category FOR DELETE TO authenticated USING (public.is_exec_or_home_director());

ALTER TABLE public.kb_acknowledgment DROP CONSTRAINT kb_acknowledgment_article_id_fkey;
ALTER TABLE public.kb_acknowledgment ADD CONSTRAINT kb_acknowledgment_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.kb_article(id) ON DELETE CASCADE;

DROP POLICY IF EXISTS kb_images_authenticated_write ON storage.objects;
DROP POLICY IF EXISTS kb_images_authenticated_update ON storage.objects;
DROP POLICY IF EXISTS kb_images_authenticated_delete ON storage.objects;
CREATE POLICY kb_images_leadership_write ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'kb-images' AND public.is_exec_or_home_director());
CREATE POLICY kb_images_leadership_update ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'kb-images' AND public.is_exec_or_home_director()) WITH CHECK (bucket_id = 'kb-images' AND public.is_exec_or_home_director());
CREATE POLICY kb_images_leadership_delete ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'kb-images' AND public.is_exec_or_home_director());

NOTIFY pgrst, 'reload schema';

CREATE OR REPLACE FUNCTION public.derive_usage_based_segments(p_period_start date, p_period_end date, p_assignments jsonb, p_fallback_facility_id text DEFAULT NULL::text, p_fallback_facility_name text DEFAULT NULL::text, p_fallback_llc_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  v_cur date := p_period_start;
  a jsonb;
  v_aS date; v_aE date; v_gap_end date; v_seg_start date; v_seg_end date;
  v_fb_id text := coalesce(p_fallback_facility_id, 'unknown');
  v_fb_name text := coalesce(p_fallback_facility_name, 'Unknown Facility');
  v_segs jsonb := '[]'::jsonb;
begin
  for a in
    select value from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) as value
    order by (value->>'start_date')
  loop
    v_aS := (a->>'start_date')::date;
    v_aE := case when a->>'end_date' is not null then (a->>'end_date')::date else null end;

    -- Gap fill: uncovered days before this assignment starts.
    if v_cur < v_aS and v_cur <= p_period_end then
      v_gap_end := least(v_aS - 1, p_period_end);
      if v_cur <= v_gap_end then
        v_segs := v_segs || jsonb_build_object(
          'facility_id', v_fb_id, 'facility_name', v_fb_name, 'llc_id', p_fallback_llc_id,
          'period_start', to_char(v_cur,'YYYY-MM-DD'), 'period_end', to_char(v_gap_end,'YYYY-MM-DD'),
          'days', (v_gap_end - v_cur) + 1, 'is_gap_fill', true);
        v_cur := v_aS;
      end if;
    end if;

    -- The assignment's own segment, clipped to the window.
    v_seg_start := greatest(v_aS, v_cur);
    v_seg_end   := case when v_aE is not null then least(v_aE, p_period_end) else p_period_end end;
    if v_seg_start <= p_period_end and v_seg_start <= v_seg_end then
      v_segs := v_segs || jsonb_build_object(
        'facility_id', a->>'facility_id', 'facility_name', a->>'facility_name', 'llc_id', a->>'llc_id',
        'period_start', to_char(v_seg_start,'YYYY-MM-DD'), 'period_end', to_char(v_seg_end,'YYYY-MM-DD'),
        'days', (v_seg_end - v_seg_start) + 1, 'is_gap_fill', false);
      v_cur := v_seg_end + 1;
    end if;
  end loop;

  -- Trailing gap fill.
  if v_cur <= p_period_end then
    v_segs := v_segs || jsonb_build_object(
      'facility_id', v_fb_id, 'facility_name', v_fb_name, 'llc_id', p_fallback_llc_id,
      'period_start', to_char(v_cur,'YYYY-MM-DD'), 'period_end', to_char(p_period_end,'YYYY-MM-DD'),
      'days', (p_period_end - v_cur) + 1, 'is_gap_fill', true);
  end if;

  return v_segs;
end; $function$

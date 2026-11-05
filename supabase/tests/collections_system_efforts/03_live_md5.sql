-- The pre-change functions installed from the repo must be byte-identical to
-- live. md5(pg_get_functiondef) read from live on 2026-11-02 (read-only select).
with live(proname, md5) as (values
 ('apply_collection_effort_followup','149ff8baac4226dcb73c2ece4b599027'),
 ('block_collection_effort_mutation','baa80c06c1f85f428c16d7dd2a0e1945'),
 ('build_collections_worklist','4ba6b149bb30bc4c802876469384af5b'),
 ('carry_forward_collections_worklist','d47dd15fa86564ade2fb9dff5dce112c'),
 ('collections_case_stood_down','7ce11e0f74882dd2d66827c77312dd01'),
 ('collections_payer_kind','52e44b590192c9b8d4c28d20eb558bb2'),
 ('get_collections_performance','53fe8d7d8c926c87fca1f62139107879'),
 ('log_collection_effort','006e0f3a9cf029e54b75185a05929e20'),
 ('log_mastercare_report_as_efforts','7588cee45c9a03796433df776228f3d3'),
 ('normalize_collection_effort_values','1017466002ad719944f4b2162d1a6128'),
 ('payment_clears_collections_queue','2561f0150933124771308c63898f3106'),
 ('stamp_collection_effort_actor','1ab9219f2ab5716232e749eb597f3c1a'))
select l.proname, l.md5 as live_md5, md5(pg_get_functiondef(p.oid)) as local_md5,
       l.md5 = md5(pg_get_functiondef(p.oid)) as same
from live l left join pg_proc p on p.proname = l.proname and p.pronamespace = 'public'::regnamespace
order by 1;

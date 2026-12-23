-- Clear verifiably stale alerts found by the alerts review (2026-12-23).
-- Each group lists the exact alert ids read on live and re-checks its stale condition,
-- so an alert whose state changed since the review is left alone (no-op).
-- Resolve only: nothing is deleted. resolved_by = 'System'. Writes system_alert only.
-- Billing gap alerts are cleared by calling the resolver added in 20261224121700,
-- which re-tests each profile with billing_expected_periods() at apply time.

-- deleted: 66 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Task was deleted (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '010ec276-95e5-4e9c-abd3-18c037b9b567',
    '07d8944a-0558-47f8-96cf-93b2dce0418f',
    '0883f0b5-f5a9-4822-9ba4-3fe7d5f237d6',
    '0919ef85-201e-49a1-9058-c528b3f6bb55',
    '0978816a-827d-445c-8052-2263b9b237e0',
    '0f59722c-507c-4453-8c7f-b91948d11f12',
    '10dca14e-6e8b-487a-bfa7-420cdd62a965',
    '1b606d10-8c9f-4492-beba-877b52e99bc7',
    '1bd05155-39d1-4aa8-a99f-b96e3c5f75e3',
    '23a30149-79de-467a-adb4-50fe6ec62194',
    '2a6b33e2-8b2b-4945-a5ef-33b425bf094f',
    '2d36ebc1-f469-493a-96c2-4f57edbcbb4c',
    '2e320dab-fbd8-49cf-83d9-7caba22380a8',
    '2ebab983-6bfd-480b-b4ee-8718d1e493bc',
    '34f88383-b9cf-4e8e-8abf-1e14f092713d',
    '37148d19-023c-442f-bb6b-14ed3bcbbacf',
    '3dd9320a-cff9-4889-8411-c4d903e5417e',
    '42b9543c-dd2e-4f6f-94a4-82d8df07f2d6',
    '435ce5fc-dfae-4933-b07b-dd75a68c1d69',
    '4d1d4e88-24ff-4cda-b41d-8f1b84989284',
    '4f8655ed-0a02-406f-b25a-f7bcfc2f78d5',
    '4fff552b-122b-42c5-a6b6-4cffeffdb1d9',
    '507e1578-146c-46f5-bcd1-5f664db096b2',
    '56647449-1700-4526-8500-68f91cacd114',
    '56ce2504-f202-4cff-9934-de2778e81ba1',
    '5aede76e-fd7a-4980-ac36-388cd2fc9af3',
    '5b27e152-732e-497a-97fc-3280d94841d6',
    '60e16af8-ca75-46c0-ab33-d6afc6662c14',
    '63e4bc0b-eda2-48f0-8376-ea5af5b635c6',
    '66696dce-ca19-4b23-9fdd-465b01faa1e6',
    '693ceacb-f68f-4587-8467-08e3215fa314',
    '6c4c1423-3c2c-48bb-90bb-8e8e4d04a1fd',
    '6d00e78d-d921-46f4-8c7e-5e111479d825',
    '6dfa142d-af1a-4a0b-bd7f-f225832849b7',
    '722289b2-26fd-4c79-bbaa-f48619cc7af1',
    '73311264-6fd9-4bb0-aea2-321a6372ff7f',
    '7c1cd2fe-42f5-456a-9781-cc5cc56c2274',
    '83ab56b6-29ce-4664-a760-81a30a60a723',
    '83d81794-b4aa-49f1-906a-9c4b4ec1a860',
    '90c3bff7-ac0a-4977-9741-798926ca4924',
    '93148ef3-6df5-4b0b-8531-c72d96946d10',
    '94344331-a5f9-413d-874c-6c34e0bf2532',
    '9700c4c6-a0a6-4215-8dd0-d72b05f11bed',
    '9c0b2513-07ba-46cc-b2fa-e09892f7281f',
    'a463ac2a-e7b3-4611-9a52-c3995137cee8',
    'a7fce2f7-4ac0-4429-a5dc-94d443d53251',
    'a9458a84-8f18-461f-97fc-b0b355fdb87f',
    'afed0efe-b914-4f31-88fb-85b4ff1886b9',
    'b1e21f02-04d6-424f-838f-f6b5c995b6b8',
    'baa2e46d-0bea-4b75-9653-d7119a84a927',
    'bad07c07-cf55-431e-b4b6-e917c6bc9b7b',
    'bb38ab53-7b7d-45ec-b6d0-2222b9e33074',
    'bc5ccf79-de16-4dae-a5b5-3a03818f94d8',
    'c2a7a9fd-ef99-4fae-b637-ea41366ae43c',
    'c9f6fc46-8ae7-4877-82a7-64d66cbdcf2e',
    'ce758bf8-bb7a-4a09-b4c9-8473be793f7c',
    'd5a24383-85fc-4570-b6f6-4a0caa8ad737',
    'd6d4c683-9826-4a0d-bcf2-2096ecf491a8',
    'dc144320-2dcb-4e61-8124-084978df5dca',
    'e1615426-d12e-44ac-95b3-d3ce054f62eb',
    'ecfa359a-f3ba-4c40-af10-e4af046830d4',
    'f162c1f3-e4d9-4127-b6aa-cba92f68be90',
    'fbbdedf6-b2fe-467b-8915-8233bb390d88',
    'fc70cde2-4037-48bd-8b39-77e59fc040a4',
    'fde49b9f-9093-431b-86dd-35273b9a7543',
    'ffd6165f-82e0-41ff-a991-69cda0674eff')
   and a.alert_domain = 'task' and not exists (select 1 from public.task t where t.id::text = a.source_entity_id);

-- closed: 42 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Task already closed (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '07ce1637-dbd3-40da-ad76-e977e57db32e',
    '0d0c5edb-06ba-41d6-9bb6-d99cb7717b61',
    '0de16cb6-cfb1-4eb9-8131-9e1bd2bb513f',
    '12057989-dce5-45e8-9aef-5baf97d87e42',
    '19c2d6d0-11c9-4e2e-8dd2-fcc683d2206c',
    '1c477db5-cf83-44ac-830b-fcd98fe30259',
    '2202173d-d065-43dc-8db5-c22581c34359',
    '26df6244-3fa1-4a83-9900-718f50cc42e3',
    '3c993d1b-22a2-40c9-9245-8c308b762c83',
    '44b67acb-c909-4726-8a67-f93489371741',
    '4c6dcc56-b3cc-49d5-8f6c-4cba58605404',
    '5206bd48-a18f-4f4f-957c-f00abbbc9e66',
    '63bd6963-c62c-4890-803b-c5eec5273e71',
    '744ba17f-5e57-4e50-b33a-f37519c62489',
    '7714daaf-37e0-42b0-b7d0-baf3cc8c8b89',
    '7ca2bc09-2dd0-45e2-9259-5dc47d7a3f30',
    '8124d9aa-cc20-4c43-86b2-d9a4f45629e2',
    '83070408-1898-46e4-a64e-6293533d40eb',
    '8403c68a-f6fd-401d-9dbd-4b2e8a90a069',
    '8603a09b-1eb2-4b8b-8dd1-3a9cc0f8a840',
    '8aff4158-fd14-40b5-a950-c66e1a139c95',
    '953c22e7-9c0e-4b3d-8fd4-13017eaa196d',
    '9dcc27dd-5592-4994-b54d-12136ae68c8b',
    'a12e0145-a2b7-4f80-a39b-881966e6f9fa',
    'a38396ee-9069-476c-8b2d-fd48ef4b35b6',
    'afc6e978-d621-45ce-8f64-5a8db1ace32f',
    'c225d8ee-528d-4642-9eca-6937c247877f',
    'd919f2ab-c4e5-48fb-8c1f-e293ff824d6f',
    'dd278ca9-b8ed-46d6-bf7d-11ad24af1cb1',
    'e224d051-ff94-44bf-8e2b-7dfdf3f00c91',
    'fa9a92eb-d848-4351-a8d4-67281ef82480',
    'fce94aec-9e45-4ce3-9622-2c9ee372654e',
    '03274aaf-e850-4c4c-b7a0-c1b4f3410cef',
    '0b0c5c43-6744-4b93-ba0d-588e9965a1fe',
    '1538eabc-12b3-4d82-852c-cb23f4b1e683',
    '444d3ccc-0161-4e06-9e91-108e0eb31079',
    'ae7cfd02-e7d0-4f68-8efb-2a153cf31d77',
    'b8d633e2-261c-400e-84b1-bdf04aba9bff',
    'c0abc7ea-dd63-4ea7-9b6c-6bee486361fe',
    'd5644e69-6c7d-4e68-91fa-57cf84dd560f',
    'd6b056fc-7225-4601-afa6-ecf7a88c9119',
    'da4f7088-8171-46dc-a401-0668c332d04f')
   and a.alert_domain = 'task' and exists (select 1 from public.task t where t.id::text = a.source_entity_id and t.status in ('approved','cancelled'));

-- ext: 4 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Extension notice: task is already closed (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '5cdbeea4-bf4e-4e7f-8366-494ae3db4091',
    'bd650d33-d97a-49d1-8603-89aa1a9a0600',
    'dfad4436-0ec4-42f7-8a58-2ed62b3b23da',
    'e397fa8b-6ba5-46a6-a334-87e5f2991d3f')
   and a.alert_type = 'task_extension_notice' and exists (select 1 from public.task_extension_request r join public.task t on t.id = r.task_id where r.id::text = a.source_entity_id and t.status in ('approved','cancelled'));

-- sweep: 12 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Superseded by a newer daily reminder-failure alert (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '06e732d3-d1b2-48e5-ac48-9c01f8a52755',
    '1f528ba8-ac07-4be0-b6e2-09ae057281fe',
    '4b98cdcd-f9d3-4401-abc2-f1e6c3607d73',
    '5587b35e-b9a0-48e0-a1c7-46f707f9b92e',
    '7f497b6e-74bb-407c-9ea6-b5be74db026a',
    '90346d3c-6e0f-404b-a4bd-5863831da1af',
    '92dfc422-d852-414f-9123-51d5070cec07',
    '95e30fc4-dee3-42c4-827c-e833a6163956',
    '962a4bc3-9701-4124-97b1-e275c44b00d1',
    'b09f815d-b8e1-4052-bd45-cb7f4081848d',
    'e864ec22-4d5a-40a0-9118-6a3eadbd098d',
    'f464d75b-b1ec-4ffc-9b4a-343d5ceaec35')
   and a.alert_type = 'task_sweep_issue' and a.context_key < 'task_sweep_issue_2026-12-22';

-- pcp: 1 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Resident no longer has a PCP override (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    'cf2ba0b2-9c1a-446d-987d-70de80f6fd9b')
   and a.alert_type = 'pcp_override' and exists (select 1 from public.resident r where r.id::text = replace(a.context_key, 'pcp_override_', '') and r.pcp_status is distinct from 'override');

-- coll_closed: 4 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Collection case is closed (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '2a40bcb5-9b01-44d7-8ded-5bee67098940',
    '65026228-69c8-4dc5-b016-3f3e56ebfd38',
    '98937099-6333-4850-aa13-06c1e5adb5ef',
    'd4615cda-8a8b-4b8a-8186-df8318bcf827')
   and a.alert_type in ('collections_no_contact','collections_escalation') and exists (select 1 from public.collection_case c left join public.collection_effort e on e.collection_case_id = c.id where c.status = 'closed' and ((a.alert_type = 'collections_no_contact' and c.id::text = split_part(a.context_key, ':', 2)) or (a.alert_type = 'collections_escalation' and e.id::text = split_part(a.context_key, ':', 2))));

-- coll_dup: 9 alerts
update public.system_alert a
   set resolved_at = now(), resolved_by = 'System',
       resolved_notes = 'Repeat of a newer open alert for the same collection case (alerts review 2026-12-23)', updated_at = now()
 where a.resolved_at is null
   and a.id in (
    '1f0e9fd7-6d1d-4d25-aefe-c64f099697e6',
    '236461c0-b947-4483-b868-f1850efae574',
    '9f5311c9-ce52-479f-b956-ea5b54391c09',
    'a2fbb0ec-5c5d-419f-b308-3be3aae47b5f',
    'bdea560a-d9de-48e1-bfe8-8476513a4d04',
    'd58a1867-c765-4dfb-ad14-b062b5144116',
    'dd7ad917-2173-44ca-bc1d-387d9174a9d4',
    'e0f322d0-c07f-46a3-a3de-f7c0cbabb1c0',
    'e92baa32-5a7b-4dea-a76d-d50f46f6ae87')
   and a.alert_type = 'collections_escalation' and exists (select 1 from public.collection_effort e join public.collection_effort e2 on e2.collection_case_id = e.collection_case_id join public.system_alert b on b.alert_type = 'collections_escalation' and b.resolved_at is null and split_part(b.context_key, ':', 2) = e2.id::text and b.created_at > a.created_at where e.id::text = split_part(a.context_key, ':', 2));

select public.resolve_cleared_billing_gap_alerts(false);

insert into accounting_invoice values
('2148179b-15cb-4be7-a948-781c29f80b45','155232-WJ','ee841d85-000a-470b-a90b-761648fb7c85',2027,2027,0,'paid','2025-08-22','2025-08-31',true,'155232',false,null,array['https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/2148179b-15cb-4be7-a948-781c29f80b45/1797890547917.pdf']),
('285c6187-593a-4e82-9b41-e8fedca30e71','155232','ee841d85-000a-470b-a90b-761648fb7c85',2027,2027,0,'paid','2025-08-22','2025-08-31',true,'155232',false,null,array['https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/285c6187-593a-4e82-9b41-e8fedca30e71/1797631997227-0.pdf']),
('94af11b0-ace2-4c78-bcd4-d40d94181441','155018','7fec5f37-4f04-4667-bc9a-c270a7609c0d',3031.05,3031.05,0,'paid','2025-04-15','2025-04-30',true,'155018',false,null,array['https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/94af11b0-ace2-4c78-bcd4-d40d94181441/1797631383818.pdf']),
('e8f999be-d330-4f15-a038-0594ea3f1293','155018-JF','7fec5f37-4f04-4667-bc9a-c270a7609c0d',3031.05,3031.05,0,'paid','2025-04-15','2025-04-30',true,'155018',false,null,null);
insert into accounting_payment values
('ecb683da-44d1-463a-a303-1b750158aa88','2148179b-15cb-4be7-a948-781c29f80b45','ee841d85-000a-470b-a90b-761648fb7c85',2027,'2025-12-17',null,'2148179b-15cb-4be7-a948-781c29f80b45',null,false,false),
('21dd9e59-6095-4a94-9636-73268acc8b6e','e8f999be-d330-4f15-a038-0594ea3f1293','7fec5f37-4f04-4667-bc9a-c270a7609c0d',3031.05,'2025-05-06',null,null,null,false,false),
('781543c9-d8a4-4491-8fc9-b1f1d8ecaffb','94af11b0-ace2-4c78-bcd4-d40d94181441','7fec5f37-4f04-4667-bc9a-c270a7609c0d',3031.05,'2025-05-06',null,null,null,false,false),
('5021de7f-d062-4422-9854-8187777cd553','285c6187-593a-4e82-9b41-e8fedca30e71','ee841d85-000a-470b-a90b-761648fb7c85',2027,'2025-12-17',null,null,null,false,false);
insert into invoice_line_item values ('bd7c17e9-da05-4a2e-b8d4-b5d9e5ba4882','94af11b0-ace2-4c78-bcd4-d40d94181441',3031.05),('09930af4-67d0-40d6-90be-a34a981a32c5','285c6187-593a-4e82-9b41-e8fedca30e71',2027);

select number, total, amount_paid, balance, status, regexp_replace(array_to_string(attachment_urls,','),'.*invoice-attachments/','') att from accounting_invoice order by number;
select p.id, i.number, p.amount, p.payment_date from accounting_payment p join accounting_invoice i on i.id=p.invoice_id order by i.number;
select resident_id, sum(total) billed from accounting_invoice group by 1;
select resident_id, sum(amount) paid from accounting_payment group by 1;
select count(*) line_items from invoice_line_item;

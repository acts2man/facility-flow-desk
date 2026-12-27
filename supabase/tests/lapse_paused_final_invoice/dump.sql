select r.first_name, ai.llc_id, ai.number, ai.date, ai.due_date, ai.period_start, ai.period_end, ai.total, ai.status, ai.delivery_status, ai.notes, li.description, li.quantity, li.unit_price, li.amount
from accounting_invoice ai join resident r on r.id=ai.resident_id left join invoice_line_item li on li.invoice_id=ai.id
where r.first_name in ('case1','case6','case8','case9','case11') and ai.number not like 'PRIOR-%' order by 1;

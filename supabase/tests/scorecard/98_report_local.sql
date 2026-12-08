select case when ok then 'PASS' else 'FAIL' end as r, msg from tres order by n;
select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail from tres;

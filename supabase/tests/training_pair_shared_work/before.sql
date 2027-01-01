-- what is wrong today (each of these is the complaint)
select chk('before: trainee cannot finish the trainer''s walkthrough task', run('G','update task set status=''approved'' where id=tk(''L9'')'), 'ERR 42501 You can see');
select chk('before: trainer cannot see the trainee''s task', run('L','update task set status=''approved'' where id=tk(''G9'')'), '^0 rows');
select chk('before: trainer cannot read the trainee''s walkthrough', run('L','select walkthrough_training_view(id(''G''))'), 'ERR 42501');

-- Independent application-only synthetic fixture for migration 009 -> 010.
-- Every existing application table gets a row. No external fixtures/data.
BEGIN;
INSERT INTO users(id,login,password_hash,created_at) VALUES
 ('00000000-0000-4000-8000-0000000000a1','preferences_fixture_a','synthetic-not-login-a','2026-01-01T10:00:00Z'),
 ('00000000-0000-4000-8000-0000000000b2','preferences_fixture_b','synthetic-not-login-b','2026-01-01T10:05:00Z');
-- Same per-owner object UUIDs deliberately exercise owner scoping.
INSERT INTO tasks(owner_id,id,title,details,day,show_on_calendar,version)
 SELECT id,'10000000-0000-4000-8000-000000000001','Synthetic task '||login,'Synthetic task detail '||login,'2026-01-03',true,3 FROM users;
INSERT INTO completions(owner_id,id,completed_at)
 SELECT id,'10000000-0000-4000-8000-000000000001','2026-01-03T08:30:00Z' FROM users;
INSERT INTO receipts(owner_id,key,payload,result)
 SELECT id,'20000000-0000-4000-8000-000000000001',to_jsonb('synthetic-prior-receipt'::text),
 jsonb_build_object('fixture',login) FROM users;
INSERT INTO sessions(user_id,token_hash,created_at,last_seen,expires_at,revoked_at,secure_web)
 SELECT id,'synthetic-old-session-'||login,'2026-01-01T10:00:00Z','2026-01-02T10:00:00Z','2030-01-01T10:00:00Z',
 CASE WHEN login='preferences_fixture_b' THEN '2026-01-02T11:00:00Z'::timestamptz ELSE NULL END,
 login='preferences_fixture_a' FROM users;
INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at,consumed_at,revoked_at)
 SELECT 'synthetic-old-reset-'||login,id,'reset','2030-01-01T00:00:00Z',NULL,
 CASE WHEN login='preferences_fixture_b' THEN '2026-01-03T12:00:00Z'::timestamptz ELSE NULL END FROM users;
INSERT INTO auth_tokens(token_hash,purpose,invite_login,expires_at,consumed_at)
 VALUES ('synthetic-old-invitation','invite','preferences_fixture_invited','2030-01-01T00:00:00Z',NULL);
INSERT INTO auth_audit(user_id,event,created_at)
 SELECT id,'synthetic_fixture',created_at FROM users;
INSERT INTO auth_limits(bucket,hits,until_at)
 VALUES ('synthetic-preferences-fixture-limit',2,'2030-01-01T00:00:00Z');
INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,revoked,interaction_hash)
 SELECT 'synthetic-grant-'||login,id,'synthetic-client',ARRAY['tasks:read'],'2030-01-01T00:00:00Z',
 CASE WHEN login='preferences_fixture_b' THEN '2026-01-03T10:00:00Z'::timestamptz ELSE NULL END,
 'synthetic-interaction-'||login FROM users;
INSERT INTO mcp_proposals(grant_id,task_id,version,request_id,expires,decision)
 SELECT id,'10000000-0000-4000-8000-000000000001',3,'20000000-0000-4000-8000-000000000002',
 '2030-01-01T00:00:00Z','reject' FROM mcp_grants;
INSERT INTO mcp_audit(owner_id,grant_id,client,action,outcome,object_id,request_id,before_version,after_version)
 SELECT owner_id,id,client,'synthetic_fixture','ok','10000000-0000-4000-8000-000000000001',
 '20000000-0000-4000-8000-000000000003',2,3 FROM mcp_grants;
INSERT INTO journal_entries(owner_id,id,day,at_time,title,body,version)
 SELECT id,'30000000-0000-4000-8000-000000000001','2026-01-03','12:00','Synthetic journal '||login,'Synthetic journal detail '||login,2 FROM users;
INSERT INTO journal_moods(owner_id,day,mood,version)
 SELECT id,'2026-01-03',3,2 FROM users;
INSERT INTO journal_proposals(owner_id,entry_id,version,expires,decision)
 SELECT id,'30000000-0000-4000-8000-000000000001',2,'2030-01-01T00:00:00Z','reject' FROM users;
INSERT INTO inbox_items(owner_id,id,created_at,body,version)
 SELECT id,'30000000-0000-4000-8000-000000000002','2026-01-03T12:00:00Z','Synthetic inbox '||login,1 FROM users;
INSERT INTO inbox_items(owner_id,id,created_at,version,target_type,target_id)
 SELECT id,'30000000-0000-4000-8000-000000000003','2026-01-03T12:00:00Z',2,'task','10000000-0000-4000-8000-000000000001' FROM users;
INSERT INTO task_series(owner_id,id,title,details,show_on_calendar,rule,version)
 SELECT id,'40000000-0000-4000-8000-000000000001','Synthetic recurring plan '||login,'Synthetic plan detail',true,
 '{"frequency":"daily","start_day":"2026-01-01","end":{"type":"never"}}'::jsonb,1 FROM users;
INSERT INTO task_series_revisions(owner_id,series_id,revision,from_day,title,details,show_on_calendar,rule)
 SELECT owner_id,id,1,'2026-01-01',title,details,show_on_calendar,rule FROM task_series;
INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at,revision,display_day)
 SELECT owner_id,id,'2026-01-03',1,'2026-01-03T08:30:00Z',1,'2026-01-03' FROM task_series;
INSERT INTO habits(owner_id,id,title,details,time_zone,rule,mode,effective_from,version,state_epoch)
 SELECT id,'50000000-0000-4000-8000-000000000001','Synthetic habit '||login,'Synthetic habit detail','UTC',
 '{"frequency":"daily","start_day":"2026-01-01","end":{"type":"never"}}'::jsonb,'active','2026-01-01',1,1 FROM users;
INSERT INTO habit_revisions(owner_id,habit_id,revision,from_day,title,details,rule,mode)
 SELECT owner_id,id,1,'2026-01-01',title,details,rule,mode FROM habits;
INSERT INTO habit_day_states(owner_id,habit_id,day,revision,version,completed_at)
 SELECT owner_id,id,'2026-01-03',1,1,'2026-01-03T09:30:00Z' FROM habits;
COMMIT;

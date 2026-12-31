-- Synthetic-only populated 005 fixture. Password placeholders are replaced
-- from private native Argon2id output, never command-line variables or logs.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO users(id,login,password_hash,active,created_at) VALUES
 ('00000000-0000-4000-8000-000000000001','data_gate_a','__ARGON_A__',true,'2026-01-01T10:00:00Z'),
 ('00000000-0000-4000-8000-000000000002','data_gate_b','__ARGON_B__',true,'2026-01-01T10:01:00Z');
INSERT INTO sessions(id,user_id,token_hash,created_at,last_seen,expires_at,revoked_at) VALUES
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',encode(sha256(convert_to('synthetic-legacy-session-a','UTF8')),'hex'),now()-interval '1 hour',now(),now()+interval '1 day',NULL),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002',encode(sha256(convert_to('synthetic-legacy-session-b','UTF8')),'hex'),now()-interval '2 hours',now()-interval '1 hour',now()+interval '1 day',now()-interval '30 minutes');
INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at,consumed_at) VALUES
 (encode(sha256(convert_to('synthetic-unbound-invite','UTF8')),'hex'),NULL,'invite',now()+interval '1 day',NULL),
 (encode(sha256(convert_to('synthetic-consumed-invite','UTF8')),'hex'),NULL,'invite',now()+interval '1 day',now()-interval '1 day'),
 (encode(sha256(convert_to('synthetic-legacy-reset','UTF8')),'hex'),'00000000-0000-4000-8000-000000000001','reset',now()+interval '15 minutes',NULL);
INSERT INTO auth_audit(event,user_id,created_at) VALUES
 ('synthetic_register','00000000-0000-4000-8000-000000000001','2026-01-01T10:00:00Z'),
 ('synthetic_login','00000000-0000-4000-8000-000000000002','2026-01-01T10:01:00Z');
-- Same task ID in two tenants proves keys include tenant identity.
INSERT INTO tasks(owner_id,id,title,day,show_on_calendar,version,details) VALUES
 ('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Synthetic task A','2026-01-02',true,3,'Synthetic details A'),
 ('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','Synthetic task B','2026-01-03',false,2,'Synthetic details B');
INSERT INTO completions(owner_id,id,completed_at) VALUES
 ('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','2026-01-02T13:00:00Z'),
 ('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','2026-01-03T13:00:00Z');
INSERT INTO receipts(owner_id,key,payload,result) VALUES
 ('00000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',to_jsonb(encode(sha256(convert_to('synthetic-payload-a','UTF8')),'hex')),'{"ok":true,"version":3}'::jsonb),
 ('00000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001',to_jsonb(encode(sha256(convert_to('synthetic-payload-b','UTF8')),'hex')),'{"ok":true,"version":2}'::jsonb);
INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,revoked,interaction_hash) VALUES
 ('data-gate-grant-a','00000000-0000-4000-8000-000000000001','synthetic',ARRAY['tasks:read','journal:read'],now()+interval '1 day',NULL,encode(sha256(convert_to('synthetic-grant-a','UTF8')),'hex')),
 ('data-gate-grant-b','00000000-0000-4000-8000-000000000002','synthetic',ARRAY['tasks:read'],now()+interval '1 day',now(),encode(sha256(convert_to('synthetic-grant-b','UTF8')),'hex'));
INSERT INTO mcp_proposals(id,grant_id,task_id,version,request_id,expires,decision) VALUES
 ('40000000-0000-4000-8000-000000000001','data-gate-grant-a','20000000-0000-4000-8000-000000000001',3,'40000000-0000-4000-8000-000000000011',now()+interval '5 minutes',NULL),
 ('40000000-0000-4000-8000-000000000002','data-gate-grant-b','20000000-0000-4000-8000-000000000001',2,'40000000-0000-4000-8000-000000000012',now()-interval '5 minutes','reject');
INSERT INTO mcp_audit(event,at,owner_id,grant_id,client,action,object_id,request_id,outcome,before_version,after_version,proposal_id) VALUES
 ('50000000-0000-4000-8000-000000000001','2026-01-02T14:00:00Z','00000000-0000-4000-8000-000000000001','data-gate-grant-a','synthetic','task_read','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000011','synthetic_ok',2,3,'40000000-0000-4000-8000-000000000001'),
 ('50000000-0000-4000-8000-000000000002','2026-01-03T14:00:00Z','00000000-0000-4000-8000-000000000002','data-gate-grant-b','synthetic','task_read','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000012','synthetic_reject',2,NULL,'40000000-0000-4000-8000-000000000002');
INSERT INTO journal_entries(owner_id,id,day,at_time,title,body,version) VALUES
 ('00000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','2026-01-02','13:15','Synthetic diary A','Synthetic body A',4),
 ('00000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000001','2026-01-03',NULL,NULL,'Synthetic body B',2);
INSERT INTO journal_moods(owner_id,day,mood,version) VALUES
 ('00000000-0000-4000-8000-000000000001','2026-01-02',3,2),
 ('00000000-0000-4000-8000-000000000002','2026-01-03',NULL,1);
INSERT INTO journal_proposals(id,owner_id,grant_id,entry_id,version,expires,decision) VALUES
 ('70000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','data-gate-grant-a','60000000-0000-4000-8000-000000000001',4,now()+interval '5 minutes',NULL),
 ('70000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002',NULL,'60000000-0000-4000-8000-000000000001',2,now()-interval '5 minutes','approve');
INSERT INTO inbox_items(owner_id,id,created_at,body,version,archived,target_type,target_id) VALUES
 ('00000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000001','2026-01-02T14:00:00Z','Synthetic open item',2,false,NULL,NULL),
 ('00000000-0000-4000-8000-000000000002','80000000-0000-4000-8000-000000000001','2026-01-03T14:00:00Z','Synthetic archived item',3,true,NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000002','2026-01-02T15:00:00Z',NULL,4,false,'task','20000000-0000-4000-8000-000000000001'),
 ('00000000-0000-4000-8000-000000000002','80000000-0000-4000-8000-000000000002','2026-01-03T15:00:00Z',NULL,5,false,'journal','60000000-0000-4000-8000-000000000001');
COMMIT;

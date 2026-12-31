-- Populate new 006-only security state while the synthetic source is quiescent.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO sessions(id,user_id,token_hash,secure_web,expires_at) VALUES
 ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001',encode(sha256(convert_to('synthetic-secure-session','UTF8')),'hex'),true,now()+interval '1 day');
INSERT INTO auth_tokens(token_hash,purpose,expires_at,invite_login) VALUES
 (encode(sha256(convert_to('synthetic-bound-invite','UTF8')),'hex'),'invite',now()+interval '1 day','data_gate_pending');
INSERT INTO auth_limits(bucket,hits,until_at) VALUES
 (encode(sha256(convert_to('synthetic-rate-limit','UTF8')),'hex'),2,now()+interval '15 minutes');
COMMIT;

-- Synthetic-only rows for the next reviewed production candidate's 007 restore.
-- No app/issuer grants, no recurring route and no automatic legacy conversion.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO task_series(owner_id,id,title,details,show_on_calendar,rule,version) VALUES
 ('00000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','Synthetic recurring A','Synthetic rule details',true,'{"frequency":"daily","start_day":"2026-01-01","end":{"type":"never"}}',1),
 ('00000000-0000-4000-8000-000000000002','91000000-0000-4000-8000-000000000001','Synthetic recurring B',NULL,false,'{"frequency":"monthly","start_day":"2026-01-31","month_days":[31],"end":{"type":"count","count":13}}',1);
INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at) VALUES
 ('00000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','2026-01-02',1,'2026-01-02T13:30:00Z'),
 ('00000000-0000-4000-8000-000000000002','91000000-0000-4000-8000-000000000001','2026-02-28',2,NULL);
COMMIT;

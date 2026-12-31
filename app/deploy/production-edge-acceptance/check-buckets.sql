-- Read-only assertion for the dedicated ephemeral life_prod test database.
-- Execute immediately after caddy-wire.mjs in four distinct isolated clients.
-- Before the probes, the four addresses and spoof address must have no rows.
WITH expected (ip, hits) AS (
  VALUES ('172.29.43.11', 1), ('172.29.43.12', 1),
         ('fd42:43::11', 1), ('fd42:43::12', 1), ('192.0.2.123', 0)
)
SELECT bool_and(COALESCE(a.hits,0)=e.hits) AND NOT EXISTS (
  SELECT 1 FROM public.users WHERE left(login,8)='qa_edge_'
)
FROM expected e
LEFT JOIN public.auth_limits a
  ON a.bucket=encode(sha256(convert_to('register:ip:'||e.ip,'UTF8')),'hex');

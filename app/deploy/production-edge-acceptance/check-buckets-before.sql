-- Read-only precondition on the dedicated ephemeral life_prod test database.
-- Require exactly true before starting any of the four wire client probes.
WITH expected (ip) AS (
  VALUES ('172.29.43.11'), ('172.29.43.12'),
         ('fd42:43::11'), ('fd42:43::12'), ('192.0.2.123')
)
SELECT NOT EXISTS (
  SELECT 1 FROM expected e
  JOIN public.auth_limits a
    ON a.bucket=encode(sha256(convert_to('register:ip:'||e.ip,'UTF8')),'hex')
) AND NOT EXISTS (
  SELECT 1 FROM public.users WHERE left(login,8)='qa_edge_'
);

# Production preview candidate — NOT approved for deployment

This is a candidate for the first invitation-only web release, not a production acceptance result.
The reviewed #19 synthetic staging gate and actual target-host staging must pass separately.
Do not expose the staging image/profile, use its test certificate, change shared Finance, or
create a public DNS/proxy route until the gates below are independently satisfied.

## Isolation and admission

The production project is `sirius-life-production`, source outside Finance (for example
`/opt/sirius-life`), data volume `prod_pgdata`, dedicated secrets outside Git and images.
No service publishes ports or uses host/Finance networks. Use three independently surveyed,
nonoverlapping RFC1918 /24 networks: a database-only internal bridge (db, web, one-shot
jobs), a web-only internal bridge (web, Life edge), and a separate internal
`sirius-life-ingress` bridge (Life edge and the exact existing Caddy container only).
Select free subnets against Docker networks, host routes, VPN routes and the actual
Finance topology without reading its data. Record exact addresses; the private edge binds
only its ingress address and uses its exact assigned web-network source address upstream.
Web binds only its web-network address. PostgreSQL listens on its database-network address
and local loopback; Caddy and edge have no database network. Never attach web or db to Finance.

Build the separate Dockerfile `production` and `production-edge` targets on a disposable
Linux builder, not the shared VPS. Verify source SHA/tree, pinned image/base digests,
actual image IDs, native Argon2, archive hash and trusted workflow artifact manifest
before import. Do not equate tags with verified image identity.

Only explicit NODE_ENV=production and LIFE_MODE=secure-production enter the new runtime,
with the exact HTTPS origin, independent deployment ID (fresh 16-byte random hex, retained
for that volume), exact private bind and peer, database host, and release revision.
Only the root-owned, read-only admission JSON and role-specific credentials permit startup.
Commands require their exact roles: serve/check-schema life_prod_app, migrate
life_prod_migrator, admin life_prod_issuer. No implicit/dev/embedded fallback, plaintext
environment password, wildcard trusted proxy, external MCP or dev access routes.
The runtime checks database address, port, name, marker, user, role restrictions,
no membership/other database CONNECT/DB CREATE, and exact public schema CREATE status.
The admission JSON is **an operator-controlled configuration interlock, not cryptographic QA**.
Create it only against independently verified source/image/revision and reviewed deployment
topology after the corresponding synthetic/target checks. It is not proof of TLS or authority
to skip them.

Only on the independently authorized isolated target, prepare root-owned 0440 files
outside the checkout (four different 32-byte random hex passwords, independent 32-byte
base64url proof, JSON admission), no command-line secrets, no env password, no shell
tracing, no world access. Container supplementary group 999 can read mounted files.
Do not overwrite existing volume credentials or IDs. JSON schema example (synthetic only,
not real host addresses or authorization):

```json
{
  "authorization": "production-preview-v1",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "origin": "https://life.example.test",
  "webBind": "172.29.40.2",
  "proxyPeer": "172.29.40.3",
  "databaseHost": "172.29.41.2",
  "database": "life_prod",
  "deploymentId": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

Files are role-restricted; only web and edge receive proof, only db receives admin,
only issuer job has external delivery dir (UID 1000, mode 0700, no symlinks, invite file
0600). Real user invite delivery must be separately secure, one-time and private;
never print tokens/codes/credentials or use an unverified recipient. Revoke a failed
delivery. PostgreSQL initialization is only on a fresh Life volume. Check exact cluster
marker and bootstrap ownership, then one-shot migrate, apply production-grants.sql as
migrator (not application), check-schema as app. No public traffic until schema and
health pass. All containers require explicit profiles; web and edge are not migration jobs.

## TLS and existing Caddy (draft, not applied)

Caddy terminates genuine TLS on the separately approved exact DNS hostname. Do not
change any global Caddy settings, Finance routes, ports, networks, credentials or volumes.
Before touching the shared proxy, obtain the approved Life hostname/DNS and measure live
Finance URL/status/certificate/latency, app+DB health/restart IDs, CPU/RAM/disk/OOM.
Require the reviewed staging guard thresholds and preserve the baseline. Verify existing
Caddy's actual version/modules, active configuration and reload interface without exposing
its secrets. Test the exact additive site stanza in a disposable Caddy of the same version
before any edit. Candidate site-local contract (synthetic example):

```caddyfile
life.example.test {
    route {
        # Life-only HTTP/1.x: defer until reverse_proxy response headers exist.
        @http1 protocol http/1.1
        header @http1 {
            Connection close
            defer
        }
        @http10 protocol http/1.0
        header @http10 {
            Connection close
            defer
        }
        @wrong expression `{http.request.tls.server_name} != "life.example.test" || {http.request.host} != "life.example.test" || {http.request.scheme} != "https"`
        respond @wrong 403
        @internal path /health /health/* /admin /admin/* /api/admin /api/admin/* /api/access /api/access/* /mcp /mcp/*
        respond @internal 404
        request_header -Forwarded
        request_header -X-Real-IP
        request_header -X-Life-Proxy
        request_header -X-Forwarded-*
        header Strict-Transport-Security "max-age=31536000"
        reverse_proxy 172.29.42.2:8081 {
            # Bound only Life's private upstream; do not change shared Caddy server settings.
            transport http {
                dial_timeout 3s
                response_header_timeout 18s
            }
            header_up Host life.example.test
            header_up -X-Forwarded-Host
            header_up X-Forwarded-Proto https
            header_up X-Forwarded-For {http.request.remote.host}
        }
    }
}
```

This draft intentionally assumes clients connect directly to Caddy; no CDN chain or
global trusted proxy configuration is accepted. If actual connectivity uses a CDN or
another intermediary, stop and separately review verified source-IP handling. Explicitly
verify the site's TLS SNI and Host, singleton actual client IP (including IPv6), no
forwarding proof in Caddy/global configuration, no client-provided forwarding headers
survive. The edge independently rejects wrong peer/Host/proto/Origin, duplicate sensitive
headers, absolute URLs and unauthorized paths, normalizes one actual client IP and adds
its private proof. Backend verifies exact edge address + proof + Host/Origin/TLS forwarding.
Reject malformed request framing, header/body excess, long connections and direct HTTP.
The Life site alone limits private upstream dialing to 3s and response header waiting
to 18s, ahead of the edge's 20s absolute request deadline. Once a valid request body is
fully read, the private edge additionally bounds upstream connect/response headers to
12s before its existing 15s incoming idle limit. If headers have not been sent, it
returns an empty no-store 504 on timeout or 502 on upstream connection failure; a
truncated already-started response is aborted, never presented as successful.
For this preview, the Life site deliberately closes HTTP/1.0 and HTTP/1.1 client connections after
response using the deferred, protocol-specific `Connection: close` policy above. Native
Caddy 2.11.9 can normalize incoming CL+TE framing and otherwise reuse the connection;
synthetic ambiguous requests with HTTP/1.1 default persistence and HTTP/1.0 explicit
keepalive followed by a pipelined second register were observed to yield a second
response without the matching policy. An immediate response header alone or a
nonmatching broad matcher did not enforce closure. The deferred policy must be independently verified on
the actual target version: exactly one denial/no second registration or session, valid
ordinary HTTP/1.1 still succeeds with explicit close, and HTTP/2 persistent auth/browser
traffic remains normal with no Connection header. The tradeoff is no HTTP/1.x keepalive
on Life only, not a global listener change. If a target proxy cannot enforce this safely,
stop release and review an isolated Life listener instead. Do not copy disposable wire
listener global settings to a shared server.
Do not change global server timeouts, other sites or Finance. Verify bounded failure during a genuinely stopped
Life backend through both CA-validated HTTPS clients and subsequent browser recovery;
never treat a client timeout itself as proof of gateway failure.
No credentials, cookies, tokens, proof, request body, sensitive query fields or raw
diagnostics in access/debug logs. Validate that the actual Caddy log policy does not expose
these fields, without modifying Finance's unrelated logging configuration.

The only allowed shared-proxy operations, after separate approval and successful gates:
connect the exact healthy Caddy container live to the newly created Life-only internal
network, verify its existing routes/default gateway and Finance health unchanged;
preserve a protected copy of the exact old config. Diff only the added site, validate
with same version/modules, verify hostname/DNS/certificate, hot-reload using the existing
Caddy admin mechanism with no recreation or restart. If a safe additive network attachment
or reload is impossible, stop. Do not globally prune or install a second proxy.
Recheck Finance immediately and after sustained tests. If any change in Finance health,
certificate, restart count, sustained latency or capacity, restore only prior Caddy
configuration via graceful reload; detach only the exact new Life network if safe;
stop only Life services, retaining Life volume.

## Required independent acceptance gates before real data

1. On a disposable Ubuntu amd64 runner, build exact pinned production, edge and existing
   staging/browser images, test all local regression suites and actual #19 staging suite;
   render `production.compose.yaml` and verify no ports, privilege escalation, socket/host
   namespace, global network or unexpected bind; inspect actual nonoverlapping networks,
   assigned IPs, secrets, user IDs, resource cgroups, volume, and roles. Create only fresh
   synthetic cluster with independent marker. Check invalid/missing release/proof/mode/
   role/DB/peer/marker/writable files fail. Check privileges including no cross DB CONNECT,
   no role membership/schema CREATE for app or issuer, no issuer access to password
   hashes or tenant records and no auth-sensitive user field writes (issuer can read
   id/login/active and has UPDATE(created_at) only for SELECT FOR UPDATE), no schema
   migration under app. Test correct startup, fresh schema,
   upgrade from 005, rerun, restart, native SIGTERM and resource caps. Actual positive
   root-owned credential test must be on Linux; local tests alone are insufficient.
2. Run Caddy of target version on synthetic private ingress with a scoped trusted
   synthetic cert (no Internet or real secrets). Confirm Caddy validate/adapt and actual
   request processing, exact SNI and Host, public/private routing, proof never leaked,
   no attacker forwarding headers, actual unique client IP for rate limits, valid
   HTTPS; test missing/bad Origin, CSRF, duplicate cookies/tokens/idempotency and forged
   address/proof, direct backend denial, response no-store/CSP, no CORS, block admin/
   health/MCP publicly. Test actual max headers/body/slow request/abort/connection bounds.
3. Two isolated browsers register via separate bound single-use invitations: reject uninvited,
   wrong login and replay; exact Secure HttpOnly SameSite=Strict __Host cookies with path /
   and no Domain, old/dev cookie rejected, session identity and CSRF, tenant isolation/
   CRUD in tasks, journal, moods and inbox, revoke sessions/reuse old cookie rejected,
   same-key replay and interrupted writes, restart and persistence. No real data.
4. Backup and restore: before user data, establish encrypted off-host copy, independent
   keys, integrity/manifest, retention and measured RPO/RTO accepted by owner (daily
   copies imply at most 24h planned RPO, not a guarantee). Test restored data in a
   separately isolated cluster with role and marker checks and all eight core tables/
   counts/hashes, no access from live app or issuer. Keep current volume; never auto-
   switch or remove user data. Before real updates stop Life writes as needed, save
   pre-update protected backup. Rollback image only after schema compatibility check;
   otherwise isolate and preserve current DB/writes; restore to independent cluster,
   compare and reconcile any records after backup with explicit recovery decision and
   revoke old sessions/tokens. Do not discard writes or touch Finance.
5. On the exact approved Finance VPS only after verified isolated target staging,
   recheck capacity (MemAvailable >=2500 MiB, Docker free >=15 GiB, load1 <1.2;
   abort staging/deploy on existing guard's emergency thresholds, OOM or Finance
   degradation). Import verified production artifacts; no builds on VPS. Start private
   production-shaped services and verify actual DB/edge health, role/UID/network/volume
   identities and no ports; verify backups. Apply reviewed additive Caddy site only
   after confirmed DNS/TLS and rollback readiness; check both apps from outside.
   Deliver real invite privately only after all gates pass. No external MCP.

Official Caddy references: https://caddyserver.com/docs/caddyfile/directives/reverse_proxy ,
https://caddyserver.com/docs/json/apps/http , https://caddyserver.com/docs/command-line .

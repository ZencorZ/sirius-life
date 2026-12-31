# Hosted synthetic production data acceptance (not release or production backup)

This separate test helper is based on the exact production-shape candidate
`14e0183e18dbf19732df7cde1100d21436d8ac51`, tree
`3de5936489e7db723c5b470eaa3766b7917bba13`. It does not modify the active
production-shape workflow, runtime, schemas, Compose, images or Finance.
A later independently reviewed owner-branch workflow must explicitly allowlist these
new test paths and the actual combined reviewed delta, then run this helper as a
**separate job** after the production-shape smoke passes. Do not use any of its
synthetic configuration on a VPS, on a self-hosted runner, or for real user data.

## Invocation contract

On a disposable standard GitHub-hosted Ubuntu amd64 runner in the
`ZencorZ/sirius-life` owner push branch `feature/11-production-preview`, with
read-only repository permissions, fetch the exact event SHA, verify reviewed ancestry
and tree, ensure the clean checkout is under a dedicated `$RUNNER_TEMP/life-...`
directory and export this canonical absolute path as CI_SOURCE. Set LIFE_REVISION to
the exact GITHUB_SHA. Use a bounded job timeout (at most 40 minutes) and invoke:

```bash
cd "$CI_SOURCE/app"
sudo --preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT,GITHUB_REPOSITORY,GITHUB_REF,GITHUB_SHA,GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT,LIFE_REVISION,RUNNER_TEMP,CI_SOURCE \
  timeout -k 30 1800 bash deploy/production-data-ci/verify.sh
```

The script verifies the hosted owner branch, exact clean SHA and reviewed base tree,
local Docker Unix socket and unused synthetic networks. It builds only the existing
candidate production target with a bounded 1280 MiB/0.75 CPU isolated builder.
The synthetic source and recovery postgres:18.7 containers use the same pinned upstream
digest as the candidate, distinct named volumes, distinct internal bridges and marker IDs,
different per-role root-owned files, no published ports or shared network/namespace,
640 MiB memory/no swap each. One-shot runtime jobs are non-root, capped, and receive
only their exact migrator/app credentials and matching synthetic admission file.
All resources carry a unique run/attempt label. Cleanup targets only those resources;
there is no global prune or actual Finance access. Fail on insufficient resources
(2500 MiB available RAM/15 GiB free before heavy work; emergency limits 900 MiB/8 GiB,
load1 >=3), missing checks, or any mismatch. No logs, dumps, backup keys, password hashes,
invitation tokens, files or production artifacts are uploaded.

## Actual tests performed by hosted helper

1. Build pinned exact production image and native Argon2id synthetic user hashes. On a
   fresh independent source cluster apply actual migration files 001–005 in order and
   insert their actual canonical SHA-256 history (not a downgraded 006 schema). Seed
   every one of the 15 existing public tables with two synthetic tenants and nontrivial
   task/completion/receipt/auth/session/audit/diary/mood/inbox/link/grant/proposal rows.
   Verify check-schema denies the old history. Invoke the candidate's actual compiled
   production `migrate`, apply reviewed grants, rerun migrate and check-schema. Compare
   count + sorted canonical JSON row hash for all preexisting tables including history,
   excluding only 006's new columns and appended 006/007 history rows. Explicitly verify all
   legacy sessions have secure_web=false, unused legacy unbound invite is revoked,
   consumed invite/reset preserved and fresh auth_limits empty. Populate 006-only
   secure session, bound invite and rate-limit fixture rows; verify both 007 recurrence
   tables are empty before explicit synthetic seeding with owner-scoped series and
   occurrence completion/reopen states. All 18 public tables then have records.
2. With no source writer running, take exact all-table counts and deterministic sorted
   full-row hashes, then native `pg_dump -Fc -n public` as migrator. Keep exact plaintext
   checksum; create one random 256-bit synthetic key, use standard Node AES-256-GCM
   with random 96-bit nonce and authenticated envelope header/tag. **CI-only helper**:
   64 MiB plaintext maximum, protected absolute regular files mode 0600, reject
   symlink, invalid input, tampered/wrong-key envelope, existing output; do not write
   decrypted output before authentication. Remove synthetic plaintext dump after
   sealing. Verify ciphertext checksum, reject wrong key and bit-flipped archive
   without partial output, authenticate recovered bytes and compare plaintext checksum.
   This validates only a bounded local ephemeral encrypted copy; it is **not** a
   production backup implementation or proof of off-host storage, retention or RPO.
3. Simulate a source-only post-snapshot canary write, freeze simulated incident
   timestamp. Provision a separate fresh recovery PostgreSQL cluster using different
   passwords, network/volume, and independent production marker. Restore only public
   schema as its own migrator inside one transaction, without source ownership or ACL
   transfer. The verified source and recovery bootstrap already provide the same
   default owner/comment for `public`; the shared reviewed restore TOC filter omits
   only its exact duplicate declaration and equivalent standard comment, never table
   data or constraints. Verify migration role has schema CREATE/USAGE but no database
   CREATE before and after the restore; recovery public schema must be initially empty.
   Apply reviewed grants and actual compiled check-schema as its app role.
   Compare all 18 full table row counts and content digests to the captured backup
   snapshot. Verify the source-only canary remains in the source and is absent from
   recovered data, exact source/recovery markers differ (do not restore the old
   administrative identity schema). Inspect independent actual networks, volumes,
   container IDs, cgroups, no published ports and no cross network membership. Verify
   all four independent role credentials are rejected on the other cluster in
   both directions; each isolated network can reach its own DB but not the other.
   Verify role privileges/cross DB CONNECT, positive issuer authentication and exact
   two allowed id/login/active rows on each cluster before testing issuer tenant/hash/
   active-field read and write restrictions, app schema CREATE denial and migrator
   marker modification denial. No web service is started and recovery does not
   become a new live database.
4. Print measured monotonic **synthetic recovery-point gap** from the quiescent
   pre-dump snapshot marker to simulated incident (upper-bound exercise) and count a
   known missing post-snapshot write. Print **synthetic database recovery-time
   exercise** from authenticated decryption through fresh cluster provisioning,
   restoration, grants, hashes, role/network checks. These timings are test-runner
   samples, not a measured real-host service RPO/RTO, not user backup guarantees.
   The final success marker is `PRODUCTION_DATA_SYNTHETIC_PASS`. Any failure means
   the gate remains closed; do not bypass or relabel it as production acceptance.

## Local review and explicitly remaining gates

Local reproducible tests (after existing locked dependency installation, using only
synthetic input):

```bash
bash -n app/deploy/production-data-ci/verify.sh
cd app
node --import tsx --test deploy/production-data-ci/fixture.test.ts
node --test deploy/production-data-ci/archive.test.mjs
```

The fixture test uses PGlite and the actual migration implementation to validate
fixture rows, history, preservation projections and post-snapshot canary semantics.
The archive tests exercise actual Node authenticated encryption, tampering, wrong key,
size/permissions, symlink and non-overwriting output. These do not substitute for the
actual native PostgreSQL cluster, SQL privilege, Docker bridge, cgroup, pg_dump/restore
or hosted QA. The helper is deliberately separate from current running workflow;
review, integration and an actual successful hosted run are still required.

Before any actual user data: choose an established encrypted backup tool/storage with
independent off-host destination and key custody, approved retention and enforceable
schedule; verify real off-host transfer integrity, restore independently, measured
actual VPS data/service RPO/RTO with owner agreement, monitored backup freshness,
pre-update snapshots, and recovery preserving new records, revoked sessions and
separate production identity. No activity on Finance data, namespace, volume, proxy,
ports, backups or other infrastructure. No production artifact, merge or deployment
authorization follows from this synthetic helper.

Migration 007 extends the **next-source** all-table manifest, exact TOC set and negative app/issuer ACL checks. The original PR20 artifact and pinned reviewed hashes are unchanged at the original revision; the newer source requires its own independent gate review, pins and hosted verification before any release.

# Native backup acceptance (synthetic only)

Separate owner-push branch `feature/backup-native`; local candidate until exact
reviewed backup commit/tree is published and workflow exact pin checked. No
PR/fork trigger, no self-hosted runner, no real data, no artifact or VPS actions.
Native Ubuntu 24.04 amd64 Docker, pinned PostgreSQL18.7 and the actual production
app build (bounded isolated builder). The age package is exact
`1.1.1-1ubuntu0.24.04.3` from authenticated Ubuntu apt package index
([official package](https://packages.ubuntu.com/noble/amd64/age)); pinned version
and package architecture checked, downloaded package SHA256 compared to signed
index metadata, then extracted without system installation. If package/version
unavailable, fail closed and independently review updated pin; never substitute
an unsigned binary or skip age.

Actual gate exercises:
- real migrated native source, 16 populated existing tables/two synthetic
  tenants, plus future-type ordinary settings/recurrence tables (18 total);
- actual compiled app check-schema, production grants, native PG read-only
  exported snapshot during separate concurrent change, actual native
  statement-timeout expiration (800ms with bounded elapsed/nonzero/zero backend),
  exact in-container wrapper timeout expiration (2s; exit 124, bounded elapsed,
  independent child PID absent and zero tagged sessions), and actual unique-session
  abandoned backend termination; native CLI encrypted backup with age recipient.
  Shortened timeout values exist only in the synthetic probe; unchanged actual
  production deadline configuration is asserted independently before testing;
- real native migration-owned public function appears in actual dump/list, then
  unsupported TOC rejection via the exact CLI, with no published backup, no scratch
  residue and unchanged source data; drop only this synthetic function before backup;
- wrong SHA, wrong key, actual authenticated ciphertext tampering even with new
  ciphertext hash, wrong target marker, same source target and populated target
  rejection; scratch cleanup and unchanged empty recovery DB for pre-write failures;
- separate native, capped internal-bridge recovery and independent credentials,
  actual restore and all table/hash/marker checks, source-only later canary absent,
  production grants and real app check-schema; independently check two future
  tables, two tenants, migration history and ACL denials;
- remove only exact labeled synthetic source container; create independent
  fresh third cluster and repeat actual disaster restore without source connection;
  no public routes, no live app, no off-host guarantee;
- fixed safe notices only, raw private logs never published. Exact run-owned
  label cleanup and root-only synthetic scratch cleanup; final marker only
  after all checks and verified cleanup. Missing resources or dependency failure
  is not a PASS. Existing production workflows unchanged.

This is actual synthetic Docker/PG/age acceptance, not a live-host restore, key
custody, schedule/retention, off-host copy, RPO/RTO, or production release.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runtimeConfig } from "./runtime-config";
import { checkProductionAdmission, isProductionConfig, parseProductionSettings } from "./production-config";
import { connectPostgres, connectProductionPostgres, embedded } from "./database";
import { server } from "./server";
import { start } from "./start";

const env = {
  NODE_ENV: "production",
  LIFE_MODE: "secure-production",
  LIFE_BIND_HOST: "172.29.40.2",
  LIFE_PORT: "8080",
  LIFE_PG_HOST: "172.29.41.2",
  LIFE_PG_PORT: "5432",
  LIFE_PG_USER: "life_prod_app",
  LIFE_PG_DATABASE: "life_prod",
  LIFE_PG_PASSWORD_FILE: "/run/secrets/app",
  LIFE_MCP_ENABLED: "false",
  LIFE_WEB_ORIGIN: "https://life.example.test",
  LIFE_TRUSTED_PROXY: "172.29.40.3",
  LIFE_PROXY_SECRET_FILE: "/run/secrets/proof",
  LIFE_RELEASE_FILE: "/run/secrets/release",
  LIFE_REVISION: "a".repeat(40),
  LIFE_DEPLOYMENT_ID: "b".repeat(32),
};

test("production admission is explicit, exact and topology/role restricted", () => {
  const valid = parseProductionSettings(env, "serve");
  assert.equal(valid.admission.database, "life_prod");
  assert.equal(valid.admission.origin, env.LIFE_WEB_ORIGIN);
  assert.equal(valid.role, "life_prod_app");
  for (const key of Object.keys(env))
    assert.throws(() => parseProductionSettings({ ...env, [key]: undefined }, "serve"));
  assert.throws(() => parseProductionSettings(env));
  for (const bad of [
    { NODE_ENV: "test" }, { LIFE_MODE: "server" }, { LIFE_MODE: "secure-staging" },
    { LIFE_BIND_HOST: "0.0.0.0" }, { LIFE_BIND_HOST: "127.0.0.1" },
    { LIFE_BIND_HOST: "8.8.8.8" }, { LIFE_BIND_HOST: "172.29.40.1" },
    { LIFE_TRUSTED_PROXY: "*" }, { LIFE_TRUSTED_PROXY: "172.29.40.0/24" },
    { LIFE_TRUSTED_PROXY: env.LIFE_BIND_HOST }, { LIFE_TRUSTED_PROXY: "172.29.42.2" },
    { LIFE_PG_HOST: "10.0.0.1" }, { LIFE_PG_HOST: "127.0.0.1" },
    { LIFE_PG_HOST: "172.29.40.4" }, { LIFE_PG_HOST: "db" },
    { LIFE_PG_DATABASE: "life_stage" }, { LIFE_PG_DATABASE: "finance" },
    { LIFE_PG_USER: "life_prod_admin" }, { LIFE_PG_USER: "life_app" },
    { LIFE_WEB_ORIGIN: "http://life.example.test" }, { LIFE_WEB_ORIGIN: "https://localhost" },
    { LIFE_WEB_ORIGIN: "https://127.0.0.1" }, { LIFE_WEB_ORIGIN: "https://life.example.test:8443" },
    { LIFE_WEB_ORIGIN: "https://life.example.test/" }, { LIFE_WEB_ORIGIN: "https://*.example.test" },
    { LIFE_WEB_ORIGIN: "https://life.example.test@evil.example.test" },
    { LIFE_WEB_ORIGIN: "https://-life.example.test" }, { LIFE_PORT: "9090" },
    { LIFE_PG_PORT: "5433" }, { LIFE_MCP_ENABLED: "true" },
    { LIFE_PG_PASSWORD: "synthetic" }, { LIFE_PG_PASSWORD_FILE: "relative" },
    { LIFE_PROXY_SECRET_FILE: env.LIFE_PG_PASSWORD_FILE },
    { LIFE_RELEASE_FILE: env.LIFE_PG_PASSWORD_FILE }, { LIFE_REVISION: "latest" },
    { LIFE_DEPLOYMENT_ID: "unexpected" },
  ])
    assert.throws(() => parseProductionSettings({ ...env, ...bad }, "serve"));
  for (const [command, role] of [
    ["migrate", "life_prod_migrator"], ["check-schema", "life_prod_app"], ["admin", "life_prod_issuer"],
  ] as const) {
    const job = { ...env, LIFE_PG_USER: role, LIFE_PROXY_SECRET_FILE: undefined };
    assert.equal(parseProductionSettings(job, command).role, role);
    assert.throws(() => parseProductionSettings({ ...job, LIFE_PROXY_SECRET_FILE: "/run/secrets/proof" }, command));
    assert.throws(() => parseProductionSettings({ ...job, LIFE_PG_USER: "life_prod_admin" }, command));
  }
  assert.doesNotThrow(() => checkProductionAdmission(JSON.stringify(valid.admission), valid.admission));
  for (const key of Object.keys(valid.admission)) {
    assert.throws(() => checkProductionAdmission(JSON.stringify({ ...valid.admission, [key]: "different" }), valid.admission));
    assert.throws(() => checkProductionAdmission(JSON.stringify({ ...valid.admission, [key]: undefined }), valid.admission));
  }
  assert.throws(() => checkProductionAdmission(JSON.stringify({ ...valid.admission, extra: true }), valid.admission));
  assert.equal(isProductionConfig(valid), false);
});

test("production is closed with missing admission, writable files or a forged config", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "life-prod-denied-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const release = join(dir, "release");
  const e = { ...env, LIFE_RELEASE_FILE: release };
  await assert.rejects(runtimeConfig(e, "serve"));
  await writeFile(release, JSON.stringify(parseProductionSettings(e, "serve").admission));
  await chmod(release, 0o644);
  await assert.rejects(runtimeConfig(e, "serve"), /Protected production file required/);
  const old = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const db = embedded();
  try {
    await assert.rejects(server(db), /Validated secure production preview required/);
    await assert.rejects(server(db, { origin: env.LIFE_WEB_ORIGIN, peer: env.LIFE_TRUSTED_PROXY, proof: "x".repeat(43) }));
    assert.throws(() => connectPostgres({ host: "127.0.0.1", port: 5432, database: "life_prod", user: "life_prod_app", password: "synthetic" }));
    // A caller cannot fabricate the runtime-config brand.
    await assert.rejects(connectProductionPostgres({ kind: "production" } as never));
    await assert.rejects(start(8080, db, { host: env.LIFE_BIND_HOST, root: dir }));
  } finally {
    if (old === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = old;
    await db.close();
  }
});

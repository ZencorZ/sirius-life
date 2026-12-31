import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { runtimeConfig } from "./runtime-config";
import { embedded } from "./database";
import { server } from "./server";
import { migrate } from "./migrations";
import { mkdtemp, mkdir, writeFile, unlink, rmdir, rm } from "node:fs/promises";
import { registerStaticFiles } from "./start";
import { secret } from "./tokens";
import { tmpdir } from "node:os";

test("server settings reject production, external hosts, implicit modes and missing credentials", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "life-runtime-"));
  const file = resolve(dir, "credential");
  await writeFile(file, "synthetic\n");
  t.after(async () => {
    await unlink(file);
    await rmdir(dir);
  });
  const env = {
    NODE_ENV: "test",
    LIFE_MODE: "server",
    LIFE_BIND_HOST: "127.0.0.1",
    LIFE_PORT: "49001",
    LIFE_PG_HOST: "127.0.0.1",
    LIFE_PG_PORT: "49002",
    LIFE_PG_USER: "life",
    LIFE_PG_DATABASE: "life",
    LIFE_PG_PASSWORD_FILE: file,
    LIFE_MCP_ENABLED: "false",
  };
  const config = await runtimeConfig(env);
  assert.equal(config.port, 49001);
  assert.equal(config.pg.password, "synthetic");
  for (const key of Object.keys(env))
    await assert.rejects(runtimeConfig({ ...env, [key]: undefined }));
  for (const bad of [
    { NODE_ENV: "production" },
    { LIFE_MODE: "local" },
    { LIFE_BIND_HOST: "0.0.0.0" },
    { LIFE_PG_HOST: "remote" },
    { LIFE_PG_PASSWORD: "conflict" },
    { LIFE_PORT: "0" },
    { LIFE_PG_PORT: "65536" },
    { LIFE_MCP_ENABLED: "true" },
  ]) {
    await assert.rejects(runtimeConfig({ ...env, ...bad }));
  }
  const proof = resolve(dir, "proof");
  await writeFile(proof, (await import("./tokens")).secret());
  const secure = {
    ...env,
    LIFE_MODE: "secure-staging",
    LIFE_WEB_ORIGIN: "https://life.example.test",
    LIFE_TRUSTED_PROXY: "127.0.0.1",
    LIFE_PROXY_SECRET_FILE: proof,
  };
  try {
    assert.equal(
      (await runtimeConfig(secure)).proxy?.origin,
      secure.LIFE_WEB_ORIGIN,
    );
    for (const bad of [
      { LIFE_WEB_ORIGIN: "http://life.example.test" },
      { LIFE_WEB_ORIGIN: "https://life.example.test/path" },
      { LIFE_TRUSTED_PROXY: "*" },
      { LIFE_PROXY_SECRET_FILE: file },
      { LIFE_MCP_ENABLED: "true" },
      { NODE_ENV: "production" },
    ])
      await assert.rejects(runtimeConfig({ ...secure, ...bad }));
  } finally {
    await unlink(proof);
  }
  await writeFile(file, "\n");
  await assert.rejects(runtimeConfig(env));
});
test("liveness survives schema drift, readiness fails closed without repairing or leaking", async (t) => {
  const db = embedded();
  await migrate(db);
  const app = await server(db);
  t.after(() => app.close());
  const get = async (path: string, status: number, host = "127.0.0.1") => {
    const r = await app.inject({
      method: "GET",
      url: "/health/" + path,
      headers: { host },
    });
    assert.equal(r.statusCode, status);
    assert.equal(r.body, "");
  };
  await get("live", 204);
  await get("ready", 204);
  await get("ready", 403, "untrusted.invalid");
  await db.query("UPDATE schema_migrations SET digest='unexpected'");
  await get("ready", 503);
  await get("live", 204);
  await assert.rejects(migrate(db, true), /history mismatch/);
});

test("secure static HTML and assets preserve the server no-store policy", async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), "life-static-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(resolve(root, "assets"));
  await writeFile(resolve(root, "index.html"), "<!doctype html><title>Synthetic</title>");
  await writeFile(resolve(root, "assets/app.js"), "export const synthetic = true;");
  const proof = secret();
  const proxy = { origin: "https://life.example.test", peer: "127.0.0.1", proof };
  const db = embedded();
  await migrate(db);
  const app = await server(db, proxy);
  t.after(() => app.close());
  await registerStaticFiles(app, root);
  const headers = {
    host: "life.example.test",
    "x-forwarded-proto": "https",
    "x-forwarded-for": "192.0.2.1",
    "x-life-proxy": proof,
  };
  const get = async (url: string, method: "GET" | "HEAD" = "GET", extra: Record<string, string> = {}) => {
    const response = await app.inject({ method, url, remoteAddress: proxy.peer, headers: { ...headers, ...extra } });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["content-security-policy"], "frame-ancestors 'none'");
    return response;
  };
  const html = await get("/");
  assert.equal(html.statusCode, 200);
  assert.match(html.body, /Synthetic/);
  const asset = await get("/assets/app.js");
  assert.equal(asset.statusCode, 200);
  assert.match(asset.body, /synthetic/);
  assert.equal((await get("/", "HEAD")).statusCode, 200);
  assert.ok(html.headers.etag);
  assert.equal((await get("/", "GET", { "if-none-match": String(html.headers.etag) })).statusCode, 304);
  assert.equal((await get("/", "GET", { host: "wrong.example.test" })).statusCode, 403);
});

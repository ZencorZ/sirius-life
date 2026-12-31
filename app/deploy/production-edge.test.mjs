import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalClientIP, edgeHeaders, edgeSettings } from "./production-edge.mjs";
const env = {
  NODE_ENV: "production", LIFE_EDGE_MODE: "private-production",
  LIFE_EDGE_BIND: "172.29.42.2", LIFE_EDGE_CADDY_PEER: "172.29.42.3",
  LIFE_EDGE_WEB_PEER: "172.29.40.3", LIFE_EDGE_WEB: "172.29.40.2",
  LIFE_WEB_ORIGIN: "https://life.example.test", LIFE_PROXY_SECRET_FILE: "/run/secrets/proof",
};
const config = edgeSettings(env);
const base = {
  rawHeaders: ["Host", "life.example.test", "X-Forwarded-Proto", "https",
    "X-Forwarded-For", "192.0.2.1"],
  remoteAddress: env.LIFE_EDGE_CADDY_PEER, method: "GET", url: "/",
};
test("edge settings deny external or shared network and implicit profiles", () => {
  for (const key of Object.keys(env)) assert.throws(() => edgeSettings({ ...env, [key]: undefined }));
  for (const bad of [
    { LIFE_EDGE_BIND: "0.0.0.0" }, { LIFE_EDGE_CADDY_PEER: "*" },
    { LIFE_EDGE_WEB: "127.0.0.1" }, { LIFE_EDGE_WEB_PEER: env.LIFE_EDGE_BIND },
    { LIFE_WEB_ORIGIN: "http://life.example.test" }, { LIFE_WEB_ORIGIN: "https://example.test:8080" },
    { LIFE_WEB_ORIGIN: "https://127.0.0.1" }, { LIFE_PROXY_SECRET_FILE: "/elsewhere/proof" },
  ]) assert.throws(() => edgeSettings({ ...env, ...bad }));
});
test("private edge permits only exact Caddy peer and public application routes", () => {
  for (const url of ["/", "/assets/index-AB12.js", "/api/tasks", "/api/inbox?archived=true", "/api/auth/csrf"])
    assert.ok(edgeHeaders({ ...base, url }, config));
  for (const url of ["https://life.example.test/", "//life.example.test/", "/health/ready", "/api/access",
    "/mcp", "/admin", "/api/admin", "/runtime.mjs", "/assets/../health/ready", "/%68ealth/ready",
    "/api/tasks#foo", "/api\\tasks"])
    assert.equal(edgeHeaders({ ...base, url }, config), undefined);
  assert.equal(edgeHeaders({ ...base, remoteAddress: "127.0.0.1" }, config), undefined);
  assert.equal(edgeHeaders({ ...base, remoteAddress: env.LIFE_EDGE_WEB_PEER }, config), undefined);
  for (const header of [
    ["Host", "other.example.test"], ["Origin", "https://other.example.test"],
    ["X-Real-IP", "192.0.2.2"], ["Forwarded", "proto=https"],
    ["X-Life-Proxy", "synthetic"], ["X-Forwarded-Host", "life.example.test"],
    ["X-Forwarded-For", "192.0.2.2"], ["X-Forwarded-Proto", "http"],
    ["Content-Length", "32769"], ["Content-Length", "1", "Transfer-Encoding", "chunked"],
    ["Cookie", "a=1", "Cookie", "a=2"], ["Cookie", "__Host-life=a; __Host-life=b"], ["X-CSRF-Token", "a", "X-CSRF-Token", "b"],
    ["X-Session-Id", "a", "X-Session-Id", "b"], ["Idempotency-Key", "a", "Idempotency-Key", "b"],
  ]) assert.equal(edgeHeaders({ ...base, rawHeaders: [...base.rawHeaders, ...header] }, config), undefined);
  const post = { ...base, method: "POST", url: "/api/tasks" };
  assert.equal(edgeHeaders(post, config), undefined);
  const accepted = edgeHeaders({ ...post, rawHeaders: [...base.rawHeaders, "Origin", env.LIFE_WEB_ORIGIN,
    "Content-Type", "application/json", "Content-Length", "32768", "Cookie", "synthetic=1",
    "X-CSRF-Token", "synthetic", "X-Session-Id", "synthetic", "Idempotency-Key", "synthetic"] }, config);
  assert.equal(accepted["content-length"], undefined);
  assert.equal(accepted["x-csrf-token"], "synthetic");
  assert.equal(accepted["x-forwarded-for"], "192.0.2.1");
});
test("client IP must be a canonical singleton from the exact trusted peer", () => {
  assert.equal(canonicalClientIP("192.0.2.1"), "192.0.2.1");
  assert.equal(canonicalClientIP("2001:0db8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(canonicalClientIP("::ffff:192.0.2.1"), "192.0.2.1");
  for (const ip of ["192.0.2.1,192.0.2.2", "fe80::1%eth0", "127.000.000.001", "127.0.0.1:42", ""])
    assert.equal(canonicalClientIP(ip), undefined);
});

test("production edge image includes only its reviewed runtime script in the deny-all Docker context", () => {
  const ignore = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8").split(/\r?\n/);
  const dock = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
  assert.equal(ignore[0], "**");
  assert.deepEqual(ignore.filter((line) => line.startsWith("!deploy/")),
    ["!deploy/proxy.mjs", "!deploy/probe.mjs", "!deploy/browser.mjs", "!deploy/production-edge.mjs"]);
  assert.match(dock, /FROM base AS production-edge\s+COPY deploy\/production-edge[.]mjs [.]\//);
  assert.ok(!ignore.includes("!deploy/production-edge.test.mjs"));
  assert.ok(!ignore.includes("!deploy/**"));
});

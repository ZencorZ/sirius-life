// Validate the resolved Compose model without requiring a Docker daemon.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const model = JSON.parse(readFileSync(0, "utf8"));
const { services } = model;
assert.equal(model.name, "sirius-life-staging");
assert.deepEqual(Object.keys(services).sort(), [
  "browser",
  "check",
  "db",
  "delivery",
  "migrate",
  "proxy",
  "web",
]);
assert.equal(model.networks.private.internal, true);
assert.deepEqual(Object.keys(model.networks), ["private"]);
assert.deepEqual(Object.keys(model.volumes), ["pgdata"]);
for (const [name, service] of Object.entries(services)) {
  assert.equal(service.build, undefined, name);
  assert.equal(service.ports?.length ?? 0, 0, name);
  assert.ok(!service.privileged && !service.cap_add && !service.devices, name);
  assert.ok(service.read_only && service.cap_drop.includes("ALL"), name);
  assert.ok(service.security_opt.includes("no-new-privileges:true"), name);
  assert.ok(
    +service.cpus > 0 && +service.mem_limit > 0 && service.pids_limit > 0,
    name,
  );
  assert.ok(
    service.logging.options["max-file"] && service.logging.options["max-size"],
    name,
  );
  assert.deepEqual(service.profiles, [
    ["browser", "check", "delivery", "migrate"].includes(name)
      ? "jobs"
      : "staging",
  ]);
  const secrets = service.secrets.map((s) => s.source).sort();
  if (name === "db") {
    assert.deepEqual(secrets, ["admin", "app", "issuer", "migrator"]);
    assert.equal(service.user, "999:999");
    assert.deepEqual(Object.keys(service.networks), ["private"]);
    assert.ok(service.command.includes("listen_addresses=127.0.0.1"));
    assert.match(service.image, /@sha256:[0-9a-f]{64}$/);
    assert.ok(service.healthcheck.test.length);
    assert.equal(service.volumes.length, 2);
    assert.ok(
      service.volumes.some(
        (v) => v.source === "pgdata" && v.target === "/var/lib/postgresql",
      ),
    );
    assert.ok(
      service.volumes.some(
        (v) =>
          v.type === "bind" &&
          v.read_only &&
          v.target === "/docker-entrypoint-initdb.d/10-life.sql",
      ),
    );
    continue;
  }
  if (name === "delivery") {
    assert.equal(service.volumes.length, 1);
    assert.equal(service.volumes[0].target, "/delivery");
    assert.equal(service.environment.LIFE_DELIVERY_DIR, "/delivery");
  } else assert.ok(!service.volumes?.length);
  assert.equal(service.network_mode, "service:db");
  assert.equal(service.depends_on.db.condition, "service_healthy");
  assert.equal(service.user, "1000:1000");
  if (name === "browser") {
    assert.deepEqual(secrets, ["certificate"]);
    assert.deepEqual(service.environment, { HOME: "/tmp", NODE_ENV: "test" });
    assert.equal(+service.cpus, 0.5);
    assert.equal(+service.mem_limit, 536870912);
    assert.deepEqual(service.entrypoint, ["node", "deploy/browser.mjs"]);
    continue;
  }
  if (name === "proxy") {
    assert.deepEqual(secrets, ["certificate", "proof", "tls_key"]);
    assert.deepEqual(service.entrypoint, ["node", "proxy.mjs"]);
    assert.ok(service.healthcheck.test.length);
    continue;
  }
  const secure = ["delivery", "web"].includes(name);
  const role =
    name === "delivery" ? "issuer" : name === "migrate" ? "migrator" : "app";
  assert.deepEqual(secrets, secure ? [role, "proof"] : [role]);
  const env = service.environment;
  assert.equal(env.LIFE_PG_USER, "life_" + role);
  assert.equal(env.LIFE_PG_PASSWORD_FILE, "/run/secrets/" + role);
  assert.equal(env.LIFE_PG_PASSWORD, undefined);
  assert.equal(env.LIFE_MCP_ENABLED, "false");
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.LIFE_MODE, secure ? "secure-staging" : "server");
  if (secure) {
    assert.equal(env.LIFE_PROXY_SECRET_FILE, "/run/secrets/proof");
    assert.equal(env.LIFE_WEB_ORIGIN, "https://localhost:8443");
    assert.equal(env.LIFE_TRUSTED_PROXY, "127.0.0.1");
  }
  assert.equal(env.LIFE_BIND_HOST, "127.0.0.1");
  assert.equal(env.LIFE_PG_HOST, "127.0.0.1");
}
assert.deepEqual(services.migrate.command, ["migrate"]);
assert.deepEqual(services.check.command, ["check-schema"]);
assert.ok(services.web.healthcheck.test.length);
console.log("Staging Compose isolation checks passed");

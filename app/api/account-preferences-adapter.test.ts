import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import Fastify from "fastify";
import { embedded } from "./database";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { server } from "./server";
import { client } from "./accounts";
import { issue, secret } from "./tokens";
import { AccountPreferencesService, devPreferenceModules, preferenceScopes } from "./account-preferences-service";
import { preferenceRoutes } from "./account-preferences-routes";
import { registerPreferences } from "./account-preferences-tools";
import type { Actor } from "./task-service";

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test("Account preferences " + mode + ": authenticated REST and scoped MCP SDK", async (t) => {
    const f = mode === "postgres" ? await fixture() : undefined;
    const db = f?.open() ?? embedded();
    await migrate(db);
    const codeA = await issue(db, "preferences_a"), codeB = await issue(db, "preferences_b");
    const app = await server(db);
    t.after(async () => { await app.close(); await f?.drop(); });
    const signup = async (login: string, token: string) => {
      const c = client(app);
      await c.call("auth/csrf");
      assert.equal((await c.call("auth/register", { login, password: secret(), token })).statusCode, 204);
      await c.call("auth/csrf");
      const me = (await c.call("auth/me")).json();
      return { c, owner: me.id as string };
    };
    const a = await signup("preferences_a", codeA), b = await signup("preferences_b", codeB);
    const route = "account-preferences";
    const anonymous = client(app);
    await anonymous.call("auth/csrf");
    const patch = { action: "patch" as const, key: key(), version: 1, changes: { module_visibility: { tasks: false } } };
    assert.equal((await anonymous.call(route)).statusCode, 401);
    assert.equal((await anonymous.call(route, patch)).statusCode, 401);
    assert.equal((await a.c.call(route, patch, { "x-csrf-token": "" })).statusCode, 403);
    assert.equal((await a.c.call(route, patch, { origin: "https://example.invalid" })).statusCode, 403);
    assert.equal((await a.c.call(route, patch, { "x-session-id": key() })).statusCode, 401);
    assert.equal((await a.c.call(route, { ...patch, owner_id: b.owner })).statusCode, 400);
    assert.equal((await a.c.call(route, { ...patch, changes: { available_modules: ["finance"] } })).statusCode, 400);
    const initial = await a.c.call(route);
    assert.equal(initial.statusCode, 200);
    assert.equal(initial.headers["cache-control"], "no-store");
    const first = initial.json();
    assert.equal(first.preferences.version, 1);
    assert.deepEqual(first.available_modules, ["tasks", "journal"]);
    assert.equal(first.navigation.modules.finance, "unavailable");
    assert.equal((await db.query("SELECT owner_id FROM account_preferences")).rows.length, 0);
    const unavailable = await a.c.call(route, { ...patch, changes: { module_visibility: { finance: true } } });
    assert.equal(unavailable.statusCode, 409);
    assert.deepEqual(unavailable.json(), { status: "unavailable_module" });
    assert.equal((await db.query("SELECT owner_id FROM account_preferences")).rows.length, 0);

    const makeActor = async (owner: string, permissions: string[]) => {
      const grant = key();
      await db.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',$3,now()+interval '1 hour',$4)",
        [grant, owner, permissions, "synthetic-" + grant],
      );
      return { owner, grant, client: "synthetic", permissions };
    };
    const actor = await makeActor(a.owner, [...preferenceScopes]);
    const unrelated = await makeActor(a.owner, ["tasks:read", "tasks:write"]);
    const readActor = await makeActor(a.owner, [preferenceScopes[0]]);
    const writeActor = await makeActor(a.owner, [preferenceScopes[1]]);
    const otherActor = await makeActor(b.owner, [...preferenceScopes]);
    const connect = async (actor: Actor) => {
      const mcp = new McpServer({ name: "preferences-test", version: "0.1.0" });
      const sdk = new Client({ name: "preferences-client", version: "0.1.0" });
      registerPreferences(mcp, actor, new AccountPreferencesService(db, devPreferenceModules));
      const [c, s] = InMemoryTransport.createLinkedPair();
      await mcp.connect(s);
      await sdk.connect(c);
      t.after(async () => { await sdk.close(); await mcp.close(); });
      return sdk;
    };
    const sdk = await connect(actor), readOnly = await connect(readActor),
      writeOnly = await connect(writeActor), other = await connect(otherActor);
    const forged = await connect({ ...unrelated, permissions: [...preferenceScopes] });
    const offered = async (sdk: Client) => (await sdk.listTools()).tools.map(x => x.name).sort();
    assert.deepEqual(await offered(sdk), ["preferences_get", "preferences_patch"]);
    assert.deepEqual(await offered(readOnly), ["preferences_get"]);
    assert.deepEqual(await offered(writeOnly), ["preferences_patch"]);
    assert.deepEqual(await offered(await connect(unrelated)), []);
    const get = (s: Client) => s.callTool({ name: "preferences_get", arguments: {} });
    const change = async (s: Client, args: Record<string, unknown>) => {
      const result = await s.callTool({ name: "preferences_patch", arguments: args });
      return { ...result, structuredContent: result.structuredContent as Record<string, unknown> | undefined };
    };
    assert.deepEqual((await get(sdk)).structuredContent, first);
    assert.equal((await get(forged)).isError, true);
    const { action, ...args } = patch;
    assert.equal((await change(forged, args)).isError, true);
    assert.equal((await change(sdk, { ...args, owner_id: b.owner })).isError, true);
    for (const raw of ['{"tasks":false,"__proto__":false}', '{"tasks":false,"__proto__":{"bad":1}}']) {
      const bad = JSON.parse(raw);
      assert.equal(Object.hasOwn(bad, "__proto__"), true);
      assert.equal((await a.c.call(route, { ...patch, changes: { module_visibility: bad } })).statusCode, 400);
      assert.equal((await change(sdk, { ...args, changes: { module_visibility: bad } })).isError, true);
    }
    assert.equal((await change(sdk, { ...args, changes: { module_visibility: { finance: true } } })).isError, true);
    assert.equal((await change(sdk, { ...args, changes: { module_visibility: { tasks: "false" } } })).isError, true);
    assert.equal((await change(sdk, { ...args, changes: { group_order: Array(5).fill("planning") } })).isError, true);
    assert.equal((await db.query("SELECT owner_id FROM account_preferences")).rows.length, 0);
    const created = await change(sdk, args);
    assert.notEqual(created.isError, true);
    const changed = created.structuredContent;
    assert.equal(changed?.status, "changed");
    assert.deepEqual((await a.c.call(route, patch)).json(), changed);
    assert.deepEqual((await change(sdk, args)).structuredContent, changed);
    assert.equal((await a.c.call(route, { ...patch, changes: { module_visibility: { journal: false } } })).statusCode, 409);
    const stale = await a.c.call(route, { ...patch, key: key() });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().status, "stale");
    assert.equal(stale.json().preferences.version, 2);
    assert.equal((await change(sdk, { ...args, key: key() })).isError, true);
    const currentA = (await a.c.call(route)).json();
    assert.equal(currentA.navigation.modules.tasks, "hidden");
    assert.equal((await b.c.call(route)).json().navigation.modules.tasks, "visible");
    assert.deepEqual((await get(other)).structuredContent, (await b.c.call(route)).json());
    // Same exact owner/key can be reused by an independent owner.
    assert.equal((await change(other, args)).structuredContent?.status, "changed");

    // Presentation-specific search never queries hidden source, while the
    // legacy and MCP search semantics remain separate (hide is not revoke).
    assert.equal((await a.c.call("tasks", { action: "create", title: "Synthetic searchable", show_on_calendar: true, day: "2026-01-01" }, { "idempotency-key": key() })).statusCode, 200);
    const search = { section: "tasks", query: "Synthetic searchable" };
    const legacy = await a.c.call("search", search);
    assert.equal(legacy.statusCode, 200);
    assert.equal(legacy.json().items.length, 1);
    const filtered = await a.c.call(route + "/search", search);
    assert.equal(filtered.statusCode, 200);
    assert.deepEqual(filtered.json(), { preferences_version: 2, page: { items: [], more: false } });
    assert.equal((await anonymous.call(route + "/search", search)).statusCode, 401);
    assert.equal((await a.c.call(route + "/search", search, { "x-csrf-token": "" })).statusCode, 403);
    // Two simultaneous cross-adapter writes with same expected version:
    // exactly one changes, the other is stale; no duplicate revisions.
    const writes = [
      { key: key(), version: 2, changes: { module_visibility: { tasks: true } } },
      { key: key(), version: 2, changes: { module_visibility: { journal: false } } },
    ];
    const [rest, mcp] = await Promise.all([a.c.call(route, { action, ...writes[0] }), change(writeOnly, writes[1])]);
    assert.equal(Number(rest.statusCode === 200) + Number(!!mcp.structuredContent), 1);
    const fresh = (await a.c.call(route)).json();
    assert.equal(fresh.preferences.version, 3);

    // Every actual MCP invocation revalidates the live grant, not discovery
    // or a stale token's claims; replay cannot bypass revoke/expiry/scope.
    await db.query("UPDATE mcp_grants SET revoked=now() WHERE id=$1", [actor.grant]);
    assert.equal((await get(sdk)).isError, true);
    assert.equal((await change(sdk, args)).isError, true);
    await db.query("UPDATE mcp_grants SET expires=now()-interval '1 second' WHERE id=$1", [readActor.grant]);
    assert.equal((await get(readOnly)).isError, true);
    await db.query("UPDATE mcp_grants SET scopes=ARRAY['preferences:read'] WHERE id=$1", [writeActor.grant]);
    assert.equal((await change(writeOnly, { ...args, key: key(), version: 3 })).isError, true);
    const mismatch = await connect({ ...otherActor, owner: a.owner });
    assert.equal((await get(mismatch)).isError, true);
    assert.deepEqual((await a.c.call(route)).json(), fresh);
    assert.equal((await db.query("SELECT owner_id FROM account_preferences")).rows.length, 2);
    assert.equal((await db.query("SELECT owner_id FROM receipts WHERE owner_id=$1 AND key=$2", [a.owner, patch.key])).rows.length, 1);
    const audit = (await db.query<{ action: string; outcome: string }>("SELECT action,outcome FROM mcp_audit WHERE grant_id=$1", [actor.grant])).rows;
    assert.ok(audit.some(x => x.action === "preferences_get" && x.outcome === "ok"));
    assert.ok(audit.some(x => x.action === "preferences_patch" && x.outcome === "changed"));
    assert.ok(audit.some(x => x.action === "preferences_patch" && x.outcome === "stale"));
  });
}

test("Production does not register preference routes or tools", async () => {
  const prior = process.env.NODE_ENV;
  const app = Fastify();
  const mcp = new McpServer({ name: "production-denial", version: "0.1.0" });
  const sdk = new Client({ name: "test", version: "0.1.0" });
  const db = embedded();
  try {
    process.env.NODE_ENV = "production";
    const service = new AccountPreferencesService(db, devPreferenceModules);
    preferenceRoutes(app, db);
    registerPreferences(mcp, { owner: key(), client: "synthetic", grant: key(), permissions: [...preferenceScopes] }, service);
    assert.equal((await app.inject({ url: "/api/account-preferences" })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/account-preferences/search", payload: {} })).statusCode, 404);
    const [c,s] = InMemoryTransport.createLinkedPair();
    await mcp.connect(s);
    await sdk.connect(c);
    // An MCP server with zero registered tools may omit its tools capability.
    assert.equal(sdk.getServerCapabilities()?.tools, undefined);
    assert.equal(await service.mcpRead({ owner: key(), client: "synthetic", grant: key(), permissions: [...preferenceScopes] }), 403);
  } finally {
    if (prior === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prior;
    await sdk.close(); await mcp.close(); await app.close(); await db.close();
  }
});

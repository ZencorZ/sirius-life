import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { embedded } from "./database";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { server } from "./server";
import { client } from "./accounts";
import { issue, secret } from "./tokens";
import { RecurringTaskService } from "./recurring-task-service";
import { registerRecurringTasks } from "./recurring-task-tools";
import type { Actor } from "./task-service";
import {
  recurringTaskCreated,
  recurringTaskOccurrence,
  recurringTaskOccurrencePage,
} from "@life/contracts";

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Recurring tasks " +
      mode +
      ": authenticated REST and MCP SDK share one service",
    async (t) => {
      const f = mode === "postgres" ? await fixture() : undefined;
      const db = f?.open() ?? embedded();
      await migrate(db);
      const codeA = await issue(db, "adapter_a"),
        codeB = await issue(db, "adapter_b");
      const app = await server(db);
      t.after(async () => {
        await app.close();
        await f?.drop();
      });
      const signup = async (login: string, token: string) => {
        const c = client(app);
        await c.call("auth/csrf");
        assert.equal(
          (await c.call("auth/register", { login, password: secret(), token }))
            .statusCode,
          204,
        );
        await c.call("auth/csrf");
        const me = (await c.call("auth/me")).json();
        return { c, owner: me.id as string };
      };
      const a = await signup("adapter_a", codeA),
        b = await signup("adapter_b", codeB);
      const input = {
        action: "create_series",
        key: key(),
        title: "Synthetic series",
        show_on_calendar: true,
        rule: { frequency: "daily", start_day: "2026-01-01" },
      };
      const anonymous = client(app);
      await anonymous.call("auth/csrf");
      assert.equal(
        (await anonymous.call("recurring-tasks", input)).statusCode,
        401,
      );
      assert.equal(
        (await a.c.call("recurring-tasks", input, { "x-csrf-token": "" }))
          .statusCode,
        403,
      );
      assert.equal(
        (await a.c.call("recurring-tasks", input, { "x-session-id": key() }))
          .statusCode,
        401,
      );
      assert.equal(
        (
          await a.c.call("recurring-tasks", input, {
            origin: "https://evil.invalid",
          })
        ).statusCode,
        403,
      );
      assert.equal(
        (await a.c.call("recurring-tasks", { ...input, owner_id: b.owner }))
          .statusCode,
        400,
      );
      const createdResponse = await a.c.call("recurring-tasks", input, {
        "x-dev-user": "B",
      });
      assert.equal(createdResponse.statusCode, 200);
      const created = recurringTaskCreated.parse(createdResponse.json());
      const read = {
        action: "list_occurrences",
        series_id: created.series_id,
        from_day: "2026-01-01",
        through_day: "2026-01-03",
      };
      assert.equal((await b.c.call("recurring-tasks", read)).statusCode, 404);
      assert.equal(
        recurringTaskOccurrencePage.parse(
          (await a.c.call("recurring-tasks", read)).json(),
        ).occurrences.length,
        3,
      );
      const grant = "adapter-recurring-grant";
      await db.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',ARRAY['tasks:read','tasks:write'],now()+interval '1 hour','adapter-synthetic-hash')",
        [grant, a.owner],
      );
      const actor: Actor = {
        owner: a.owner,
        client: "synthetic",
        grant,
        permissions: ["tasks:read", "tasks:write"],
      };
      const connect = async (actor: Actor) => {
        const mcp = new McpServer({ name: "recurring-test", version: "0.1.0" });
        const sdk = new Client({ name: "recurring-client", version: "0.1.0" });
        registerRecurringTasks(mcp, actor, new RecurringTaskService(db));
        const [c, s] = InMemoryTransport.createLinkedPair();
        await mcp.connect(s);
        await sdk.connect(c);
        t.after(async () => {
          await sdk.close();
          await mcp.close();
        });
        return sdk;
      };
      const sdk = await connect(actor);
      assert.equal((await sdk.listTools()).tools.length, 13);
      const readOnly = await connect({ ...actor, permissions: ["tasks:read"] });
      const offered = (await readOnly.listTools()).tools;
      assert.equal(offered.length, 4);
      assert.ok(
        offered.every(
          (x) => x.name.includes("_list_") || x.name.includes("_get_"),
        ),
      );
      const mcpRead = await sdk.callTool({
        name: "tasks_recurring_list_occurrences",
        arguments: {
          series_id: created.series_id,
          from_day: "2026-01-01",
          through_day: "2026-01-03",
        },
      });
      assert.equal(
        recurringTaskOccurrencePage.parse(mcpRead.structuredContent).occurrences
          .length,
        3,
      );
      const change = {
        ...created,
        key: key(),
        original_day: "2026-01-02",
        occurrence_version: 0,
      };
      const mcpDone = await sdk.callTool({
        name: "tasks_recurring_complete_occurrence",
        arguments: change,
      });
      const completed = recurringTaskOccurrence.parse(
        mcpDone.structuredContent,
      );
      assert.ok(completed.completed_at);
      assert.equal(completed.occurrence_version, 1);
      const restReplay = await a.c.call("recurring-tasks", {
        ...change,
        action: "complete_occurrence",
      });
      assert.deepEqual(restReplay.json(), completed);
      const restEdit = await a.c.call("recurring-tasks", {
        ...created,
        key: key(),
        action: "edit_occurrence",
        original_day: "2026-01-03",
        occurrence_version: 0,
        display_day: "2026-01-05",
        title: "Moved via REST",
      });
      assert.equal(restEdit.statusCode, 200);
      const mcpMoved = await sdk.callTool({
        name: "tasks_recurring_list_owner_occurrences",
        arguments: {
          from_day: "2026-01-05",
          through_day: "2026-01-05",
          calendar_only: true,
        },
      });
      assert.ok(!mcpMoved.isError);
      const items = (
        mcpMoved.structuredContent as { occurrences: unknown[] }
      ).occurrences.map((x) => recurringTaskOccurrence.parse(x));
      assert.deepEqual(items.map((o) => o.original_day).sort(), [
        "2026-01-03",
        "2026-01-05",
      ]);
      await db.query("UPDATE mcp_grants SET revoked=now() WHERE id=$1", [
        grant,
      ]);
      const denied = await sdk.callTool({
        name: "tasks_recurring_complete_occurrence",
        arguments: change,
      });
      assert.equal(denied.isError, true);
      assert.equal(
        (
          await sdk.callTool({
            name: "tasks_recurring_get_series",
            arguments: { series_id: created.series_id },
          })
        ).isError,
        true,
      );
      assert.equal((await db.query("SELECT 1 FROM tasks")).rows.length, 0);
      assert.equal(
        (await db.query("SELECT 1 FROM completions")).rows.length,
        0,
      );
      assert.equal(
        (await db.query("SELECT 1 FROM journal_entries")).rows.length,
        0,
      );
    },
  );
}

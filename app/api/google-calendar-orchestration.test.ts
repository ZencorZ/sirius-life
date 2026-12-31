import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MemoryCalendarOutbox,
  runExport,
  runSync,
  LEASE_MS,
  type SyntheticProvider,
  type ProviderReply,
  type Connection,
} from "./google-calendar-orchestration";
import {
  calendarSourceKey,
  googleEventId,
  type SyncCursor,
} from "./google-calendar-contract";
type Target = Parameters<SyntheticProvider["observe"]>[0];
type Payload = Parameters<SyntheticProvider["insert"]>[1];
type Page = Extract<
  Awaited<ReturnType<SyntheticProvider["list"]>>,
  { kind: "ok" }
>["value"];
const ok = <T>(value: T): ProviderReply<T> => ({ kind: "ok", value });
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const owner = id(1),
  other = id(2),
  connection = id(3),
  second = id(4),
  mapping = id(5);
const plan = {
  source: { kind: "recurring_task", id: id(6), original_day: "2028-02-29" },
  export_enabled: true,
  show_on_calendar: true,
  summary: "Plan A",
  time: {
    kind: "all_day",
    start_day: "2028-02-29",
    end_day_exclusive: "2028-03-01",
  },
};
const sourceKey = calendarSourceKey(plan.source);
class FakeProvider implements SyntheticProvider {
  events = new Map<string, { payload: Payload; etag: string }>();
  selections = new Map<string, string>();
  calls: string[] = [];
  seq = 0;
  error: ProviderReply<never> | null = null;
  lostInsert = false;
  beforeObserve: (() => void) | null = null;
  beforeUpdate: (() => void) | null = null;
  pages: ProviderReply<Page>[] = [];
  listCursors: SyncCursor[] = [];
  bind(c: Connection) {
    this.selections.set(c.ownerId + ":" + c.connectionId, c.calendarId);
  }
  #allowed(t: Target) {
    return (
      this.selections.get(t.ownerId + ":" + t.connectionId) === t.calendarId
    );
  }
  key(t: Target) {
    return t.calendarId + ":" + t.eventId;
  }
  entry(t: Target, desired: Payload | null) {
    const row = this.events.get(this.key(t));
    const identity = { calendarId: t.calendarId, eventId: t.eventId };
    return row
      ? {
          kind: "present",
          ...identity,
          mappingId: row.payload.extendedProperties.private.siriusMapping,
          etag: row.etag,
          matchesDesired:
            JSON.stringify(row.payload) === JSON.stringify(desired),
        }
      : { kind: "missing", ...identity, calendarAccessConfirmed: true };
  }
  async observe(
    t: Target,
    desired: Payload | null,
  ): Promise<ProviderReply<unknown>> {
    this.calls.push("observe");
    if (!this.#allowed(t)) return { kind: "forbidden" };
    this.beforeObserve?.();
    if (this.error) {
      const err = this.error;
      this.error = null;
      return err;
    }
    return ok(this.entry(t, desired));
  }
  async insert(t: Target, payload: Payload): Promise<ProviderReply<unknown>> {
    this.calls.push("insert");
    if (!this.#allowed(t)) return { kind: "forbidden" };
    if (this.events.has(this.key(t))) return { kind: "exists" };
    this.events.set(this.key(t), {
      payload: structuredClone(payload),
      etag: "v" + ++this.seq,
    });
    if (this.lostInsert) {
      this.lostInsert = false;
      return { kind: "transient" };
    }
    return ok(this.entry(t, payload));
  }
  async update(
    t: Target,
    payload: Payload,
    etag: string,
  ): Promise<ProviderReply<unknown>> {
    this.calls.push("update");
    if (!this.#allowed(t)) return { kind: "forbidden" };
    this.beforeUpdate?.();
    if (this.events.get(this.key(t))?.etag !== etag)
      return { kind: "precondition" };
    this.events.set(this.key(t), {
      payload: structuredClone(payload),
      etag: "v" + ++this.seq,
    });
    return ok(this.entry(t, payload));
  }
  async delete(t: Target, etag: string) {
    this.calls.push("delete");
    if (!this.#allowed(t)) return { kind: "forbidden" as const };
    if (this.events.get(this.key(t))?.etag !== etag)
      return { kind: "precondition" as const };
    this.events.delete(this.key(t));
    return ok({
      deleted: true as const,
      calendarId: t.calendarId,
      eventId: t.eventId,
    });
  }
  async list(c: Connection, cursor: SyncCursor) {
    this.calls.push("list");
    this.listCursors.push(structuredClone(cursor));
    if (this.selections.get(c.ownerId + ":" + c.connectionId) !== c.calendarId)
      return { kind: "forbidden" as const };
    return this.pages.shift() ?? { kind: "transient" as const };
  }
}
function setup() {
  let now = 1000;
  const store = new MemoryCalendarOutbox(),
    provider = new FakeProvider();
  const c = store.connect({
    ownerId: owner,
    connectionId: connection,
    calendarId: "calendar-a",
    appCreated: true,
    consentExpiresAt: 1000000,
  });
  provider.bind(c);
  const target = {
    ownerId: owner,
    connectionId: connection,
    generation: 1,
    calendarId: c.calendarId,
    eventId: googleEventId(mapping),
  };
  return {
    store,
    provider,
    target,
    clock: () => now,
    advance: (ms: number) => (now += ms),
    set: (ms: number) => (now = ms),
    enqueue: (revision = 1, change: object = {}) =>
      store.enqueue(
        owner,
        connection,
        { ...plan, ...change },
        mapping,
        revision,
        now,
      ),
    run: () => runExport(store, provider, owner, connection, () => now),
    sync: () => runSync(store, provider, owner, connection, () => now),
    job: () => store.job(owner, connection, sourceKey)!,
  };
}
test("explicit opt-in, source dedup, insert timeout then observe stable event instead of second insert", async () => {
  const s = setup();
  assert.equal(s.enqueue(1, { export_enabled: false }), null);
  assert.throws(() => s.enqueue(1, { source: { kind: "habit", id: id(7) } }));
  assert.equal(await s.run(), "idle");
  assert.deepEqual(s.enqueue(), s.enqueue());
  assert.throws(() => s.enqueue(1, { summary: "revision changed" }));
  s.provider.lostInsert = true;
  assert.equal(await s.run(), "pending");
  assert.equal(s.provider.events.size, 1);
  assert.equal(await s.run(), "idle");
  s.advance(1000);
  assert.equal(await s.run(), "done");
  assert.deepEqual(s.provider.calls, ["observe", "insert", "observe"]);
  assert.equal(s.job().etag, "v1");
  assert.equal(s.provider.events.size, 1);
  assert.equal(await s.run(), "idle");
});
test("two owners isolated; explicit binding, no stealing a calendar or mapping", async () => {
  const s = setup(),
    { store, provider } = s;
  const c = store.connect({
    ownerId: other,
    connectionId: second,
    calendarId: "calendar-b",
    appCreated: true,
    consentExpiresAt: 1000000,
  });
  provider.bind(c);
  s.enqueue();
  assert.equal(
    await runExport(store, provider, other, connection, s.clock),
    "idle",
  );
  assert.equal(store.job(other, connection, sourceKey), undefined);
  assert.throws(() =>
    store.enqueue(other, connection, plan, id(7), 1, s.clock()),
  );
  assert.throws(() =>
    store.connect({
      ownerId: other,
      connectionId: id(9),
      calendarId: "calendar-a",
      appCreated: true,
      consentExpiresAt: 1000000,
    }),
  );
  assert.throws(() =>
    store.enqueue(other, second, plan, mapping, 1, s.clock()),
  );
  store.enqueue(other, second, plan, id(7), 1, s.clock());
  assert.equal(
    await runExport(store, provider, other, second, s.clock),
    "done",
  );
  assert.equal(await s.run(), "done");
  assert.equal(provider.events.size, 2);
  assert.equal(store.withdraw(other, second, "unknown", 2, s.clock()), null);
  assert.equal(store.disconnect(other, connection), false);
});
test("mapped update and explicit withdrawal conditional; foreign events retained; no implicit resurrection", async () => {
  const s = setup();
  s.enqueue();
  assert.equal(await s.run(), "done");
  const foreign = { ...s.target, eventId: googleEventId(id(8)) };
  const owned = s.provider.events.get(s.provider.key(s.target))!;
  s.provider.events.set(s.provider.key(foreign), {
    payload: { ...owned.payload, id: foreign.eventId },
    etag: "external",
  });
  s.enqueue(2, { summary: "New title" });
  assert.equal(await s.run(), "done");
  assert.equal(s.job().etag, "v2");
  assert.equal(
    s.provider.events.get(s.provider.key(s.target))?.payload.summary,
    "New title",
  );
  s.store.withdraw(owner, connection, sourceKey, 3, s.clock());
  assert.equal(await s.run(), "done");
  assert.equal(s.provider.events.size, 1);
  assert.ok(s.provider.events.has(s.provider.key(foreign)));
  assert.throws(() => s.enqueue(4));
});
test("external edit, external deletion and lost access never overwrite or recreate", async () => {
  for (const kind of ["edit", "delete", "ambiguous"]) {
    const s = setup();
    s.enqueue();
    await s.run();
    s.enqueue(2, { summary: "New title" });
    if (kind === "edit")
      s.provider.events.get(s.provider.key(s.target))!.etag = "external";
    if (kind === "delete") s.provider.events.delete(s.provider.key(s.target));
    if (kind === "ambiguous")
      s.provider.observe = async () =>
        ok({
          kind: "unavailable",
          calendarId: s.target.calendarId,
          eventId: s.target.eventId,
          reason: "ambiguous_not_found",
        });
    assert.equal(await s.run(), "conflict");
    assert.equal(s.job().state, "conflict");
    assert.equal(s.provider.calls.filter((c) => c === "insert").length, 1);
    assert.ok(!s.provider.calls.includes("update"));
    assert.ok(!s.provider.calls.includes("delete"));
  }
});
test("ETag race after observation fails precondition without overwriting user edit", async () => {
  const s = setup();
  s.enqueue();
  await s.run();
  s.enqueue(2, { summary: "New title" });
  s.provider.beforeUpdate = () => {
    const row = s.provider.events.get(s.provider.key(s.target))!;
    row.etag = "external";
    row.payload.summary = "User edit";
  };
  assert.equal(await s.run(), "conflict");
  assert.equal(
    s.provider.events.get(s.provider.key(s.target))?.payload.summary,
    "User edit",
  );
});
test("revoked, denied, expired and disconnect during observe fence all writes", async () => {
  for (const error of ["unauthorized", "forbidden"] as const) {
    const s = setup();
    s.enqueue();
    s.provider.error = { kind: error };
    assert.equal(await s.run(), "stopped");
    assert.equal(await s.run(), "idle");
    assert.equal(s.store.connection(owner, connection)?.generation, 2);
    assert.equal(s.provider.events.size, 0);
  }
  const expired = setup();
  expired.enqueue();
  expired.set(1000000);
  assert.equal(await expired.run(), "idle");
  assert.deepEqual(expired.provider.calls, []);
  const s = setup();
  s.enqueue();
  s.provider.beforeObserve = () => {
    s.store.disconnect(owner, connection);
  };
  assert.equal(await s.run(), "stale");
  assert.equal(await s.run(), "idle");
  assert.deepEqual(s.provider.calls, ["observe"]);
  const live = setup();
  live.enqueue();
  await live.run();
  live.store.disconnect(owner, connection);
  assert.equal(await live.run(), "idle");
  assert.equal(await live.sync(), "idle");
  assert.equal(live.provider.events.size, 1);
});
test("lease expiry and clock rollback prevent stale write/ack; restart claim reads before write", async () => {
  const s = setup();
  s.enqueue();
  const claim = s.store.claim(owner, connection, s.clock())!;
  assert.equal(await s.run(), "idle");
  s.set(999);
  assert.equal(s.store.valid(claim, s.clock()), false);
  s.set(1000 + LEASE_MS);
  assert.equal(s.store.settle(claim, { state: "done" }, s.clock()), false);
  assert.equal(await s.run(), "done");
  assert.equal(s.provider.events.size, 1);
  const fresh = setup();
  fresh.enqueue();
  fresh.provider.beforeObserve = () => {
    fresh.advance(LEASE_MS);
  };
  assert.equal(await fresh.run(), "stale");
  assert.ok(!fresh.provider.calls.includes("insert"));
});
test("sync stages pages, full/incremental commit and 410 reset only remote cache", async () => {
  const s = setup();
  s.enqueue();
  await s.run();
  const observed = s.provider.entry(s.target, null);
  s.provider.pages.push(
    ok({
      result: { kind: "page", nextPageToken: "p2" },
      observations: [observed],
    }),
    ok({ result: { kind: "complete", nextSyncToken: "s1" }, observations: [] }),
    ok({
      result: { kind: "page", nextPageToken: "p3" },
      observations: [
        {
          kind: "cancelled",
          calendarId: s.target.calendarId,
          eventId: s.target.eventId,
        },
      ],
    }),
    ok({ result: { kind: "expired" }, observations: [] }),
  );
  assert.equal(await s.sync(), "applied");
  assert.equal(s.store.cache(owner, connection)?.committed.length, 0);
  assert.equal(s.store.cache(owner, connection)?.staged.length, 1);
  assert.equal(await s.sync(), "applied");
  assert.equal(s.store.cache(owner, connection)?.committed.length, 1);
  assert.equal(await s.sync(), "applied");
  assert.equal(s.store.cache(owner, connection)?.cursor.syncToken, "s1");
  assert.equal(await s.sync(), "applied");
  assert.equal(s.store.cache(owner, connection)?.committed.length, 0);
  assert.equal(s.store.cache(owner, connection)?.cursor.syncToken, null);
  assert.equal(s.job().state, "done");
  assert.equal(s.job().etag, "v1");
  assert.equal(s.provider.events.size, 1);
  assert.deepEqual(
    s.provider.listCursors.map((c) => [c.syncToken, c.pageToken]),
    [
      [null, null],
      [null, "p2"],
      ["s1", null],
      ["s1", "p3"],
    ],
  );
});
test("sync transient backoff, wrong calendar and nonadjacent loop fail closed without domain changes", async () => {
  const s = setup();
  s.provider.pages.push({ kind: "transient" });
  assert.equal(await s.sync(), "pending");
  assert.equal(await s.sync(), "idle");
  s.advance(1000);
  s.provider.pages.push(
    ok({ result: { kind: "page", nextPageToken: "a" }, observations: [] }),
    ok({ result: { kind: "page", nextPageToken: "b" }, observations: [] }),
    ok({ result: { kind: "page", nextPageToken: "a" }, observations: [] }),
  );
  assert.equal(await s.sync(), "applied");
  assert.equal(await s.sync(), "applied");
  assert.equal(await s.sync(), "stopped");
  assert.equal(await s.sync(), "idle");
  assert.equal(s.store.cache(owner, connection)?.committed.length, 0);
  const t = setup();
  t.provider.pages.push(
    ok({
      result: { kind: "complete", nextSyncToken: "s1" },
      observations: [
        { kind: "cancelled", calendarId: "foreign", eventId: t.target.eventId },
      ],
    }),
  );
  assert.equal(await t.sync(), "stopped");
  assert.equal(t.store.cache(owner, connection)?.cursor.syncToken, null);
});

test("an already in-flight write may finish after disconnect but cannot acknowledge or trigger cleanup", async () => {
  const s = setup();
  s.enqueue();
  const original = s.provider.insert.bind(s.provider);
  s.provider.insert = async (t, payload) => {
    const result = await original(t, payload);
    s.store.disconnect(owner, connection);
    return result;
  };
  assert.equal(await s.run(), "stale");
  assert.equal(s.job().etag, null);
  assert.equal(s.provider.events.size, 1);
  assert.equal(await s.run(), "idle");
  assert.ok(!s.provider.calls.includes("delete"));
});
test("stale sync result cannot revoke new work and malformed stage preserves acknowledged token", async () => {
  const s = setup();
  s.provider.pages.push(
    ok({ result: { kind: "complete", nextSyncToken: "s1" }, observations: [] }),
    ok({ result: { kind: "page", nextPageToken: "a" }, observations: [] }),
    ok({ result: { kind: "page", nextPageToken: "a" }, observations: [] }),
  );
  assert.equal(await s.sync(), "applied");
  assert.equal(await s.sync(), "applied");
  assert.equal(await s.sync(), "stopped");
  assert.equal(s.store.cache(owner, connection)?.cursor.syncToken, "s1");
  const t = setup();
  t.provider.list = async () => {
    t.advance(LEASE_MS);
    return { kind: "forbidden" };
  };
  assert.equal(await t.sync(), "stale");
  assert.equal(t.store.connection(owner, connection)?.status, "active");
});

test("new opt-out revision supersedes a live lease before remote write", async () => {
  const s = setup();
  s.enqueue();
  s.provider.beforeObserve = () => {
    s.store.withdraw(owner, connection, sourceKey, 2, s.clock());
  };
  assert.equal(await s.run(), "stale");
  assert.equal(s.job().revision, 2);
  assert.equal(s.job().payload, null);
  assert.equal(s.provider.events.size, 0);
  s.provider.beforeObserve = null;
  assert.equal(await s.run(), "done");
  assert.ok(!s.provider.calls.includes("insert"));
  assert.ok(!s.provider.calls.includes("delete"));
});

test("held insert then withdrawal before provider commit remains explicit conflict, not false completion", async () => {
  const s = setup();
  s.enqueue();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = s.provider.insert.bind(s.provider);
  s.provider.insert = async (target, payload) => {
    entered();
    await held;
    return original(target, payload);
  };
  const old = s.run();
  await started;
  assert.equal(s.job().dispatch?.status, "inflight");
  s.store.withdraw(owner, connection, sourceKey, 2, s.clock());
  assert.equal(s.job().dispatch?.revision, 1);
  assert.equal(await s.run(), "conflict");
  assert.equal(s.job().state, "conflict");
  assert.equal(s.provider.events.size, 0);
  release();
  assert.equal(await old, "stale");
  assert.equal(s.job().revision, 2);
  assert.equal(s.job().state, "conflict");
  assert.equal(s.job().etag, null);
  assert.equal(s.provider.events.size, 1);
  assert.ok(!s.provider.calls.includes("delete"));
});
test("lease reclaim while write held cannot acknowledge missing or dispatch a second write", async () => {
  const s = setup();
  s.enqueue();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = s.provider.insert.bind(s.provider);
  s.provider.insert = async (target, payload) => {
    entered();
    await held;
    return original(target, payload);
  };
  const old = s.run();
  await started;
  s.advance(LEASE_MS);
  assert.equal(await s.run(), "conflict");
  assert.equal(s.job().dispatch?.status, "inflight");
  assert.equal(s.provider.events.size, 0);
  release();
  assert.equal(await old, "stale");
  assert.equal(s.job().state, "conflict");
  assert.equal(s.provider.events.size, 1);
  assert.equal(s.provider.calls.filter((c) => c === "insert").length, 1);
});
test("ambiguous unsuccessful insert observed missing remains conflict; known exists allows read retry", async () => {
  const uncertain = setup();
  uncertain.enqueue();
  uncertain.provider.insert = async () => ({ kind: "transient" });
  assert.equal(await uncertain.run(), "pending");
  assert.equal(uncertain.job().dispatch?.status, "unknown");
  uncertain.advance(1000);
  assert.equal(await uncertain.run(), "conflict");
  const known = setup();
  known.enqueue();
  const original = known.provider.insert.bind(known.provider);
  let first = true;
  known.provider.insert = async (t, p) => {
    if (first) {
      first = false;
      return { kind: "exists" };
    }
    return original(t, p);
  };
  assert.equal(await known.run(), "pending");
  assert.equal(known.job().dispatch, null);
  known.advance(1000);
  assert.equal(await known.run(), "done");
  assert.equal(known.job().dispatch, null);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { listOccurrenceDays } from "../contracts/recurrence";
import {
  advanceSyncCursor,
  calendarSourceKey,
  googleEventId,
  mapGoogleEvent,
  MAX_SYNC_PAGE_TOKENS,
  planGoogleAction,
} from "./google-calendar-contract";
const mappingId = "00000000-0000-4000-8000-000000000001";
const sourceId = "00000000-0000-4000-8000-000000000002";
const plan = {
  source: { kind: "recurring_task", id: sourceId, original_day: "2028-02-29" },
  export_enabled: true,
  show_on_calendar: true,
  summary: "Plan A",
  time: {
    kind: "all_day",
    start_day: "2028-03-01",
    end_day_exclusive: "2028-03-02",
  },
};
test("allowlisted opt-in plan; moved recurring occurrence has stable original identity", () => {
  const payload = mapGoogleEvent(mappingId, plan)!;
  assert.equal(payload.id, googleEventId(mappingId));
  assert.match(payload.id, /^[0-9a-v]{5,1024}$/);
  assert.deepEqual(payload.start, { date: "2028-03-01" });
  assert.deepEqual(payload.end, { date: "2028-03-02" });
  assert.equal(
    calendarSourceKey(plan.source),
    "recurring_task:" + sourceId + ":2028-02-29",
  );
  assert.notEqual(
    calendarSourceKey({ ...plan.source, original_day: "2028-03-01" }),
    calendarSourceKey(plan.source),
  );
  assert.deepEqual(Object.keys(payload).sort(), [
    "end",
    "extendedProperties",
    "id",
    "start",
    "summary",
  ]);
  assert.equal(
    mapGoogleEvent(mappingId, { ...plan, export_enabled: false }),
    null,
  );
});
test("reject nonplans, implicit visibility, raw details and invalid dates", () => {
  for (const kind of [
    "habit",
    "weight",
    "pulse",
    "diary",
    "finance",
    "sleep",
    "workout",
  ]) {
    assert.throws(() =>
      mapGoogleEvent(mappingId, { ...plan, source: { id: sourceId, kind } }),
    );
  }
  for (const change of [
    { show_on_calendar: false },
    { export_enabled: undefined },
    { description: "Private" },
    { time: { ...plan.time, start_day: "2027-02-29" } },
    { time: { ...plan.time, end_day_exclusive: plan.time.start_day } },
  ]) {
    assert.throws(() => mapGoogleEvent(mappingId, { ...plan, ...change }));
  }
});
test("timed shift crossing DST preserves distinct instants and explicit time zone", () => {
  const timed = {
    ...plan,
    source: { kind: "shift", id: sourceId },
    time: {
      kind: "timed",
      start_utc: "2027-11-07T05:30:00.000Z",
      end_utc: "2027-11-07T06:30:00.000Z",
      time_zone: "America/New_York",
    },
  };
  const payload = mapGoogleEvent(mappingId, timed)!;
  assert.deepEqual(payload.start, {
    dateTime: timed.time.start_utc,
    timeZone: timed.time.time_zone,
  });
  assert.deepEqual(payload.end, {
    dateTime: timed.time.end_utc,
    timeZone: timed.time.time_zone,
  });
  assert.deepEqual(
    mapGoogleEvent(mappingId, {
      ...timed,
      time: { ...timed.time, time_zone: "US/Eastern" },
    }),
    payload,
  );
  assert.throws(() =>
    mapGoogleEvent(mappingId, {
      ...timed,
      time: { ...timed.time, time_zone: "Not/AZone" },
    }),
  );
  assert.throws(() =>
    mapGoogleEvent(mappingId, {
      ...timed,
      time: { ...timed.time, start_utc: timed.time.end_utc },
    }),
  );
});
const link = { mappingId, calendarId: "synthetic-calendar", etag: "v1" };
const present = {
  kind: "present" as const,
  calendarId: link.calendarId,
  eventId: googleEventId(mappingId),
  mappingId,
  etag: "v1",
  matchesDesired: false,
};
const observationIdentity = {
  calendarId: link.calendarId,
  eventId: googleEventId(mappingId),
};
const missing = {
  kind: "missing",
  ...observationIdentity,
  calendarAccessConfirmed: true,
};
const cancelled = { kind: "cancelled", ...observationIdentity };
test("retry uses same identity: inspect, insert, or recover acknowledged create; collision fails safe", () => {
  const newLink = { ...link, etag: null };
  assert.deepEqual(planGoogleAction(newLink, "upsert", { kind: "unread" }), {
    action: "inspect",
  });
  assert.deepEqual(planGoogleAction(newLink, "upsert", missing), {
    action: "insert",
  });
  assert.deepEqual(
    planGoogleAction(newLink, "upsert", { ...present, matchesDesired: true }),
    { action: "acknowledge", etag: "v1" },
  );
  assert.deepEqual(planGoogleAction(newLink, "upsert", present), {
    action: "conflict",
  });
  assert.deepEqual(
    planGoogleAction(newLink, "upsert", {
      ...present,
      mappingId: null,
      matchesDesired: true,
    }),
    { action: "conflict" },
  );
});
test("updates and explicit withdrawals only on matched mapping, calendar and revision", () => {
  assert.deepEqual(planGoogleAction(link, "upsert", present), {
    action: "update",
    etag: "v1",
  });
  assert.deepEqual(planGoogleAction(link, "withdraw", present), {
    action: "delete",
    etag: "v1",
  });
  assert.deepEqual(
    planGoogleAction(link, "upsert", { ...present, matchesDesired: true }),
    { action: "acknowledge", etag: "v1" },
  );
  for (const remote of [
    { ...present, etag: "v2" },
    { ...present, calendarId: "external" },
    { ...present, eventId: "foreign" },
    { ...present, mappingId: null },
  ]) {
    assert.deepEqual(planGoogleAction(link, "withdraw", remote), {
      action: "conflict",
    });
  }
});
test("out of window or disconnect never deletes; remote cancellation never changes local facts", () => {
  assert.deepEqual(planGoogleAction(link, "no_decision", present), {
    action: "none",
  });
  for (const remote of [missing, cancelled]) {
    assert.deepEqual(planGoogleAction(link, "upsert", remote), {
      action: "conflict",
    });
    assert.deepEqual(planGoogleAction(link, "withdraw", remote), {
      action: "none",
    });
  }
});
test("sync stages pages with unchanged base token, advances only final page, resets on expiry", () => {
  const base = {
    syncToken: "synthetic-before",
    pageToken: null,
    seenPageTokens: [],
  };
  const page = advanceSyncCursor(base, {
    kind: "page",
    nextPageToken: "page2",
  });
  assert.deepEqual(page, {
    cursor: {
      syncToken: base.syncToken,
      pageToken: "page2",
      seenPageTokens: ["page2"],
    },
    effect: "stage",
  });
  assert.deepEqual(
    advanceSyncCursor(page.cursor, {
      kind: "complete",
      nextSyncToken: "after",
    }),
    {
      cursor: { syncToken: "after", pageToken: null, seenPageTokens: [] },
      effect: "commit",
    },
  );
  assert.deepEqual(advanceSyncCursor(page.cursor, { kind: "expired" }), {
    cursor: { syncToken: null, pageToken: null, seenPageTokens: [] },
    effect: "reset_remote_cache",
  });
  assert.throws(() =>
    advanceSyncCursor(page.cursor, { kind: "page", nextPageToken: "page2" }),
  );
  assert.throws(() =>
    advanceSyncCursor(page.cursor, { kind: "complete", nextSyncToken: "" }),
  );
});

test("rolling projection preserves actual Sirius monthly clamp and exception identities", () => {
  const rule = {
    frequency: "monthly" as const,
    start_day: "2028-01-31",
    month_days: [31],
  };
  const first = listOccurrenceDays(rule, {
    from_day: "2028-01-01",
    through_day: "2028-03-31",
  });
  const next = listOccurrenceDays(rule, {
    from_day: "2028-03-01",
    through_day: "2028-05-31",
  });
  assert.deepEqual(first, ["2028-01-31", "2028-02-29", "2028-03-31"]);
  assert.deepEqual(next, ["2028-03-31", "2028-04-30", "2028-05-31"]);
  const identity = (original_day: string) =>
    calendarSourceKey({ ...plan.source, original_day });
  assert.equal(identity(first.at(-1)!), identity(next[0]));
  assert.equal(new Set([...first, ...next].map(identity)).size, 5);
});

test("missing and cancelled must bind positively to selected calendar and exact event; ambiguous access is conflict", () => {
  for (const remote of [
    { ...missing, calendarId: "foreign-calendar" },
    { ...missing, eventId: "foreign" },
    { ...cancelled, calendarId: "foreign-calendar" },
    { ...cancelled, eventId: "foreign" },
    ...[
      "ambiguous_not_found",
      "calendar_missing",
      "permission_denied",
      "unknown",
    ].map((reason) => ({
      kind: "unavailable",
      ...observationIdentity,
      reason,
    })),
  ]) {
    assert.deepEqual(
      planGoogleAction({ ...link, etag: null }, "upsert", remote),
      { action: "conflict" },
    );
    assert.deepEqual(planGoogleAction(link, "withdraw", remote), {
      action: "conflict",
    });
  }
  assert.throws(() => planGoogleAction(link, "withdraw", { kind: "missing" }));
  assert.throws(() =>
    planGoogleAction(link, "withdraw", {
      ...missing,
      calendarAccessConfirmed: false,
    }),
  );
});
test("runtime validation rejects malformed desired, link and remote including truthy strings", () => {
  assert.throws(() => planGoogleAction(link, "delete_all", present));
  for (const rawLink of [
    { ...link, mappingId: "bad" },
    { ...link, etag: "" },
    { ...link, calendarId: "" },
    { ...link, other: true },
  ]) {
    assert.throws(() => planGoogleAction(rawLink, "withdraw", present));
  }
  for (const rawRemote of [
    { ...present, matchesDesired: "false" },
    { ...present, etag: "" },
    { ...present, eventId: 123 },
    { ...present, mappingId: "bad" },
    { ...present, unknown: true },
  ]) {
    assert.throws(() => planGoogleAction(link, "withdraw", rawRemote));
  }
});
test("nonadjacent page loops and exhausted cursor capacity fail without committing token", () => {
  const base = { syncToken: "before", pageToken: null, seenPageTokens: [] };
  const pageA = advanceSyncCursor(base, { kind: "page", nextPageToken: "a" });
  const pageB = advanceSyncCursor(pageA.cursor, {
    kind: "page",
    nextPageToken: "b",
  });
  assert.throws(
    () => advanceSyncCursor(pageB.cursor, { kind: "page", nextPageToken: "a" }),
    /Repeated/,
  );
  const seenPageTokens = Array.from(
    { length: MAX_SYNC_PAGE_TOKENS },
    (_, i) => "page" + i,
  );
  const full = {
    syncToken: "before",
    pageToken: seenPageTokens.at(-1),
    seenPageTokens,
  };
  assert.throws(
    () => advanceSyncCursor(full, { kind: "page", nextPageToken: "further" }),
    /capacity/,
  );
  assert.deepEqual(
    advanceSyncCursor(full, { kind: "complete", nextSyncToken: "after" })
      .cursor,
    { syncToken: "after", pageToken: null, seenPageTokens: [] },
  );
  for (const cursor of [
    { ...base, pageToken: "a" },
    { ...base, seenPageTokens: ["a"] },
    { ...base, pageToken: "a", seenPageTokens: ["a", "a"] },
    { ...base, syncToken: 0 },
  ]) {
    assert.throws(() =>
      advanceSyncCursor(cursor, { kind: "complete", nextSyncToken: "after" }),
    );
  }
  for (const result of [
    { kind: "page", nextPageToken: 123 },
    { kind: "complete", nextSyncToken: "after", nextPageToken: "a" },
    { kind: "unknown" },
  ]) {
    assert.throws(() => advanceSyncCursor(base, result));
  }
});

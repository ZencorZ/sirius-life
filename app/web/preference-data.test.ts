import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultAccountPreferences,
  preferencesNavigation,
  type PreferenceModule,
} from "../contracts/account-preferences";
import {
  parsePreferenceSnapshot,
  clientPreferenceSnapshot,
  makeDraft,
  preferenceChanges,
  newPreferencePatch,
  applyPreferenceIntent,
  decodePatchResponse,
} from "./preference-data";
const mods: PreferenceModule[] = ["tasks", "journal"];
const key = "00000000-0000-4000-8000-000000000001";
const base = defaultAccountPreferences();
const snapshot = (preferences = base, available_modules = mods) => ({
  preferences,
  available_modules,
  navigation: preferencesNavigation(preferences, available_modules),
});
test("trusted capabilities and exact server navigation; no guessed future modules", () => {
  const value = parsePreferenceSnapshot(JSON.parse(JSON.stringify(snapshot())));
  assert.equal(value.navigation.modules.finance, "unavailable");
  assert.equal(value.navigation.modules.tasks, "visible");
  assert.throws(() =>
    parsePreferenceSnapshot({
      ...snapshot(),
      available_modules: ["tasks", "tasks"],
    }),
  );
  assert.throws(() =>
    parsePreferenceSnapshot({ ...snapshot(), available_modules: ["unknown"] }),
  );
  assert.throws(() =>
    parsePreferenceSnapshot({
      ...snapshot(),
      navigation: { ...snapshot().navigation, visible_groups: ["finance"] },
    }),
  );
  assert.throws(() => parsePreferenceSnapshot({ ...snapshot(), other: true }));
});
test("patch expresses only intended toggles/order and exact retry key", () => {
  const draft = makeDraft(base);
  assert.equal(newPreferencePatch(base, draft, key), undefined);
  draft.hidden_modules = ["tasks"];
  draft.group_order.reverse();
  const patch = newPreferencePatch(base, draft, key)!;
  assert.deepEqual(JSON.parse(JSON.stringify(patch.changes)), {
    module_visibility: { tasks: false },
    group_order: draft.group_order,
  });
  assert.equal(patch.key, key);
  assert.equal(patch.version, 1);
  assert.deepEqual(newPreferencePatch(base, draft, key), patch);
  assert.throws(() => newPreferencePatch(base, draft, "BAD"));
});
test("conflict rebase preserves unrelated concurrent changes and rejects unavailable intent", () => {
  const latest = { ...base, version: 2, hidden_modules: ["journal" as const] };
  const current = parsePreferenceSnapshot(snapshot(latest));
  const next = applyPreferenceIntent(current, {
    module_visibility: { tasks: false },
  });
  assert.deepEqual(next.hidden_modules, ["tasks", "journal"]);
  assert.deepEqual(preferenceChanges(latest, next), {
    module_visibility: { tasks: false },
  });
  assert.throws(() =>
    applyPreferenceIntent(
      parsePreferenceSnapshot(snapshot(latest, ["journal"])),
      { module_visibility: { tasks: false } },
    ),
  );
});
test("exact receipts are classified; no optimistic navigation from write reply", async () => {
  const res = (status: number, body?: object) =>
    new Response(body ? JSON.stringify(body) : null, { status });
  assert.deepEqual(
    await decodePatchResponse(
      res(200, { status: "changed", preferences: base }),
    ),
    { kind: "saved" },
  );
  assert.deepEqual(
    await decodePatchResponse(res(409, { status: "stale", preferences: base })),
    { kind: "conflict", reason: "stale" },
  );
  for (const reason of ["unavailable_module", "version_exhausted"])
    assert.deepEqual(await decodePatchResponse(res(409, { status: reason })), {
      kind: "conflict",
      reason,
    });
  assert.deepEqual(await decodePatchResponse(res(409)), {
    kind: "conflict",
    reason: "key",
  });
  assert.deepEqual(await decodePatchResponse(res(400)), { kind: "invalid" });
  assert.deepEqual(await decodePatchResponse(res(401)), { kind: "expired" });
  assert.deepEqual(await decodePatchResponse(res(503)), { kind: "ambiguous" });
  await assert.rejects(
    decodePatchResponse(
      res(200, { status: "changed", preferences: base, other: 1 }),
    ),
  );
});

test("habit server capability intersects explicit client build only; hidden state preserved", () => {
  const value = { ...base, version: 4, hidden_modules: ["habits" as const] };
  const server = parsePreferenceSnapshot(
    snapshot(value, ["tasks", "journal", "habits"]),
  );
  const normal = clientPreferenceSnapshot(server, ["tasks", "journal"]);
  assert.equal(normal.navigation.modules.habits, "unavailable");
  assert.deepEqual(normal.preferences.hidden_modules, ["habits"]);
  const opted = clientPreferenceSnapshot(server, [
    "tasks",
    "journal",
    "habits",
  ]);
  assert.equal(opted.navigation.modules.habits, "hidden");
  assert.equal(
    clientPreferenceSnapshot(parsePreferenceSnapshot(snapshot()), [
      "tasks",
      "journal",
      "habits",
    ]).navigation.modules.habits,
    "unavailable",
  );
});

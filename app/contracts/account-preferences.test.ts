import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPreferencesPatch,
  defaultAccountPreferences,
  globalPreferencePages,
  parseAccountPreferences,
  parsePreferencesPatch,
  preferenceGroups,
  preferenceModules,
  preferencesNavigation,
  preferencesPatchCanonicalBytes,
  type AccountPreferences,
  type PreferenceModule,
} from "./account-preferences";

const key = "12345678-1234-4234-8234-123456789abc";
const otherKey = "12345678-1234-4234-8234-123456789abd";
const dev: PreferenceModule[] = ["tasks", "journal"];
const patch = (changes: unknown, version = 1) => ({
  action: "patch",
  key,
  version,
  changes,
});

test("default account preferences are fresh; only runtime capabilities visible", () => {
  const a = defaultAccountPreferences();
  const b = defaultAccountPreferences();
  a.hidden_modules.push("tasks");
  a.group_order.reverse();
  assert.deepEqual(b, {
    schema_version: 1,
    version: 1,
    hidden_modules: [],
    group_order: [...preferenceGroups],
  });
  const nav = preferencesNavigation(b, dev);
  assert.deepEqual(nav.visible_modules, ["tasks", "journal"]);
  assert.deepEqual(nav.mobile_quick_groups, ["planning", "personal"]);
  assert.deepEqual(nav.more_groups, []);
  assert.equal(nav.modules.habits, "unavailable");
  assert.equal(nav.modules.finance, "unavailable");
  assert.deepEqual(nav.global_pages, [...globalPreferencePages]);
});

test("hide all ready modules: global pages remain reachable; no invented capabilities", () => {
  const result = applyPreferencesPatch(
    defaultAccountPreferences(),
    patch({ module_visibility: { tasks: false, journal: false } }),
    dev,
  );
  assert.equal(result.status, "changed");
  if (result.status !== "changed") throw Error();
  assert.equal(result.preferences.version, 2);
  assert.deepEqual(result.preferences.hidden_modules, ["tasks", "journal"]);
  const nav = preferencesNavigation(result.preferences, dev);
  assert.deepEqual(nav.visible_groups, []);
  assert.deepEqual(nav.mobile_quick_groups, []);
  assert.deepEqual(nav.more_groups, []);
  assert.deepEqual(nav.global_pages, [...globalPreferencePages]);
  assert.equal(nav.modules.tasks, "hidden");
  assert.equal(nav.modules.journal, "hidden");
  const restored = applyPreferencesPatch(
    result.preferences,
    patch({ module_visibility: { tasks: true } }, 2),
    dev,
  );
  assert.equal(restored.status, "changed");
  if (restored.status !== "changed") throw Error();
  assert.deepEqual(restored.preferences.hidden_modules, ["journal"]);
  assert.deepEqual(
    preferencesNavigation(restored.preferences, dev).visible_modules,
    ["tasks"],
  );
});

test("quick nav order exactly respects preferences, hidden and unavailable groups", () => {
  const current = defaultAccountPreferences();
  const order = ["personal", "development", "health", "finance", "planning"];
  const ready: PreferenceModule[] = ["journal", "notes", "sleep", "finance", "tasks"];
  const next = applyPreferencesPatch(
    current,
    patch({ group_order: order, module_visibility: { notes: false } }),
    ready,
  );
  assert.equal(next.status, "changed");
  if (next.status !== "changed") throw Error();
  assert.deepEqual(next.preferences.group_order, order);
  const nav = preferencesNavigation(next.preferences, ready);
  assert.deepEqual(nav.visible_groups, ["personal", "health", "finance", "planning"]);
  assert.deepEqual(nav.mobile_quick_groups, ["personal", "health", "finance"]);
  assert.deepEqual(nav.more_groups, ["planning"]);
  // Hiding did not erase group position; re-enabling restores it.
  const enabled = applyPreferencesPatch(
    next.preferences,
    patch({ module_visibility: { notes: true } }, 2),
    ready,
  );
  assert.equal(enabled.status, "changed");
  if (enabled.status !== "changed") throw Error();
  assert.deepEqual(
    preferencesNavigation(enabled.preferences, ready).mobile_quick_groups,
    ["personal", "development", "health"],
  );
  assert.deepEqual(current, defaultAccountPreferences());
});

test("temporarily unavailable capability preserves its hidden preference across downgrade", () => {
  const saved: AccountPreferences = {
    ...defaultAccountPreferences(),
    hidden_modules: ["habits"],
    version: 4,
  };
  assert.equal(preferencesNavigation(saved, dev).modules.habits, "unavailable");
  const result = applyPreferencesPatch(
    saved,
    patch({ module_visibility: { journal: false } }, 4),
    dev,
  );
  assert.equal(result.status, "changed");
  if (result.status !== "changed") throw Error();
  assert.deepEqual(result.preferences.hidden_modules, ["habits", "journal"]);
  assert.equal(
    preferencesNavigation(result.preferences, [...dev, "habits"]).modules.habits,
    "hidden",
  );
  assert.deepEqual(
    applyPreferencesPatch(saved, patch({ module_visibility: { habits: true } }, 4), dev),
    { status: "unavailable_module" },
  );
  assert.deepEqual(saved.hidden_modules, ["habits"]);
});

test("stale and unavailable patches never partially apply; no-op does not increment", () => {
  const current = defaultAccountPreferences();
  const order = [...preferenceGroups].reverse();
  const noOp = applyPreferencesPatch(
    current,
    patch({ module_visibility: { tasks: true }, group_order: [...preferenceGroups] }),
    dev,
  );
  assert.deepEqual(noOp, { status: "unchanged", preferences: current });
  assert.deepEqual(
    applyPreferencesPatch(current, patch({ group_order: order }, 2), dev),
    { status: "stale", preferences: current },
  );
  assert.deepEqual(
    applyPreferencesPatch(current, patch({ group_order: order, module_visibility: { finance: false } }), dev),
    { status: "unavailable_module" },
  );
  assert.deepEqual(current, defaultAccountPreferences());
  const exhausted = { ...current, version: 2147483647 };
  assert.deepEqual(
    applyPreferencesPatch(exhausted, patch({ module_visibility: { tasks: false } }, exhausted.version), dev),
    { status: "version_exhausted" },
  );
});

test("strict fixed keys, UUID, expected version, exact permutations and booleans", () => {
  const malformed: unknown[] = [
    null, [], {}, patch({}), patch({ module_visibility: {} }),
    patch({ module_visibility: { calendar: false } }),
    patch({ module_visibility: { tasks: "false" } }),
    patch({ module_visibility: { tasks: null } }),
    patch({ module_visibility: { unknown: true } }),
    patch({ module_visibility: JSON.parse('{"__proto__":false}') }),
    patch({ available_modules: ["finance"] }),
    patch({ group_order: ["planning"] }),
    patch({ group_order: ["planning", "finance", "health", "personal", "personal"] }),
    patch({ group_order: ["today", "finance", "health", "development", "personal"] }),
    patch({ group_order: Array(5) }),
    patch({ group_order: [...preferenceGroups, "personal"] }),
    patch({ module_visibility: { tasks: false } }, 0),
    patch({ module_visibility: { tasks: false } }, 2147483648),
    patch({ module_visibility: { tasks: false } }, 1.5),
    { ...patch({ module_visibility: { tasks: false } }), owner_id: key },
    { ...patch({ module_visibility: { tasks: false } }), key: "not-an-id" },
    { ...patch({ module_visibility: { tasks: false } }), key: key.toUpperCase() },
    { ...patch({ module_visibility: { tasks: false } }), action: "delete" },
    patch({ module_visibility: Object.create({ tasks: false }) }),
    patch({ module_visibility: Object.defineProperty({}, "tasks", { get() { throw Error("must not execute"); } }) }),
    patch({ module_visibility: { [Symbol("task")]: false } }),
  ];
  for (const input of malformed)
    assert.throws(() => parsePreferencesPatch(input), /Invalid account preferences/);
  const initial = defaultAccountPreferences();
  for (const input of [
    { ...initial, hidden_modules: ["tasks", "tasks"] },
    { ...initial, hidden_modules: ["settings"] },
    { ...initial, schema_version: 2 },
    { ...initial, owner_id: key },
    { ...initial, group_order: Array(5) },
  ])
    assert.throws(() => parseAccountPreferences(input), /Invalid account preferences/);
  for (const bad of [[], ["tasks", "tasks"], ["unknown"]]) {
    if (!bad.length) continue;
    assert.throws(() => preferencesNavigation(initial, bad as PreferenceModule[]), /Invalid account preferences/);
  }
});

test("canonical retry payload is stable across input key order, distinct on edits", () => {
  const a = patch({ module_visibility: { journal: false, tasks: true }, group_order: [...preferenceGroups] });
  const b = { ...patch({ group_order: [...preferenceGroups], module_visibility: { tasks: true, journal: false } }), key: otherKey };
  assert.equal(preferencesPatchCanonicalBytes(a), preferencesPatchCanonicalBytes(b));
  assert.notEqual(preferencesPatchCanonicalBytes(a), preferencesPatchCanonicalBytes(patch({ module_visibility: { journal: true, tasks: true }, group_order: [...preferenceGroups] })));
  assert.notEqual(preferencesPatchCanonicalBytes(a), preferencesPatchCanonicalBytes({ ...a, version: 2 }));
  assert.notEqual(preferencesPatchCanonicalBytes(a), preferencesPatchCanonicalBytes(patch({ module_visibility: { journal: false, tasks: true }, group_order: [...preferenceGroups].reverse() })));
  assert.deepEqual(Object.keys(parsePreferencesPatch(a).changes.module_visibility!), ["tasks", "journal"]);
});

test("all approved modules are distinct, hidden set canonical, projections have no writes", () => {
  assert.equal(new Set(preferenceModules).size, preferenceModules.length);
  const parsed = parseAccountPreferences({
    ...defaultAccountPreferences(),
    hidden_modules: ["journal", "tasks", "sport"],
  });
  assert.deepEqual(parsed.hidden_modules, ["tasks", "sport", "journal"]);
  const before = JSON.stringify(parsed);
  const all = preferencesNavigation(parsed, [...preferenceModules]);
  assert.equal(all.visible_modules.length, preferenceModules.length - 3);
  assert.equal(all.mobile_quick_groups.length, 3);
  assert.equal(all.more_groups.length, 2);
  assert.equal(JSON.stringify(parsed), before);
  const noReady = preferencesNavigation(parsed, []);
  assert.deepEqual(noReady.visible_groups, []);
  assert.deepEqual(noReady.global_pages, [...globalPreferencePages]);
});

test("inherited optional patch fields and module flags cannot affect a transition", () => {
  const keys = ["tasks", "group_order", "module_visibility"];
  const originals = keys.map((name) =>
    Object.getOwnPropertyDescriptor(Object.prototype, name),
  );
  try {
    Object.defineProperty(Object.prototype, "tasks", {
      value: false, configurable: true, writable: true,
    });
    Object.defineProperty(Object.prototype, "group_order", {
      value: ["bogus"], configurable: true, writable: true,
    });
    const first = applyPreferencesPatch(
      defaultAccountPreferences(),
      patch({ module_visibility: { journal: false } }),
      dev,
    );
    assert.equal(first.status, "changed");
    if (first.status !== "changed") throw Error();
    assert.deepEqual(first.preferences.hidden_modules, ["journal"]);
    assert.deepEqual(first.preferences.group_order, [...preferenceGroups]);
    Object.defineProperty(Object.prototype, "module_visibility", {
      value: { tasks: false }, configurable: true, writable: true,
    });
    const second = applyPreferencesPatch(
      defaultAccountPreferences(),
      patch({ group_order: [...preferenceGroups].reverse() }),
      dev,
    );
    assert.equal(second.status, "changed");
    if (second.status !== "changed") throw Error();
    assert.deepEqual(second.preferences.hidden_modules, []);
    assert.deepEqual(second.preferences.group_order, [...preferenceGroups].reverse());
    // The parsed optional maps themselves have no prototype and their
    // canonical representation is independent of inherited flags.
    const parsed = parsePreferencesPatch(patch({ module_visibility: { journal: false } }));
    assert.equal(Object.getPrototypeOf(parsed.changes), null);
    assert.equal(Object.getPrototypeOf(parsed.changes.module_visibility), null);
    assert.equal(
      preferencesPatchCanonicalBytes(parsed),
      '["account_preferences.v1",1,{"module_visibility":{"journal":false}}]',
    );
  } finally {
    for (let i = 0; i < keys.length; i++) {
      const original = originals[i];
      if (original) Object.defineProperty(Object.prototype, keys[i], original);
      else Reflect.deleteProperty(Object.prototype, keys[i]);
    }
  }
});

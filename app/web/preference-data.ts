import {
  parseAccountPreferences,
  parsePreferencesPatch,
  preferenceModules,
  preferenceGroups,
  preferencesNavigation,
  type AccountPreferences,
  type PreferenceModule,
  type PreferencesPatch,
  type PreferencesNavigation,
} from "../contracts/account-preferences";
export type PreferenceSnapshot = {
  preferences: AccountPreferences;
  available_modules: PreferenceModule[];
  navigation: PreferencesNavigation;
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid preferences receipt");
  return value as Record<string, unknown>;
}
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equal(v, b[i]))
    );
  if (a && b && typeof a === "object" && typeof b === "object") {
    const x = object(a),
      y = object(b),
      keys = Object.keys(x);
    return (
      keys.length === Object.keys(y).length &&
      keys.every((k) => Object.hasOwn(y, k) && equal(x[k], y[k]))
    );
  }
  return false;
}
export function parsePreferenceSnapshot(input: unknown): PreferenceSnapshot {
  const value = object(input);
  if (
    Object.keys(value).length !== 3 ||
    !Object.hasOwn(value, "preferences") ||
    !Object.hasOwn(value, "available_modules") ||
    !Object.hasOwn(value, "navigation")
  )
    throw Error("Invalid preferences response");
  const preferences = parseAccountPreferences(value.preferences);
  if (
    !Array.isArray(value.available_modules) ||
    value.available_modules.some((m) => !preferenceModules.includes(m))
  )
    throw Error("Invalid capabilities");
  const available_modules = value.available_modules as PreferenceModule[];
  const navigation = preferencesNavigation(preferences, available_modules);
  if (!equal(value.navigation, navigation))
    throw Error("Inconsistent navigation");
  return { preferences, available_modules: [...available_modules], navigation };
}
// A valid server capability is necessary but never sufficient to display a
// feature the current client build does not implement. Keep stored settings
// and version intact; project only the intersection of explicit capabilities.
export function clientPreferenceSnapshot(
  snapshot: PreferenceSnapshot,
  implemented: readonly PreferenceModule[],
): PreferenceSnapshot {
  const available_modules = snapshot.available_modules.filter((m) =>
    implemented.includes(m),
  );
  return {
    preferences: snapshot.preferences,
    available_modules,
    navigation: preferencesNavigation(snapshot.preferences, available_modules),
  };
}
export type PreferenceDraft = Pick<
  AccountPreferences,
  "hidden_modules" | "group_order"
>;
export const makeDraft = (value: AccountPreferences): PreferenceDraft => ({
  hidden_modules: [...value.hidden_modules],
  group_order: [...value.group_order],
});
export function preferenceChanges(
  base: AccountPreferences,
  draft: PreferenceDraft,
): PreferencesPatch["changes"] {
  const module_visibility: Partial<Record<PreferenceModule, boolean>> = {};
  for (const m of preferenceModules)
    if (base.hidden_modules.includes(m) !== draft.hidden_modules.includes(m))
      module_visibility[m] = !draft.hidden_modules.includes(m);
  return {
    ...(Object.keys(module_visibility).length ? { module_visibility } : {}),
    ...(base.group_order.join() !== draft.group_order.join()
      ? { group_order: [...draft.group_order] }
      : {}),
  };
}
export function applyPreferenceIntent(
  snapshot: PreferenceSnapshot,
  changes: PreferencesPatch["changes"],
): PreferenceDraft {
  const draft = makeDraft(snapshot.preferences),
    hidden = new Set(draft.hidden_modules);
  for (const m of preferenceModules) {
    const v = changes.module_visibility?.[m];
    if (v === undefined) continue;
    if (!snapshot.available_modules.includes(m))
      throw Error("Unavailable preference module");
    if (v) hidden.delete(m);
    else hidden.add(m);
  }
  draft.hidden_modules = preferenceModules.filter((m) => hidden.has(m));
  if (changes.group_order) draft.group_order = [...changes.group_order];
  return draft;
}
export function newPreferencePatch(
  base: AccountPreferences,
  draft: PreferenceDraft,
  key: string,
): PreferencesPatch | undefined {
  const changes = preferenceChanges(base, draft);
  return Object.keys(changes).length
    ? parsePreferencesPatch({
        action: "patch",
        key,
        version: base.version,
        changes,
      })
    : undefined;
}
export type PatchReply =
  | { kind: "saved" }
  | {
      kind: "conflict";
      reason: "stale" | "unavailable_module" | "version_exhausted" | "key";
    }
  | { kind: "invalid" }
  | { kind: "expired" }
  | { kind: "ambiguous" };
export async function decodePatchResponse(
  response: Response,
): Promise<PatchReply> {
  if (response.status === 401) return { kind: "expired" };
  if (response.status === 400) return { kind: "invalid" };
  if (response.status === 200) {
    const v = object(await response.json());
    if (
      Object.keys(v).length !== 2 ||
      (v.status !== "changed" && v.status !== "unchanged")
    )
      throw Error("Invalid receipt");
    parseAccountPreferences(v.preferences);
    return { kind: "saved" };
  }
  if (response.status === 409) {
    const text = await response.text();
    if (!text.trim()) return { kind: "conflict", reason: "key" };
    const v = object(JSON.parse(text));
    if (v.status === "stale" && Object.keys(v).length === 2) {
      parseAccountPreferences(v.preferences);
      return { kind: "conflict", reason: "stale" };
    }
    if (
      (v.status === "unavailable_module" || v.status === "version_exhausted") &&
      Object.keys(v).length === 1
    )
      return { kind: "conflict", reason: v.status };
    throw Error("Invalid conflict response");
  }
  return { kind: "ambiguous" };
}
export { preferenceGroups, preferenceModules };

// Pure account presentation preferences. No database, auth, I/O, or release
// configuration. A trusted runtime must supply the modules it actually supports.
export const preferenceGroups = Object.freeze([
  "planning",
  "finance",
  "health",
  "development",
  "personal",
] as const);
export type PreferenceGroup = (typeof preferenceGroups)[number];
export const preferenceModules = Object.freeze([
  "tasks",
  "work",
  "personal_projects",
  "goals",
  "habits",
  "finance",
  "sport",
  "nutrition",
  "sleep",
  "meditation",
  "wellbeing",
  "health_metrics",
  "learning",
  "notes",
  "knowledge",
  "journal",
  "contacts",
  "life_review",
  "documents_assets",
] as const);
export type PreferenceModule = (typeof preferenceModules)[number];
export const moduleGroup: Readonly<Record<PreferenceModule, PreferenceGroup>> =
  Object.freeze({
    tasks: "planning",
    work: "planning",
    personal_projects: "planning",
    goals: "planning",
    habits: "planning",
    finance: "finance",
    sport: "health",
    nutrition: "health",
    sleep: "health",
    meditation: "health",
    wellbeing: "health",
    health_metrics: "health",
    learning: "development",
    notes: "development",
    knowledge: "development",
    journal: "personal",
    contacts: "personal",
    life_review: "personal",
    documents_assets: "personal",
  });
export const globalPreferencePages = Object.freeze([
  "today",
  "calendar",
  "chronology",
  "search",
  "inbox",
  "settings",
] as const);

// Presentation preferences are not module availability, permission, or a fact.
// No user-controlled availability flag is accepted by a patch.
export type AccountPreferences = {
  schema_version: 1;
  version: number;
  hidden_modules: PreferenceModule[];
  group_order: PreferenceGroup[];
};
export type PreferencesPatch = {
  action: "patch";
  key: string;
  version: number;
  changes: {
    module_visibility?: Partial<Record<PreferenceModule, boolean>>;
    group_order?: PreferenceGroup[];
  };
};
export type PreferencesPatchResult =
  | { status: "changed" | "unchanged"; preferences: AccountPreferences }
  | { status: "stale"; preferences: AccountPreferences }
  | { status: "unavailable_module" | "version_exhausted" };

const MAX_VERSION = 2147483647;
const groups = new Set<string>(preferenceGroups);
const modules = new Set<string>(preferenceModules);
// UUID is accepted only in canonical lowercase; no implicit normalization.
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function invalid(): never {
  // Fixed error; never include contents of untrusted data.
  throw new TypeError("Invalid account preferences");
}

function record(value: unknown, keys: readonly string[], all: boolean) {
  if (
    typeof value !== "object" ||
    value === null ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    return invalid();
  const names = Reflect.ownKeys(value);
  if (
    names.some(
      (key) =>
        typeof key !== "string" ||
        !keys.includes(key) ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, "value"),
    ) ||
    (all && names.length !== keys.length)
  )
    return invalid();
  return value as Record<string, unknown>;
}

function version(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_VERSION
  )
    return invalid();
  return value;
}

function fixedList<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  size: number,
  exact = false,
): T[] {
  if (
    !Array.isArray(value) ||
    value.length > size ||
    (exact && value.length !== size) ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return invalid();
  const list: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (
      !d ||
      !Object.hasOwn(d, "value") ||
      typeof d.value !== "string" ||
      !allowed.has(d.value)
    )
      return invalid();
    list.push(d.value as T);
  }
  if (new Set(list).size !== list.length) return invalid();
  return list;
}

function canonicalHidden(hidden: Iterable<PreferenceModule>) {
  const values = new Set(hidden);
  return preferenceModules.filter((key) => values.has(key));
}

export function defaultAccountPreferences(): AccountPreferences {
  // Every implemented module starts visible; future capabilities are still
  // unavailable until the runtime explicitly exposes them. Return fresh arrays.
  return {
    schema_version: 1,
    version: 1,
    hidden_modules: [],
    group_order: [...preferenceGroups],
  };
}

export function parseAccountPreferences(input: unknown): AccountPreferences {
  const value = record(
    input,
    ["schema_version", "version", "hidden_modules", "group_order"],
    true,
  );
  if (value.schema_version !== 1) return invalid();
  return {
    schema_version: 1,
    version: version(value.version),
    hidden_modules: canonicalHidden(
      fixedList<PreferenceModule>(
        value.hidden_modules,
        modules,
        preferenceModules.length,
      ),
    ),
    group_order: fixedList<PreferenceGroup>(
      value.group_order,
      groups,
      preferenceGroups.length,
      true,
    ),
  };
}

export function parsePreferencesPatch(input: unknown): PreferencesPatch {
  const value = record(input, ["action", "key", "version", "changes"], true);
  if (
    value.action !== "patch" ||
    typeof value.key !== "string" ||
    !uuid.test(value.key)
  )
    return invalid();
  const fields = record(
    value.changes,
    ["module_visibility", "group_order"],
    false,
  );
  if (!Object.keys(fields).length) return invalid();
  const changes = Object.create(null) as PreferencesPatch["changes"];
  if (Object.hasOwn(fields, "module_visibility")) {
    const map = record(fields.module_visibility, preferenceModules, false);
    if (!Object.keys(map).length) return invalid();
    const visibility = Object.create(null) as Partial<Record<PreferenceModule, boolean>>;
    // Canonical key order makes semantic retries insensitive to object key order.
    for (const key of preferenceModules)
      if (Object.hasOwn(map, key)) {
        const flag = map[key];
        if (typeof flag !== "boolean") return invalid();
        visibility[key] = flag;
      }
    changes.module_visibility = visibility;
  }
  if (Object.hasOwn(fields, "group_order"))
    changes.group_order = fixedList<PreferenceGroup>(
      fields.group_order,
      groups,
      preferenceGroups.length,
      true,
    );
  return {
    action: "patch",
    key: value.key,
    version: version(value.version),
    changes,
  };
}

// The service stores a SHA-256 of these canonical bytes under (owner,key)
// in its existing transactional receipt store. Action namespace prevents
// collision with task/journal/habit commands. This function does not implement
// receipt storage or grant authorization.
export function preferencesPatchCanonicalBytes(input: unknown): string {
  const command = parsePreferencesPatch(input);
  return JSON.stringify([
    "account_preferences.v1",
    command.version,
    command.changes,
  ]);
}

function capabilities(input: unknown) {
  return new Set(
    fixedList<PreferenceModule>(input, modules, preferenceModules.length),
  );
}

// Only call after owner/session validation and the receipt lookup. An exact
// receipt replay returns the stored result before attempting this transition.
export function applyPreferencesPatch(
  currentInput: unknown,
  patchInput: unknown,
  availableModules: readonly PreferenceModule[],
): PreferencesPatchResult {
  const current = parseAccountPreferences(currentInput);
  const patch = parsePreferencesPatch(patchInput);
  const ready = capabilities(availableModules);
  if (current.version !== patch.version)
    return { status: "stale", preferences: current };

  const hidden = new Set(current.hidden_modules);
  const visibility = Object.hasOwn(patch.changes, "module_visibility")
    ? patch.changes.module_visibility
    : undefined;
  for (const key of preferenceModules) {
    if (!visibility || !Object.hasOwn(visibility, key)) continue;
    const flag = visibility[key];
    // Do not change unavailable stored settings during downgrade/rollout.
    if (!ready.has(key)) return { status: "unavailable_module" };
    if (flag) hidden.delete(key);
    else hidden.add(key);
  }
  const nextHidden = canonicalHidden(hidden);
  const nextOrder = Object.hasOwn(patch.changes, "group_order")
    ? patch.changes.group_order!
    : current.group_order;
  const unchanged =
    nextHidden.join(",") === current.hidden_modules.join(",") &&
    nextOrder.join(",") === current.group_order.join(",");
  if (unchanged) return { status: "unchanged", preferences: current };
  if (current.version === MAX_VERSION) return { status: "version_exhausted" };
  return {
    status: "changed",
    preferences: {
      schema_version: 1,
      version: current.version + 1,
      hidden_modules: nextHidden,
      group_order: [...nextOrder],
    },
  };
}

export type ModulePreferenceState = "visible" | "hidden" | "unavailable";
export type PreferencesNavigation = {
  global_pages: (typeof globalPreferencePages)[number][];
  modules: Readonly<Record<PreferenceModule, ModulePreferenceState>>;
  visible_modules: PreferenceModule[];
  visible_groups: PreferenceGroup[];
  mobile_quick_groups: PreferenceGroup[];
  more_groups: PreferenceGroup[];
};

// No implicit default capability list: callers must explicitly declare
// implemented/approved modules independently of stored account preferences.
export function preferencesNavigation(
  input: unknown,
  availableModules: readonly PreferenceModule[],
): PreferencesNavigation {
  const value = parseAccountPreferences(input);
  const ready = capabilities(availableModules);
  const hidden = new Set(value.hidden_modules);
  const states = Object.create(null) as Record<PreferenceModule, ModulePreferenceState>;
  const visible: PreferenceModule[] = [];
  for (const key of preferenceModules) {
    const state = !ready.has(key)
      ? "unavailable"
      : hidden.has(key)
        ? "hidden"
        : "visible";
    states[key] = state;
    if (state === "visible") visible.push(key);
  }
  const visibleGroupSet = new Set(visible.map((key) => moduleGroup[key]));
  const visibleGroups = value.group_order.filter((key) =>
    visibleGroupSet.has(key),
  );
  return {
    global_pages: [...globalPreferencePages],
    modules: states,
    visible_modules: visible,
    visible_groups: visibleGroups,
    mobile_quick_groups: visibleGroups.slice(0, 3),
    more_groups: visibleGroups.slice(3),
  };
}

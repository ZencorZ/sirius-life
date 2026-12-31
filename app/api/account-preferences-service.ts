import { z } from "zod";
import type { Database, Sql } from "./database";
import {
  applyPreferencesPatch,
  defaultAccountPreferences,
  parseAccountPreferences,
  parsePreferencesPatch,
  preferencesNavigation,
  preferencesPatchCanonicalBytes,
  type AccountPreferences,
  type PreferenceModule,
  type PreferencesNavigation,
  type PreferencesPatch,
  type PreferencesPatchResult,
} from "../contracts/account-preferences";
import { searchInput, searchOutput, type SearchPage } from "../contracts/search";
import { search } from "./search";
import { digest } from "./tokens";

// Only modules implemented in this development UI. The habits foundation is
// not yet a user-visible capability. Runtime integration selects an explicitly
// verified server-side capability list; a user request never supplies it.
export const devPreferenceModules = Object.freeze(["tasks", "journal"] as const);

type PreferencesRead = {
  preferences: AccountPreferences;
  available_modules: PreferenceModule[];
  navigation: PreferencesNavigation;
};
type PreferenceSearch = { preferences_version: number; page: SearchPage };
type Saved = Extract<PreferencesPatchResult, { status: "changed" | "unchanged" }>;
type WriteOutcome = PreferencesPatchResult | 400 | 403 | 409;

async function lockOwner(tx: Sql, owner: string) {
  const active = await tx.query(
    "SELECT id FROM users WHERE id=$1 AND active FOR SHARE",
    [owner],
  );
  if (active.rows.length !== 1) return false;
  // Serialize current preferences even before a row exists; GET and
  // presentation search do not create a default row. Separate namespace
  // from global owner+receipt-key locks; order is the same on all calls.
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('account_preferences:' || $1::uuid::text,0))",
    [owner],
  );
  return true;
}

async function current(tx: Sql, owner: string, write = false) {
  const row = (
    await tx.query(
      "SELECT schema_version,version,hidden_modules,group_order FROM account_preferences WHERE owner_id=$1" +
        (write ? " FOR UPDATE" : ""),
      [owner],
    )
  ).rows[0];
  return {
    existing: row !== undefined,
    preferences: row ? parseAccountPreferences(row) : defaultAccountPreferences(),
  };
}

function readSaved(value: unknown): Saved {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "status") ||
    !Object.hasOwn(value, "preferences") ||
    Reflect.ownKeys(value).length !== 2
  )
    throw Error("Invalid preference receipt");
  const { status, preferences } = value as Record<string, unknown>;
  if (status !== "changed" && status !== "unchanged")
    throw Error("Invalid preference receipt");
  return { status, preferences: parseAccountPreferences(preferences) };
}

async function write(
  tx: Sql,
  owner: string,
  command: PreferencesPatch,
  availableModules: readonly PreferenceModule[],
): Promise<WriteOutcome> {
  // The same global receipt namespace and lock as task/recurrence/habit
  // operations prevent reusing an existing owner/key for a different action.
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
    [owner, command.key],
  );
  const hash = digest(preferencesPatchCanonicalBytes(command));
  const saved = (
    await tx.query<{ payload: string; result: unknown }>(
      "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",
      [owner, command.key],
    )
  ).rows[0];
  if (saved) return saved.payload === hash ? readSaved(saved.result) : 409;

  const before = await current(tx, owner, true);
  const result = applyPreferencesPatch(
    before.preferences,
    command,
    availableModules,
  );
  // No lazy row or receipt has been inserted. An invalid/stale/unavailable
  // operation is a read-only rejection, even for an account with no row.
  if (result.status !== "changed" && result.status !== "unchanged")
    return result;

  const next = result.preferences;
  if (!before.existing) {
    const inserted = await tx.query(
      "INSERT INTO account_preferences(owner_id,schema_version,version,hidden_modules,group_order) VALUES($1,$2,$3,$4::text[],$5::text[]) ON CONFLICT DO NOTHING RETURNING owner_id",
      [owner, next.schema_version, next.version, next.hidden_modules, next.group_order],
    );
    if (inserted.rows.length !== 1) throw Error("Preference insert conflict");
  } else if (result.status === "changed") {
    const changed = await tx.query(
      "UPDATE account_preferences SET version=$3,hidden_modules=$4::text[],group_order=$5::text[] WHERE owner_id=$1 AND version=$2 RETURNING owner_id",
      [
        owner,
        before.preferences.version,
        next.version,
        next.hidden_modules,
        next.group_order,
      ],
    );
    if (changed.rows.length !== 1) throw Error("Preference update conflict");
  }
  // An exact no-op also earns a receipt. Any unexpected error rolls back the
  // row and receipt together; no stale request can create lazy defaults.
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, command.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}

export class AccountPreferencesService {
  private readonly availableModules: readonly PreferenceModule[];
  // Constructor argument is a trusted release capability list, never request
  // JSON. Copy/validate before storing so later external mutation cannot alter
  // the service's capability decisions.
  constructor(
    private readonly db: Database,
    availableModules: readonly PreferenceModule[],
  ) {
    this.availableModules = Object.freeze(
      preferencesNavigation(defaultAccountPreferences(), availableModules)
        .visible_modules,
    );
  }

  async read(actor: string): Promise<PreferencesRead | 403> {
    if (process.env.NODE_ENV === "production") return 403;
    const owner = z.uuid().toLowerCase().safeParse(actor);
    if (!owner.success) return 403;
    return this.db.transaction(async (tx) => {
      if (!(await lockOwner(tx, owner.data))) return 403;
      const { preferences } = await current(tx, owner.data);
      return {
        preferences,
        available_modules: [...this.availableModules],
        navigation: preferencesNavigation(preferences, this.availableModules),
      };
    });
  }

  async patch(actor: string, input: unknown): Promise<WriteOutcome> {
    if (process.env.NODE_ENV === "production") return 403;
    const owner = z.uuid().toLowerCase().safeParse(actor);
    if (!owner.success) return 403;
    let command: PreferencesPatch;
    try {
      command = parsePreferencesPatch(input);
    } catch (error) {
      if (error instanceof TypeError) return 400;
      throw error;
    }
    return this.db.transaction(async (tx) => {
      if (!(await lockOwner(tx, owner.data))) return 403;
      return write(tx, owner.data, command, this.availableModules);
    });
  }

  // This is the future WEB presentation search entry point. Global inbox
  // remains available; linked/archived inbox items are already excluded by
  // the common search query. Hidden/unavailable source is never queried.
  // Existing routes are NOT wired to this service in this private foundation.
  // Return preference version so an eventual client can discard a response
  // that was in flight before a newer hide action, including on another tab.
  async search(actor: string, input: unknown): Promise<PreferenceSearch | 400 | 403> {
    if (process.env.NODE_ENV === "production") return 403;
    const owner = z.uuid().toLowerCase().safeParse(actor);
    if (!owner.success) return 403;
    const parsed = searchInput.safeParse(input);
    if (!parsed.success) return 400;
    return this.db.transaction(async (tx) => {
      if (!(await lockOwner(tx, owner.data))) return 403;
      const { preferences } = await current(tx, owner.data);
      const navigation = preferencesNavigation(preferences, this.availableModules);
      const section = parsed.data.section;
      if (section !== "inbox" && navigation.modules[section] !== "visible")
        return {
          preferences_version: preferences.version,
          page: { items: [], more: false },
        };
      return {
        preferences_version: preferences.version,
        page: searchOutput.parse(await search(tx, owner.data, parsed.data)),
      };
    });
  }
}

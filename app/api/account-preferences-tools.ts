import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { preferenceGroups, preferenceModules, globalPreferencePages, parsePreferencesPatch } from "../contracts/account-preferences";
import type { Actor } from "./task-service";
import { AccountPreferencesService, preferenceScopes } from "./account-preferences-service";

const group = z.enum(preferenceGroups), module = z.enum(preferenceModules);
const version = z.int().min(1).max(2147483647);
const preference = z.strictObject({
  schema_version: z.literal(1), version,
  hidden_modules: z.array(module).max(preferenceModules.length),
  group_order: z.array(group).length(preferenceGroups.length),
});
const navigation = z.strictObject({
  global_pages: z.array(z.enum(globalPreferencePages)).length(globalPreferencePages.length),
  modules: z.record(module, z.enum(["visible", "hidden", "unavailable"])),
  visible_modules: z.array(module).max(preferenceModules.length),
  visible_groups: z.array(group).max(preferenceGroups.length),
  mobile_quick_groups: z.array(group).max(3),
  more_groups: z.array(group).max(preferenceGroups.length),
});
const readOutput = z.strictObject({
  preferences: preference,
  available_modules: z.array(module).max(preferenceModules.length),
  navigation,
});
const patchInput = z.strictObject({
  key: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  version,
  changes: z.strictObject({
    // Explicit strict keys: partialRecord can discard an own JSON
    // "__proto__" key before the canonical validator sees it.
    module_visibility: z.strictObject(Object.fromEntries(
      preferenceModules.map((name) => [name, z.boolean().optional()]),
    )).optional(),
    group_order: z.array(group).length(preferenceGroups.length).optional(),
  }),
});
const patchOutput = z.strictObject({
  status: z.enum(["changed", "unchanged"]),
  preferences: preference,
});
const error = (text: string) => ({
  isError: true as const,
  content: [{ type: "text" as const, text }],
});
function success<T extends Record<string, unknown>>(value: T) {
  return {
    structuredContent: value,
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

export function registerPreferences(server: McpServer, actor: Actor, service: AccountPreferencesService) {
  if (process.env.NODE_ENV === "production") return;
  if (actor.permissions.includes(preferenceScopes[0])) {
    server.registerTool("preferences_get", {
      description: "Read this account's presentation preferences and trusted availability. Hidden is not deleted or revoked.",
      inputSchema: z.strictObject({}),
      outputSchema: readOutput,
      annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
    }, async () => {
      try {
        const result = await service.mcpRead(actor);
        return typeof result === "number" ? error("FORBIDDEN") : success(readOutput.parse(result));
      } catch {
        return error("REQUEST_FAILED");
      }
    });
  }
  if (actor.permissions.includes(preferenceScopes[1])) {
    server.registerTool("preferences_patch", {
      description: "Change only this account's display preferences, not records or permissions. Use the current version and a new UUID key; reuse only for identical retries. Read again after success or conflict. Available modules are determined by the server.",
      inputSchema: patchInput,
      outputSchema: patchOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    }, async (args) => {
      try {
        // Use the canonical pure contract, including group permutation,
        // nonempty changes and no unknown fields, before entering the service.
        let command;
        try {
          command = parsePreferencesPatch({ action: "patch", ...args });
        } catch {
          return error("INVALID_INPUT");
        }
        const result = await service.mcpPatch(actor, command);
        if (typeof result === "number")
          return error(result === 400 ? "INVALID_INPUT" : result === 403 ? "FORBIDDEN" : "CONFLICT");
        if (result.status !== "changed" && result.status !== "unchanged")
          return error(result.status === "stale" ? "STALE_VERSION" : result.status === "unavailable_module" ? "UNAVAILABLE_MODULE" : "VERSION_EXHAUSTED");
        return success(patchOutput.parse(result));
      } catch {
        return error("REQUEST_FAILED");
      }
    });
  }
}

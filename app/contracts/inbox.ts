import { z } from "zod";
const key = z.uuid(),
  ref = { key, id: z.uuid(), version: z.int().positive() };
const text = z.string().trim().min(1).max(4000);
const title = z.string().trim().min(1).max(160);
const day = z.iso.date().refine((s) => s > "0000-12-31");
export const inboxItem = z.strictObject({
  id: z.uuid(),
  version: z.int().positive(),
  text,
  created_at: z.string(),
  archived: z.boolean(),
});
export type InboxItem = z.infer<typeof inboxItem>;
export const inboxInputs = {
  list: z.strictObject({
    archived: z.boolean().default(false),
    limit: z.int().min(1).max(50).default(20),
    offset: z.int().min(0).max(100000).default(0),
  }),
  get: z.strictObject({ id: z.uuid() }),
  create: z.strictObject({ key, text }),
  edit: z.strictObject({ ...ref, text }),
  archive: z.strictObject(ref),
  restore: z.strictObject(ref),
  route_task: z.strictObject({
    ...ref,
    day,
    title: title.optional(),
    show_on_calendar: z.boolean().default(false),
  }),
  route_journal: z.strictObject({
    ...ref,
    day,
    title: title.optional(),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
  }),
};
export const inboxCommand = z.discriminatedUnion("action", [
  inboxInputs.create.extend({ action: z.literal("create") }),
  inboxInputs.edit.extend({ action: z.literal("edit") }),
  inboxInputs.archive.extend({ action: z.literal("archive") }),
  inboxInputs.restore.extend({ action: z.literal("restore") }),
  inboxInputs.route_task.extend({ action: z.literal("route_task") }),
  inboxInputs.route_journal.extend({ action: z.literal("route_journal") }),
]);
export const inboxResult = z.strictObject({
  id: z.uuid(),
  version: z.int().positive(),
  target: z.enum(["task", "journal"]).optional(),
  targetId: z.uuid().optional(),
  targetVersion: z.int().positive().optional(),
});
export type InboxCommand = z.infer<typeof inboxCommand>;
export type InboxResult = z.infer<typeof inboxResult>;
export type InboxOperation =
  | InboxCommand
  | ({ action: "list" } & z.infer<typeof inboxInputs.list>)
  | { action: "get"; id: string };

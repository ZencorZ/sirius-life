import { z } from "zod";
export const tones = ["Тяжело", "Грустно", "Ровно", "Хорошо", "Отлично"];
export const day = z.iso.date().refine((d) => d > "0000-12-31");
const mood = z.int().min(0).max(4).nullable();
const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();
const title = z.string().trim().min(1).max(160).nullable();
const text = z.string().trim().min(1).max(4000);
const ref = { id: z.uuid(), version: z.int().positive() };
const mark = z.strictObject({ mood, moodVersion: z.int().nonnegative() });
export const entry = z.strictObject({
  ...ref,
  title,
  text,
  day,
  time: clock,
  ...mark.shape,
});
export type Entry = z.infer<typeof entry>;
export type Mark = z.infer<typeof mark>;
const key = z.uuid();
const data = {
  key,
  title: title.optional(),
  time: clock.optional(),
  day,
  text,
  mark: mark.optional(),
};
export const journalInputs = {
  list: z.strictObject({
    day: day.optional(),
    offset: z.int().min(0).max(100000).default(0),
    limit: z.int().min(1).max(50).default(20),
  }),
  get: z.strictObject({ id: ref.id }),
  create: z.strictObject(data),
  edit: z.strictObject({
    ...ref,
    key,
    title: title.optional(),
    time: clock.optional(),
    day: day.optional(),
    text: text.optional(),
    mark: mark.optional(),
  }),
  mood: z.strictObject({ key, day, ...mark.shape }),
  propose_delete: z.strictObject({ key, ...ref }),
};
export const journalCommand = z.discriminatedUnion("action", [
  journalInputs.create.extend({ action: z.literal("create") }),
  journalInputs.edit.extend({ action: z.literal("edit") }),
  journalInputs.mood.extend({ action: z.literal("mood") }),
  journalInputs.propose_delete.extend({ action: z.literal("propose_delete") }),
]);
export type JournalCommand = z.infer<typeof journalCommand>;
export type Operation =
  | JournalCommand
  | ({ action: "list" } & z.infer<typeof journalInputs.list>)
  | { action: "get"; id: string };
export const journalResult = z.strictObject({
  id: z.uuid().optional(),
  version: z.int().positive().optional(),
  day: day.optional(),
  moodVersion: z.int().nonnegative().optional(),
  proposal: z.uuid().optional(),
});
export type Snapshot = { entries: Entry[]; marks: (Mark & { day: string })[] };

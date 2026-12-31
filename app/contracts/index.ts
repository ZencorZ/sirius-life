import { z } from "zod";
export const fields = {
  title: z.string().trim().min(1).max(160),
  day: z.iso.date().refine((s) => s > "0000-12-31"),
  show_on_calendar: z.boolean(),
};
export const current = { id: z.uuid(), version: z.int().positive() };
export const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), ...fields }),
  z.strictObject({ action: z.literal("edit"), ...current, ...fields }),
  z.strictObject({
    action: z.enum(["complete", "reopen", "delete"]),
    ...current,
  }),
]);
export type Command = z.infer<typeof command>;
export type Task = z.infer<ReturnType<typeof taskFields>> & {
  id: string;
  version: number;
  completed_at: string | null;
  details: string | null;
};
function taskFields() {
  return z.object(fields);
}
export function localDay(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export * from "./journal";
export * from "./inbox";
export * from "./search";

export * from "./recurrence";
export * from "./recurring-task";

export * from "./habit";

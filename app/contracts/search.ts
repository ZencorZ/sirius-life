import { z } from "zod";
export const sections = ["tasks", "journal", "inbox"] as const;
export const searchInput = z.strictObject({
  section: z.enum(sections),
  query: z
    .string()
    .max(160)
    .trim()
    .min(1)
    .refine((q) => !q.includes("\0") && encodeSafe(q)),
  limit: z.int().min(1).max(25).default(8),
  offset: z.int().min(0).max(100000).default(0),
});
function encodeSafe(q: string) {
  try {
    encodeURIComponent(q);
    return true;
  } catch {
    return false;
  }
}
export type SearchInput = z.infer<typeof searchInput>;
export const searchOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      title: z.string(),
      excerpt: z.string(),
      day: z.string().nullable(),
    }),
  ),
  more: z.boolean(),
});
export type SearchPage = z.infer<typeof searchOutput>;

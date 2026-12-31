import { z } from "zod";

// Pure planning only. No provider, OAuth, storage, clock, or network access.
const uuid = z.uuid().toLowerCase();
const day = z.iso.date().refine((value) => value > "0000-12-31");
const instant = z.iso
  .datetime({ precision: 3 })
  .refine((value) => value > "0000-12-31");
const zone = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      const canonical = new Intl.DateTimeFormat("en", {
        timeZone: value,
      }).resolvedOptions().timeZone;
      return (
        (canonical === "UTC" || canonical.includes("/")) && !/^[+-]/.test(value)
      );
    } catch {
      return false;
    }
  })
  .transform(
    (value) =>
      new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
        .timeZone,
  );
const source = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.enum(["plan", "task", "deadline", "shift", "important_date"]),
    id: uuid,
  }),
  z.strictObject({
    kind: z.literal("recurring_task"),
    id: uuid,
    original_day: day,
  }),
]);
const time = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("all_day"),
      start_day: day,
      end_day_exclusive: day,
    })
    .refine((value) => value.start_day < value.end_day_exclusive),
  z
    .strictObject({
      kind: z.literal("timed"),
      start_utc: instant,
      end_utc: instant,
      time_zone: zone,
    })
    .refine((value) => Date.parse(value.start_utc) < Date.parse(value.end_utc)),
]);
export const calendarExportPlan = z.strictObject({
  source,
  // This is a separate, explicit export choice, not implicit local visibility.
  export_enabled: z.boolean(),
  show_on_calendar: z.literal(true),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((s) => {
      try {
        encodeURIComponent(s);
        return !s.includes("\0");
      } catch {
        return false;
      }
    }),
  time,
});
export type CalendarExportPlan = z.infer<typeof calendarExportPlan>;
export type CalendarSource = z.infer<typeof source>;

export function calendarSourceKey(value: unknown): string {
  const ref = source.parse(value);
  return ref.kind === "recurring_task"
    ? `${ref.kind}:${ref.id}:${ref.original_day}`
    : `${ref.kind}:${ref.id}`;
}

export function googleEventId(mappingId: unknown): string {
  // Google client-assigned IDs use base32hex; UUID hex is a valid subset.
  return "sl" + uuid.parse(mappingId).replaceAll("-", "");
}

export function mapGoogleEvent(mappingId: unknown, input: unknown) {
  const id = uuid.parse(mappingId);
  const plan = calendarExportPlan.parse(input);
  if (!plan.export_enabled) return null;
  const { time } = plan;
  const [start, end] =
    time.kind === "all_day"
      ? [{ date: time.start_day }, { date: time.end_day_exclusive }]
      : [
          { dateTime: time.start_utc, timeZone: time.time_zone },
          { dateTime: time.end_utc, timeZone: time.time_zone },
        ];
  // No description, location, attendees, attachments, notes or local IDs.
  return {
    id: googleEventId(id),
    summary: plan.summary,
    start,
    end,
    extendedProperties: { private: { siriusMapping: id } },
  };
}

const opaque = z
  .string()
  .min(1)
  .max(8192)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const calendarId = opaque.max(1024);
const remoteEventId = z.string().regex(/^[0-9a-v]{5,1024}$/);
// Opaque identifiers are not authentication. Adapter must establish selected
// calendar access and exact event lookup from provider responses.
export const existingLink = z.strictObject({
  mappingId: uuid,
  calendarId,
  etag: opaque.nullable(),
});
const observationIdentity = { calendarId, eventId: remoteEventId };
export const remoteObservation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unread") }),
  z.strictObject({
    kind: z.literal("missing"),
    ...observationIdentity,
    calendarAccessConfirmed: z.literal(true),
  }),
  z.strictObject({ kind: z.literal("cancelled"), ...observationIdentity }),
  z.strictObject({
    kind: z.literal("unavailable"),
    ...observationIdentity,
    reason: z.enum([
      "ambiguous_not_found",
      "calendar_missing",
      "permission_denied",
      "unknown",
    ]),
  }),
  z.strictObject({
    kind: z.literal("present"),
    ...observationIdentity,
    mappingId: uuid.nullable(),
    etag: opaque,
    matchesDesired: z.boolean(),
  }),
]);
export const desiredAction = z.enum(["upsert", "withdraw", "no_decision"]);
export type ExistingLink = z.infer<typeof existingLink>;
export type RemoteObservation = z.infer<typeof remoteObservation>;
export type Desired = z.infer<typeof desiredAction>;
export type CalendarAction =
  | { action: "none" | "conflict" | "inspect" | "insert" }
  | { action: "acknowledge" | "update" | "delete"; etag: string };

// The caller must load an owner/connection-scoped link and observe the remote
// row on its selected calendar; absence outside a projection means no_decision.
// matchesDesired is an adapter's normalized content comparison, not client input.
export function planGoogleAction(
  rawLink: unknown,
  rawDesired: unknown,
  rawRemote: unknown,
): CalendarAction {
  const link = existingLink.parse(rawLink);
  const desired = desiredAction.parse(rawDesired);
  const remote = remoteObservation.parse(rawRemote);
  const eventId = googleEventId(link.mappingId);
  if (desired === "no_decision") return { action: "none" };
  if (remote.kind === "unread") return { action: "inspect" };
  if (
    remote.calendarId !== link.calendarId ||
    remote.eventId !== eventId ||
    remote.kind === "unavailable"
  )
    return { action: "conflict" };
  if (remote.kind === "missing" || remote.kind === "cancelled") {
    if (desired === "withdraw") return { action: "none" };
    // Never resurrect a previously acknowledged external deletion.
    return {
      action:
        remote.kind === "missing" && link.etag === null ? "insert" : "conflict",
    };
  }
  if (remote.mappingId !== link.mappingId) return { action: "conflict" };
  // Only accept an ambiguous prior successful insert if content matches.
  if (link.etag === null) {
    return desired === "upsert" && remote.matchesDesired
      ? { action: "acknowledge", etag: remote.etag }
      : { action: "conflict" };
  }
  // An external revision is never overwritten, even if mapped fields coincide.
  if (remote.etag !== link.etag) return { action: "conflict" };
  if (desired === "withdraw") return { action: "delete", etag: remote.etag };
  return {
    action: remote.matchesDesired ? "acknowledge" : "update",
    etag: remote.etag,
  };
}

// Bounded per staged run, never silently evict previously seen tokens.
export const MAX_SYNC_PAGE_TOKENS = 1000;
export const syncCursor = z
  .strictObject({
    syncToken: opaque.nullable(),
    pageToken: opaque.nullable(),
    seenPageTokens: z.array(opaque).max(MAX_SYNC_PAGE_TOKENS),
  })
  .refine(
    ({ pageToken, seenPageTokens }) =>
      new Set(seenPageTokens).size === seenPageTokens.length &&
      (pageToken === null
        ? seenPageTokens.length === 0
        : seenPageTokens.at(-1) === pageToken),
  );
export const syncResult = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), nextPageToken: opaque }),
  z.strictObject({ kind: z.literal("complete"), nextSyncToken: opaque }),
  z.strictObject({ kind: z.literal("expired") }),
]);
export type SyncCursor = z.infer<typeof syncCursor>;
export type SyncResult = z.infer<typeof syncResult>;

// A staged batch is acknowledged only on the last page. Caller persists the
// cursor with staged changes transactionally, never replacing durable token
// until all pages/observations are committed. 410 resets only remote cache.
export function advanceSyncCursor(
  rawCursor: unknown,
  rawResult: unknown,
): { cursor: SyncCursor; effect: "stage" | "commit" | "reset_remote_cache" } {
  const cursor = syncCursor.parse(rawCursor);
  const result = syncResult.parse(rawResult);
  if (result.kind === "expired") {
    return {
      cursor: { syncToken: null, pageToken: null, seenPageTokens: [] },
      effect: "reset_remote_cache",
    };
  }
  if (result.kind === "page") {
    if (cursor.seenPageTokens.includes(result.nextPageToken))
      throw new Error("Repeated page token");
    if (cursor.seenPageTokens.length >= MAX_SYNC_PAGE_TOKENS)
      throw new Error("Staged page token capacity exceeded");
    return {
      cursor: {
        ...cursor,
        pageToken: result.nextPageToken,
        seenPageTokens: [...cursor.seenPageTokens, result.nextPageToken],
      },
      effect: "stage",
    };
  }
  return {
    cursor: {
      syncToken: result.nextSyncToken,
      pageToken: null,
      seenPageTokens: [],
    },
    effect: "commit",
  };
}

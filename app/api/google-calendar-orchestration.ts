import { z } from "zod";
import {
  advanceSyncCursor,
  calendarExportPlan,
  calendarSourceKey,
  googleEventId,
  mapGoogleEvent,
  planGoogleAction,
  remoteObservation,
  syncResult,
  type RemoteObservation,
  type SyncCursor,
} from "./google-calendar-contract";

// Synthetic reference only. No real provider, authorization, DB or runtime wiring.
const uuid = z.uuid().toLowerCase();
const millis = z
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 86400000);
const connectionSchema = z.strictObject({
  ownerId: uuid,
  connectionId: uuid,
  calendarId: z.string().min(1).max(1024),
  appCreated: z.literal(true),
  consentExpiresAt: millis,
});
export type Connection = z.infer<typeof connectionSchema> & {
  generation: number;
  status: "active" | "disconnected" | "revoked" | "paused";
};
type Payload = NonNullable<ReturnType<typeof mapGoogleEvent>>;
type DispatchKind = "insert" | "update" | "delete";
type Dispatch = {
  kind: DispatchKind;
  revision: number;
  lease: number;
  status: "inflight" | "unknown";
};
export type Job = {
  ownerId: string;
  connectionId: string;
  generation: number;
  sourceKey: string;
  mappingId: string;
  calendarId: string;
  revision: number;
  payload: Payload | null;
  etag: string | null;
  dispatch: Dispatch | null;
  state: "pending" | "done" | "conflict";
  attempts: number;
  retryAt: number;
  lease: number;
  claimedAt: number;
  leaseUntil: number;
};
type Claim = Readonly<Job>;
type Outcome = {
  state: "done" | "conflict" | "pending";
  etag?: string;
  retryAt?: number;
  dispatch?: "clear" | "unknown";
};
export const LEASE_MS = 60_000;
const emptyCursor = (): SyncCursor => ({
  syncToken: null,
  pageToken: null,
  seenPageTokens: [],
});
type SyncState = {
  cursor: SyncCursor;
  committed: Map<string, RemoteObservation>;
  staged: Map<string, RemoteObservation>;
  version: number;
  retryAt: number;
  attempts: number;
  leaseUntil: number;
  claimedAt: number;
};
type SyncClaim = {
  connection: Connection;
  version: number;
  cursor: SyncCursor;
  claimedAt: number;
  attempts: number;
};

// Durable implementation must make all claim/fence/settle operations atomic in
// storage. This memory reference intentionally does not promise restart durability.
export interface CalendarOutbox {
  claim(ownerId: string, connectionId: string, now: number): Claim | null;
  valid(claim: Claim, now: number): boolean;
  beginDispatch(claim: Claim, kind: DispatchKind, now: number): boolean;
  settle(claim: Claim, outcome: Outcome, now: number): boolean;
  stop(
    ownerId: string,
    connectionId: string,
    generation: number,
    status: "revoked" | "paused",
  ): boolean;
  claimSync(
    ownerId: string,
    connectionId: string,
    now: number,
  ): SyncClaim | null;
  validSync(claim: SyncClaim, now: number): boolean;
  settleSync(claim: SyncClaim, page: unknown, now: number): boolean;
  deferSync(claim: SyncClaim, retryAt: number, now: number): boolean;
}
type Lookup = {
  ownerId: string;
  connectionId: string;
  generation: number;
  calendarId: string;
  eventId: string;
};
export type ProviderError = {
  kind: "transient" | "unauthorized" | "forbidden" | "precondition" | "exists";
};
export type ProviderReply<T> = { kind: "ok"; value: T } | ProviderError;
type Deleted = { calendarId: string; eventId: string; deleted: true };
type SyncPage = { result: unknown; observations: unknown[] };
export interface SyntheticProvider {
  observe(
    target: Lookup,
    desired: Payload | null,
  ): Promise<ProviderReply<unknown>>;
  insert(target: Lookup, payload: Payload): Promise<ProviderReply<unknown>>;
  update(
    target: Lookup,
    payload: Payload,
    ifMatch: string,
  ): Promise<ProviderReply<unknown>>;
  delete(target: Lookup, ifMatch: string): Promise<ProviderReply<Deleted>>;
  list(
    connection: Readonly<Connection>,
    cursor: SyncCursor,
  ): Promise<ProviderReply<SyncPage>>;
}
const copy = <T>(value: T): T => structuredClone(value);
const connKey = (ownerId: string, connectionId: string) =>
  ownerId + ":" + connectionId;
const jobKey = (link: Job) =>
  connKey(link.ownerId, link.connectionId) + ":" + link.sourceKey;
const validNow = (value: number) => millis.parse(value);
const backoff = (attempt: number) =>
  Math.min(300_000, 1000 * 2 ** Math.min(attempt - 1, 8));

export class MemoryCalendarOutbox implements CalendarOutbox {
  #connections = new Map<string, Connection>();
  #jobs = new Map<string, Job>();
  #sync = new Map<string, SyncState>();
  connect(input: unknown): Connection {
    const row = connectionSchema.parse(input);
    // Do not share or reassign a selected calendar even across Sirius owners.
    if (
      [...this.#connections.values()].some(
        (c) =>
          c.connectionId === row.connectionId ||
          c.calendarId === row.calendarId,
      )
    )
      throw new Error("Connection or calendar already bound");
    const connection: Connection = { ...row, generation: 1, status: "active" };
    const key = connKey(row.ownerId, row.connectionId);
    this.#connections.set(key, connection);
    this.#sync.set(key, {
      cursor: emptyCursor(),
      committed: new Map(),
      staged: new Map(),
      version: 0,
      retryAt: 0,
      attempts: 0,
      leaseUntil: 0,
      claimedAt: 0,
    });
    return copy(connection);
  }
  connection(ownerId: string, connectionId: string) {
    const row = this.#connections.get(connKey(ownerId, connectionId));
    return row && copy(row);
  }
  #active(ownerId: string, connectionId: string, now: number) {
    const row = this.#connections.get(connKey(ownerId, connectionId));
    return row?.status === "active" && validNow(now) < row.consentExpiresAt
      ? row
      : null;
  }
  disconnect(ownerId: string, connectionId: string): boolean {
    const row = this.#connections.get(connKey(ownerId, connectionId));
    if (!row) return false;
    if (row.status !== "disconnected") {
      row.status = "disconnected";
      row.generation++;
    }
    // Keep link history, purge provider cache, never delete remotely.
    const state = this.#sync.get(connKey(ownerId, connectionId))!;
    state.staged.clear();
    state.committed.clear();
    state.cursor = emptyCursor();
    state.version++;
    state.leaseUntil = 0;
    return true;
  }
  stop(
    ownerId: string,
    connectionId: string,
    generation: number,
    status: "revoked" | "paused",
  ) {
    const row = this.#connections.get(connKey(ownerId, connectionId));
    if (!row || row.status !== "active" || row.generation !== generation)
      return false;
    row.status = status;
    row.generation++;
    const state = this.#sync.get(connKey(ownerId, connectionId))!;
    state.staged.clear();
    if (status === "revoked") {
      state.committed.clear();
      state.cursor = emptyCursor();
    } else {
      // Pausing an invalid stage preserves the acknowledged cache/token.
      state.cursor = {
        syncToken: state.cursor.syncToken,
        pageToken: null,
        seenPageTokens: [],
      };
    }
    state.version++;
    state.leaseUntil = 0;
    return true;
  }
  // Trusted domain adapter supplies real current revision/source after owner auth;
  // no job from hidden, opted-out, unsupported or absence-only projection.
  enqueue(
    ownerId: string,
    connectionId: string,
    rawPlan: unknown,
    mappingId: string,
    revision: number,
    now: number,
  ): Job | null {
    const connection = this.#active(ownerId, connectionId, now);
    if (!connection) throw new Error("Connection inactive");
    const plan = calendarExportPlan.parse(rawPlan);
    const payload = mapGoogleEvent(mappingId, plan);
    if (!payload) return null;
    return this.#schedule(
      connection,
      calendarSourceKey(plan.source),
      uuid.parse(mappingId),
      revision,
      payload,
      now,
    );
  }
  withdraw(
    ownerId: string,
    connectionId: string,
    sourceKey: string,
    revision: number,
    now: number,
  ): Job | null {
    const connection = this.#active(ownerId, connectionId, now);
    if (!connection) throw new Error("Connection inactive");
    const prior = this.#jobs.get(
      connKey(ownerId, connectionId) + ":" + sourceKey,
    );
    if (!prior) return null; // Only an explicitly linked source can be withdrawn.
    return this.#schedule(
      connection,
      sourceKey,
      prior.mappingId,
      revision,
      null,
      now,
    );
  }
  #schedule(
    connection: Connection,
    sourceKey: string,
    mappingId: string,
    revision: number,
    payload: Payload | null,
    now: number,
  ): Job {
    z.int().positive().parse(revision);
    const key =
      connKey(connection.ownerId, connection.connectionId) + ":" + sourceKey;
    const prior = this.#jobs.get(key);
    if (
      [...this.#jobs.values()].some(
        (j) => j.mappingId === mappingId && jobKey(j) !== key,
      )
    )
      throw new Error("Mapping already bound");
    if (prior) {
      // No implicit revival of an acknowledged withdrawal, nor conflict overwrite.
      if (
        prior.mappingId !== mappingId ||
        prior.generation !== connection.generation ||
        revision < prior.revision
      )
        throw new Error("Mapping/revision conflict");
      if (revision === prior.revision) {
        if (JSON.stringify(prior.payload) !== JSON.stringify(payload))
          throw new Error("Revision content conflict");
        return copy(prior);
      }
      if (
        prior.state === "conflict" ||
        (prior.state === "done" && prior.payload === null && payload !== null)
      )
        throw new Error("Mapping/revision conflict");
      // A newer source revision fences a prior lease immediately. If its remote
      // request already dispatched, reconciliation is conservative on observation.
    }
    const job: Job = {
      ownerId: connection.ownerId,
      connectionId: connection.connectionId,
      generation: connection.generation,
      calendarId: connection.calendarId,
      sourceKey,
      mappingId,
      revision,
      payload,
      etag: prior?.etag ?? null,
      dispatch: prior?.dispatch ?? null,
      state: "pending",
      attempts: 0,
      retryAt: now,
      lease: prior?.lease ?? 0,
      claimedAt: 0,
      leaseUntil: 0,
    };
    this.#jobs.set(key, job);
    return copy(job);
  }
  job(ownerId: string, connectionId: string, sourceKey: string) {
    const row = this.#jobs.get(
      connKey(ownerId, connectionId) + ":" + sourceKey,
    );
    return row && copy(row);
  }
  claim(ownerId: string, connectionId: string, now: number): Claim | null {
    const connection = this.#active(ownerId, connectionId, now);
    if (!connection) return null;
    const job = [...this.#jobs.values()].find(
      (j) =>
        j.ownerId === ownerId &&
        j.connectionId === connectionId &&
        j.generation === connection.generation &&
        j.state === "pending" &&
        j.retryAt <= now &&
        j.leaseUntil <= now,
    );
    if (!job) return null;
    job.lease++;
    job.attempts++;
    job.claimedAt = now;
    job.leaseUntil = now + LEASE_MS;
    return copy(job);
  }
  valid(claim: Claim, now: number) {
    const row = this.#active(claim.ownerId, claim.connectionId, now);
    const job = this.#jobs.get(jobKey(claim));
    return (
      !!row &&
      row.generation === claim.generation &&
      row.calendarId === claim.calendarId &&
      !!job &&
      job.revision === claim.revision &&
      job.lease === claim.lease &&
      job.mappingId === claim.mappingId &&
      job.generation === claim.generation &&
      job.calendarId === claim.calendarId &&
      job.claimedAt === claim.claimedAt &&
      job.leaseUntil === claim.leaseUntil &&
      job.state === "pending" &&
      job.claimedAt <= now &&
      now < job.leaseUntil
    );
  }
  beginDispatch(claim: Claim, kind: DispatchKind, now: number) {
    if (!this.valid(claim, now)) return false;
    const job = this.#jobs.get(jobKey(claim))!;
    if (job.dispatch !== null) return false;
    job.dispatch = {
      kind,
      revision: claim.revision,
      lease: claim.lease,
      status: "inflight",
    };
    return true;
  }
  settle(claim: Claim, outcome: Outcome, now: number) {
    if (!this.valid(claim, now)) return false;
    const job = this.#jobs.get(jobKey(claim))!;
    // No silent done while a dispatch might still modify the remote resource.
    if (
      outcome.state === "done" &&
      job.dispatch !== null &&
      outcome.dispatch !== "clear"
    )
      return false;
    if (outcome.dispatch === "unknown") {
      if (
        job.dispatch?.revision !== claim.revision ||
        job.dispatch.lease !== claim.lease
      )
        return false;
      job.dispatch = { ...job.dispatch, status: "unknown" };
    } else if (outcome.dispatch === "clear") {
      if (job.dispatch?.revision !== claim.revision) return false;
      job.dispatch = null;
    }
    job.state = outcome.state;
    job.leaseUntil = 0;
    if (outcome.etag !== undefined) job.etag = outcome.etag;
    if (outcome.retryAt !== undefined) job.retryAt = outcome.retryAt;
    return true;
  }
  claimSync(
    ownerId: string,
    connectionId: string,
    now: number,
  ): SyncClaim | null {
    const connection = this.#active(ownerId, connectionId, now);
    const state = this.#sync.get(connKey(ownerId, connectionId));
    if (!connection || !state || state.retryAt > now || state.leaseUntil > now)
      return null;
    state.version++;
    state.attempts++;
    state.claimedAt = now;
    state.leaseUntil = now + LEASE_MS;
    return {
      connection: copy(connection),
      version: state.version,
      cursor: copy(state.cursor),
      claimedAt: now,
      attempts: state.attempts,
    };
  }
  #syncValid(claim: SyncClaim, now: number) {
    const c = claim.connection,
      row = this.#active(c.ownerId, c.connectionId, now),
      state = this.#sync.get(connKey(c.ownerId, c.connectionId));
    return row?.generation === c.generation &&
      state?.version === claim.version &&
      state.claimedAt <= now &&
      now < state.leaseUntil
      ? state
      : null;
  }
  validSync(claim: SyncClaim, now: number): boolean {
    return !!this.#syncValid(claim, now);
  }
  settleSync(claim: SyncClaim, rawPage: unknown, now: number): boolean {
    const state = this.#syncValid(claim, now);
    if (!state) return false;
    const page = z
      .strictObject({
        result: syncResult,
        observations: z.array(remoteObservation).max(250),
      })
      .parse(rawPage);
    const next = advanceSyncCursor(state.cursor, page.result);
    // Entire page validated before mutation; never accept other calendar data.
    const observations = page.observations.filter((o) => o.kind !== "unread");
    if (
      observations.length !== page.observations.length ||
      observations.some(
        (o) =>
          o.calendarId !== claim.connection.calendarId ||
          o.kind === "unavailable",
      )
    )
      throw new Error("Invalid observation page");
    if (next.effect === "reset_remote_cache" && observations.length)
      throw new Error("Invalid reset payload");
    if (next.effect === "reset_remote_cache") {
      state.staged.clear();
      state.committed.clear();
    } else {
      const proposed = new Map(state.staged);
      for (const row of observations) proposed.set(row.eventId, row);
      if (proposed.size > 50_000) throw new Error("Staging capacity exceeded");
      if (next.effect === "commit") {
        // Full sync replaces provider cache; incremental applies only observed deltas.
        const committed =
          state.cursor.syncToken === null
            ? new Map<string, RemoteObservation>()
            : new Map(state.committed);
        for (const [id, value] of proposed) committed.set(id, value);
        if (committed.size > 50_000) throw new Error("Cache capacity exceeded");
        state.committed = committed;
        state.staged.clear();
      } else state.staged = proposed;
    }
    state.cursor = next.cursor;
    state.leaseUntil = 0;
    state.attempts = 0;
    state.retryAt = 0;
    return true;
  }
  deferSync(claim: SyncClaim, retryAt: number, now: number): boolean {
    const state = this.#syncValid(claim, now);
    if (!state) return false;
    state.leaseUntil = 0;
    state.retryAt = retryAt;
    return true;
  }
  cache(ownerId: string, connectionId: string) {
    const state = this.#sync.get(connKey(ownerId, connectionId));
    return (
      state && {
        cursor: copy(state.cursor),
        committed: copy([...state.committed.values()]),
        staged: copy([...state.staged.values()]),
      }
    );
  }
}

export async function runExport(
  store: CalendarOutbox,
  provider: SyntheticProvider,
  ownerId: string,
  connectionId: string,
  clock: () => number,
) {
  const claim = store.claim(ownerId, connectionId, validNow(clock()));
  if (!claim) return "idle";
  const now = () => validNow(clock());
  const settle = (outcome: Outcome) =>
    store.settle(claim, outcome, now()) ? outcome.state : "stale";
  let dispatched: DispatchKind | null = null;
  const error = (reply: ProviderError) => {
    if (!store.valid(claim, now())) return "stale";
    if (reply.kind === "unauthorized" || reply.kind === "forbidden")
      return store.stop(
        ownerId,
        connectionId,
        claim.generation,
        reply.kind === "unauthorized" ? "revoked" : "paused",
      )
        ? "stopped"
        : "stale";
    if (
      (reply.kind === "transient" || reply.kind === "exists") &&
      claim.attempts < 8
    )
      return settle({
        state: "pending",
        retryAt: now() + backoff(claim.attempts),
        ...(dispatched
          ? {
              dispatch:
                reply.kind === "exists" && dispatched === "insert"
                  ? "clear"
                  : "unknown",
            }
          : {}),
      });
    return settle({
      state: "conflict",
      ...(dispatched && reply.kind === "precondition"
        ? { dispatch: "clear" }
        : {}),
    });
  };
  const target: Lookup = {
    ownerId,
    connectionId,
    generation: claim.generation,
    calendarId: claim.calendarId,
    eventId: googleEventId(claim.mappingId),
  };
  const link = {
    mappingId: claim.mappingId,
    calendarId: claim.calendarId,
    etag: claim.etag,
  };
  const desired = claim.payload ? "upsert" : "withdraw";
  // A thrown adapter call may have succeeded remotely; retry via observation,
  // never by sending a blind second write.
  try {
    const observed = await provider.observe(target, claim.payload);
    if (!store.valid(claim, now())) return "stale";
    if (observed.kind !== "ok") return error(observed);
    const action = planGoogleAction(link, desired, observed.value);
    if (claim.dispatch !== null) {
      // Only a positively verified same-revision ambiguous insert may recover.
      // An in-flight marker from an expired/superseded lease can still commit
      // later. Never finish withdrawal/missing or dispatch any second write.
      if (
        claim.dispatch.status === "unknown" &&
        claim.dispatch.revision === claim.revision &&
        claim.dispatch.kind === "insert" &&
        action.action === "acknowledge"
      )
        return settle({ state: "done", etag: action.etag, dispatch: "clear" });
      return settle({ state: "conflict" });
    }
    if (action.action === "conflict" || action.action === "inspect")
      return settle({ state: "conflict" });
    if (action.action === "none") return settle({ state: "done" });
    if (action.action === "acknowledge")
      return settle({ state: "done", etag: action.etag });
    if (!store.valid(claim, now())) return "stale";
    if (
      action.action !== "insert" &&
      action.action !== "update" &&
      action.action !== "delete"
    )
      return settle({ state: "conflict" });
    if (!store.beginDispatch(claim, action.action, now())) return "stale";
    dispatched = action.action;
    if (action.action === "delete") {
      const result = await provider.delete(target, action.etag);
      if (!store.valid(claim, now())) return "stale";
      if (result.kind !== "ok") return error(result);
      if (
        result.value?.deleted !== true ||
        result.value.calendarId !== target.calendarId ||
        result.value.eventId !== target.eventId
      )
        return settle({ state: "conflict" });
      return settle({ state: "done", dispatch: "clear" });
    }
    if (!claim.payload) return settle({ state: "conflict" });
    const result =
      action.action === "insert"
        ? await provider.insert(target, claim.payload)
        : action.action === "update"
          ? await provider.update(target, claim.payload, action.etag)
          : null;
    if (!store.valid(claim, now())) return "stale";
    if (!result) return settle({ state: "conflict" });
    if (result.kind !== "ok") return error(result);
    const remote = remoteObservation.parse(result.value);
    if (
      remote.kind !== "present" ||
      remote.calendarId !== target.calendarId ||
      remote.eventId !== target.eventId ||
      remote.mappingId !== claim.mappingId ||
      !remote.matchesDesired
    )
      return settle({ state: "conflict" });
    return settle({ state: "done", etag: remote.etag, dispatch: "clear" });
  } catch (e) {
    // Invalid normalized payloads are not retryable. Other thrown transport failures
    // are ambiguous and may be re-read with the same stable identity.
    if (e instanceof z.ZodError) return settle({ state: "conflict" });
    return error({ kind: "transient" });
  }
}
export async function runSync(
  store: CalendarOutbox,
  provider: SyntheticProvider,
  ownerId: string,
  connectionId: string,
  clock: () => number,
) {
  const claim = store.claimSync(ownerId, connectionId, validNow(clock()));
  if (!claim) return "idle";
  const now = () => validNow(clock());
  try {
    const result = await provider.list(claim.connection, claim.cursor);
    if (!store.validSync(claim, now())) return "stale";
    if (result.kind === "ok")
      return store.settleSync(claim, result.value, now()) ? "applied" : "stale";
    if (result.kind === "unauthorized" || result.kind === "forbidden")
      return store.stop(
        ownerId,
        connectionId,
        claim.connection.generation,
        result.kind === "unauthorized" ? "revoked" : "paused",
      )
        ? "stopped"
        : "stale";
    if (result.kind === "transient" && claim.attempts < 8)
      return store.deferSync(claim, now() + backoff(claim.attempts), now())
        ? "pending"
        : "stale";
    return store.stop(
      ownerId,
      connectionId,
      claim.connection.generation,
      "paused",
    )
      ? "stopped"
      : "stale";
  } catch {
    if (!store.validSync(claim, now())) return "stale";
    // Invalid cursor/page and unclassified list errors pause, no cache commit.
    return store.stop(
      ownerId,
      connectionId,
      claim.connection.generation,
      "paused",
    )
      ? "stopped"
      : "stale";
  }
}

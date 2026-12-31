/**
 * Pure v0.4 ledger reference model. No database, IO, exchange rate, balance
 * cache, authentication or external money movement. All commands are facts
 * asserted by the authenticated owner; authority and atomic persistence are
 * the responsibility of the future server adapter.
 */
export const currencyDigits = Object.freeze({
  RUB: 2, USD: 2, EUR: 2, GBP: 2, CNY: 2, JPY: 0, KZT: 2, CHF: 2, KWD: 3,
} as const);
export type Currency = keyof typeof currencyDigits;
export type Minor = string;
export const MAX_MINOR = 9223372036854775807n;
const MAX_VERSION = 2147483647;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
type Common = { key: string; version: number };
export type FinanceCommand = Readonly<Common & (
  | { action: "open_account"; name: string; currency: Currency; day: string; opening_minor: Minor }
  | { action: "rename_account"; account_id: string; name: string }
  | { action: "archive_account" | "reopen_account"; account_id: string }
  | { action: "income" | "expense"; account_id: string; day: string; amount_minor: Minor; memo?: string }
  | { action: "transfer"; from_account_id: string; to_account_id: string; day: string;
      from_minor: Minor; to_minor: Minor; fee_minor?: Minor; memo?: string }
  | { action: "refund"; expense_id: string; account_id: string; day: string; amount_minor: Minor; memo?: string }
  | { action: "adjust_balance"; account_id: string; day: string; delta_minor: Minor; reason: string }
  | { action: "reverse"; operation_id: string; day: string; reason: string }
)>;

export type PostingClass =
  | "opening" | "income" | "expense" | "transfer_in" | "transfer_out"
  | "fee" | "refund" | "correction";
export type Posting = Readonly<{
  account_id: string; currency: Currency; delta_minor: Minor; kind: PostingClass;
}>;
export type FinanceEvent = Readonly<{
  id: string;
  // Monotonic append sequence, independent of the effective local day.
  version: number;
  day: string;
  recorded_at: string;
  source: "web" | "mcp";
  command: FinanceCommand;
  postings: readonly Posting[];
}>;
type Receipt = Readonly<{ key: string; canonical: string; event: FinanceEvent }>;
export type FinanceLedger = Readonly<{
  owner: string; version: number;
  events: readonly FinanceEvent[]; receipts: readonly Receipt[];
}>;
export type FinanceContext = Readonly<{
  owner: string; today: string; event_id: string; recorded_at: string;
  source: "web" | "mcp";
}>;
export type LedgerError =
  | "forbidden" | "invalid_input" | "invalid_context" | "stale"
  | "key_conflict" | "event_conflict" | "version_exhausted" | "not_found"
  | "account_archived" | "account_active" | "nonzero_balance" | "invalid_day"
  | "same_account" | "currency_mismatch" | "not_expense"
  | "refund_exceeds" | "already_reversed" | "has_refunds" | "not_reversible";
export type LedgerResult =
  | Readonly<{ status: "accepted" | "replay"; ledger: FinanceLedger; event: FinanceEvent }>
  | Readonly<{ status: LedgerError; ledger: FinanceLedger }>;

function invalid(): never { throw new TypeError("Invalid finance contract"); }
function object(value: unknown, required: readonly string[], optional: readonly string[] = []) {
  if (!value || typeof value !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  const names = Reflect.ownKeys(value);
  for (const name of names) {
    if (typeof name !== "string" ||
        !required.includes(name) && !optional.includes(name) ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(value, name)!, "value")) return invalid();
  }
  if (required.some(name => !Object.hasOwn(value, name))) return invalid();
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  return typeof value === "string" && uuid.test(value) ? value : invalid();
}
function version(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= 0 && value <= MAX_VERSION && !Object.is(value, -0) ? value : invalid();
}
function currency(value: unknown): Currency {
  return typeof value === "string" && Object.hasOwn(currencyDigits, value)
    ? value as Currency : invalid();
}
export function localFinanceDay(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < "0001-01-01") return invalid();
  const timestamp = Date.parse(value + "T00:00:00.000Z");
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) return invalid();
  return value;
}
function instant(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return invalid();
  localFinanceDay(value.slice(0, 10));
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? value : invalid();
}
function line(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) return invalid();
  try { encodeURIComponent(value); } catch { return invalid(); }
  const normalized = value.trim();
  return normalized.length ? normalized : invalid();
}
/** Signed minor-unit strings, symmetric int64 limit to make inverse exact. */
export function minor(value: unknown, mode: "signed" | "positive" | "nonzero" = "signed"): Minor {
  if (typeof value !== "string" || value.length > 20 ||
      !/^(?:0|-?[1-9]\d{0,18})(?![\s\S])/.test(value)) return invalid();
  const amount = BigInt(value);
  if (amount > MAX_MINOR || amount < -MAX_MINOR ||
      mode === "positive" && amount <= 0n || mode === "nonzero" && amount === 0n) return invalid();
  return value;
}
function memo(value: Record<string, unknown>): { memo?: string } {
  return Object.hasOwn(value, "memo") ? { memo: line(value.memo, 240) } : {};
}
// Freeze a null-prototype own-key record. A polluted shared Object.prototype
// must never supply an optional financial amount/date or change a receipt.
function frozenCommand<T extends FinanceCommand>(value: T): T {
  return Object.freeze(Object.assign(Object.create(null), value)) as T;
}
export function parseFinanceCommand(raw: unknown): FinanceCommand {
  // Extract action via property descriptor, never invoke an accessor.
  if (!raw || typeof raw !== "object") return invalid();
  const descriptor = Object.getOwnPropertyDescriptor(raw, "action");
  if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
  const action = descriptor.value;
  const common = ["action", "key", "version"];
  const fields = (required: string[], optional: string[] = []) =>
    object(raw, [...common, ...required], optional);
  const base = (o: Record<string, unknown>) => ({ key: id(o.key), version: version(o.version) });
  switch (action) {
    case "open_account": {
      const o = fields(["name", "currency", "day", "opening_minor"]);
      return frozenCommand({ ...base(o), action, name: line(o.name, 100), currency: currency(o.currency),
        day: localFinanceDay(o.day), opening_minor: minor(o.opening_minor) });
    }
    case "rename_account": {
      const o = fields(["account_id", "name"]);
      return frozenCommand({ ...base(o), action, account_id: id(o.account_id), name: line(o.name, 100) });
    }
    case "archive_account":
    case "reopen_account": {
      const o = fields(["account_id"]);
      return frozenCommand({ ...base(o), action, account_id: id(o.account_id) });
    }
    case "income":
    case "expense": {
      const o = fields(["account_id", "day", "amount_minor"], ["memo"]);
      return frozenCommand({ ...base(o), action, account_id: id(o.account_id),
        day: localFinanceDay(o.day), amount_minor: minor(o.amount_minor, "positive"), ...memo(o) });
    }
    case "transfer": {
      const o = fields(["from_account_id", "to_account_id", "day", "from_minor", "to_minor"], ["fee_minor", "memo"]);
      return frozenCommand({ ...base(o), action, from_account_id: id(o.from_account_id),
        to_account_id: id(o.to_account_id), day: localFinanceDay(o.day),
        from_minor: minor(o.from_minor, "positive"), to_minor: minor(o.to_minor, "positive"),
        ...(Object.hasOwn(o, "fee_minor") ? { fee_minor: minor(o.fee_minor, "positive") } : {}), ...memo(o) });
    }
    case "refund": {
      const o = fields(["expense_id", "account_id", "day", "amount_minor"], ["memo"]);
      return frozenCommand({ ...base(o), action, expense_id: id(o.expense_id),
        account_id: id(o.account_id), day: localFinanceDay(o.day),
        amount_minor: minor(o.amount_minor, "positive"), ...memo(o) });
    }
    case "adjust_balance": {
      const o = fields(["account_id", "day", "delta_minor", "reason"]);
      return frozenCommand({ ...base(o), action, account_id: id(o.account_id),
        day: localFinanceDay(o.day), delta_minor: minor(o.delta_minor, "nonzero"), reason: line(o.reason, 240) });
    }
    case "reverse": {
      const o = fields(["operation_id", "day", "reason"]);
      return frozenCommand({ ...base(o), action, operation_id: id(o.operation_id),
        day: localFinanceDay(o.day), reason: line(o.reason, 240) });
    }
    default: return invalid();
  }
}
/** Future receipt digest: hash these stable semantic bytes, keyed globally by owner/key. */
export function financeCommandCanonicalBytes(raw: unknown): string {
  const command = Object.assign(Object.create(null), parseFinanceCommand(raw)) as Record<string, unknown>;
  delete command.key;
  // Serialize only an own-key null-prototype record. No inherited toJSON,
  // even on the outer array; wire bytes remain identical to the fixed pair.
  return '["finance_ledger.v1",' + JSON.stringify(command) + ']';
}
export function emptyFinanceLedger(owner: string): FinanceLedger {
  return Object.freeze({ owner: id(owner), version: 0, events: Object.freeze([]), receipts: Object.freeze([]) });
}

type Account = {
  id: string; name: string; currency: Currency; archived: boolean;
  active_since: string; opened_day: string; latest_day: string; balance: bigint;
};
type Current = {
  accounts: Map<string, Account>; events: Map<string, FinanceEvent>;
  reversed: Set<string>; refunded: Map<string, bigint>;
};
function derive(ledger: FinanceLedger, through?: string): Current {
  const accounts = new Map<string, Account>(), events = new Map<string, FinanceEvent>();
  const reversed = new Set<string>(), refunded = new Map<string, bigint>();
  for (const event of ledger.events) {
    if (through && event.day > through) continue;
    const c = event.command;
    events.set(event.id, event);
    if (c.action === "open_account") {
      accounts.set(event.id, { id: event.id, name: c.name, currency: c.currency,
        archived: false, active_since: event.day, opened_day: event.day,
        latest_day: event.day, balance: 0n });
    } else if (c.action === "rename_account" || c.action === "archive_account" || c.action === "reopen_account") {
      const a = accounts.get(c.account_id)!;
      if (c.action === "rename_account") a.name = c.name;
      else {
        a.archived = c.action === "archive_account";
        a.active_since = event.day;
      }
      if (event.day > a.latest_day) a.latest_day = event.day;
    } else if (c.action === "refund") {
      refunded.set(c.expense_id, (refunded.get(c.expense_id) ?? 0n) + BigInt(c.amount_minor));
    } else if (c.action === "reverse") {
      reversed.add(c.operation_id);
      const original = events.get(c.operation_id)!.command;
      if (original.action === "refund")
        refunded.set(original.expense_id, (refunded.get(original.expense_id) ?? 0n) - BigInt(original.amount_minor));
    }
    for (const p of event.postings) {
      const a = accounts.get(p.account_id)!;
      a.balance += BigInt(p.delta_minor);
      if (event.day > a.latest_day) a.latest_day = event.day;
    }
  }
  return { accounts, events, reversed, refunded };
}
function posting(a: Account, delta: bigint, kind: PostingClass): Posting {
  return Object.freeze({ account_id: a.id, currency: a.currency, delta_minor: delta.toString(), kind });
}
function active(a: Account | undefined, day: string): LedgerError | undefined {
  if (!a) return "not_found";
  if (a.archived) return "account_archived";
  if (day < a.active_since) return "invalid_day";
}
function effectiveDay(c: FinanceCommand, today: string): string {
  return Object.hasOwn(c, "day") ? (c as Extract<FinanceCommand, { day: string }>).day : today;
}
function plan(c: FinanceCommand, ctx: FinanceContext, cur: Current): readonly Posting[] | LedgerError {
  const day = effectiveDay(c, ctx.today);
  if (day > ctx.today) return "invalid_day";
  const get = (accountId: string) => cur.accounts.get(accountId);
  switch (c.action) {
    case "open_account":
      return [Object.freeze({ account_id: ctx.event_id, currency: c.currency,
        delta_minor: c.opening_minor, kind: "opening" as const })];
    case "rename_account": {
      const a = get(c.account_id);
      if (!a) return "not_found";
      if (day < a.latest_day) return "invalid_day";
      // A label change does not alter postings or reopen an account.
      return [];
    }
    case "archive_account":
    case "reopen_account": {
      const a = get(c.account_id);
      if (!a) return "not_found";
      if (day < a.latest_day) return "invalid_day";
      if (c.action === "archive_account") {
        if (a.archived) return "account_archived";
        if (a.balance !== 0n) return "nonzero_balance";
      } else if (!a.archived) return "account_active";
      return [];
    }
    case "income":
    case "expense":
    case "adjust_balance": {
      const a = get(c.account_id), error = active(a, day);
      if (error) return error;
      return [c.action === "adjust_balance"
        ? posting(a!, BigInt(c.delta_minor), "correction")
        : posting(a!, BigInt(c.amount_minor) * (c.action === "expense" ? -1n : 1n), c.action)];
    }
    case "transfer": {
      const from = get(c.from_account_id), to = get(c.to_account_id);
      const error = active(from, day) ?? active(to, day);
      if (error) return error;
      if (from!.id === to!.id) return "same_account";
      if (from!.currency === to!.currency && c.from_minor !== c.to_minor) return "currency_mismatch";
      const result = [posting(from!, -BigInt(c.from_minor), "transfer_out"),
        posting(to!, BigInt(c.to_minor), "transfer_in")];
      if (Object.hasOwn(c, "fee_minor")) result.push(posting(from!, -BigInt(c.fee_minor!), "fee"));
      return result;
    }
    case "refund": {
      const target = cur.events.get(c.expense_id);
      if (!target) return "not_found";
      const original = target.command;
      if (original.action !== "expense") return "not_expense";
      if (cur.reversed.has(target.id)) return "already_reversed";
      const a = get(c.account_id), error = active(a, day);
      if (error) return error;
      if (day < target.day) return "invalid_day";
      if (a!.currency !== target.postings[0].currency) return "currency_mismatch";
      if ((cur.refunded.get(target.id) ?? 0n) + BigInt(c.amount_minor) > BigInt(original.amount_minor))
        return "refund_exceeds";
      return [posting(a!, BigInt(c.amount_minor), "refund")];
    }
    case "reverse": {
      const target = cur.events.get(c.operation_id);
      if (!target) return "not_found";
      if (!["income", "expense", "transfer", "refund", "adjust_balance"].includes(target.command.action))
        return "not_reversible";
      if (cur.reversed.has(target.id)) return "already_reversed";
      if (day < target.day) return "invalid_day";
      if (target.command.action === "expense" && (cur.refunded.get(target.id) ?? 0n) > 0n)
        return "has_refunds";
      // A prior reversed refund must remain earlier than a reversal of its
      // expense. Historical effective-day snapshots may not outspend the
      // refund cap or reverse an expense before dependent refunds unwind.
      if (target.command.action === "expense") {
        for (const dependent of cur.events.values()) {
          const d = dependent.command;
          if (d.action === "refund" && d.expense_id === target.id && dependent.day > day)
            return "invalid_day";
          if (d.action === "reverse") {
            const refund = cur.events.get(d.operation_id)?.command;
            if (refund?.action === "refund" && refund.expense_id === target.id && dependent.day > day)
              return "invalid_day";
          }
        }
      }
      for (const p of target.postings) {
        const error = active(get(p.account_id), day);
        if (error) return error;
      }
      return target.postings.map(p => posting(get(p.account_id)!, -BigInt(p.delta_minor), p.kind));
    }
  }
}
/**
 * Invariant over the full effective-day refund timeline. This closes the
 * otherwise subtle backdated-refund gap after a later refund reversal.
 * Within a day stable append sequence orders events; closing-day reports
 * reflect all operations on that day. No future calculation or inferred fact.
 */
function validRefundTimeline(events: readonly FinanceEvent[], expenseId: string): boolean {
  const byId = new Map(events.map(event => [event.id, event]));
  const expense = byId.get(expenseId);
  if (!expense || expense.command.action !== "expense") return false;
  const cap = BigInt(expense.command.amount_minor);
  const dependent = events.filter(event =>
    event.command.action === "refund" && event.command.expense_id === expenseId ||
    event.command.action === "reverse" &&
      (() => {
        const original = byId.get(event.command.operation_id)?.command;
        return event.command.operation_id === expenseId ||
          original?.action === "refund" && original.expense_id === expenseId;
      })()
  ).sort((a,b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.version - b.version);
  let outstanding = 0n, reversedExpense = false;
  for (const event of dependent) {
    const c = event.command;
    if (c.action === "refund") {
      if (reversedExpense) return false;
      outstanding += BigInt(c.amount_minor);
    } else if (c.action === "reverse") {
      if (c.operation_id === expenseId) {
        if (outstanding !== 0n) return false;
        reversedExpense = true;
      } else {
        const refund = byId.get(c.operation_id)!.command;
        if (refund.action !== "refund" || reversedExpense) return false;
        outstanding -= BigInt(refund.amount_minor);
      }
    }
    if (outstanding < 0n || outstanding > cap) return false;
  }
  return true;
}

/**
 * In-memory reference transition. Server must enforce the same owner/version/
 * key checks in a single transaction, using one global owner/key receipt store
 * across modules. No network, bank movement, grants or confirmations here.
 * A rejection returns identity-equal state. Replay returns exact old event.
 */
export function applyFinanceCommand(ledger: FinanceLedger, ctx: FinanceContext, raw: unknown): LedgerResult {
  const fail = (status: LedgerError): LedgerResult => Object.freeze({ status, ledger });
  if (!ctx || typeof ctx !== "object") return fail("forbidden");
  const ownerDescriptor = Object.getOwnPropertyDescriptor(ctx, "owner");
  if (!ownerDescriptor || !Object.hasOwn(ownerDescriptor, "value") ||
      ownerDescriptor.value !== ledger.owner) return fail("forbidden");
  try {
    // Trusted context is still an explicit own-data record, not ambient
    // inherited properties or getters. Ingress must construct it itself.
    object(ctx, ["owner", "today", "event_id", "recorded_at", "source"]);
    id(ctx.owner); id(ctx.event_id); localFinanceDay(ctx.today); instant(ctx.recorded_at);
    if (!["web", "mcp"].includes(ctx.source)) return fail("invalid_context");
  } catch { return fail("invalid_context"); }
  let command: FinanceCommand;
  try { command = parseFinanceCommand(raw); } catch { return fail("invalid_input"); }
  const canonical = financeCommandCanonicalBytes(command);
  const receipt = ledger.receipts.find(r => r.key === command.key);
  if (receipt) return receipt.canonical === canonical
    ? Object.freeze({ status: "replay", ledger, event: receipt.event }) : fail("key_conflict");
  if (command.version !== ledger.version) return fail("stale");
  if (ledger.version === MAX_VERSION) return fail("version_exhausted");
  const cur = derive(ledger);
  if (cur.events.has(ctx.event_id)) return fail("event_conflict");
  const postings = plan(command, ctx, cur);
  if (typeof postings === "string") return fail(postings);
  const event: FinanceEvent = Object.freeze({
    id: ctx.event_id, version: ledger.version + 1,
    day: effectiveDay(command, ctx.today),
    recorded_at: ctx.recorded_at, source: ctx.source, command,
    postings: Object.freeze([...postings]),
  });
  const events = Object.freeze([...ledger.events, event]);
  const expenseId = command.action === "refund" ? command.expense_id
    : command.action === "reverse" && cur.events.get(command.operation_id)?.command.action === "expense"
      ? command.operation_id
      : command.action === "reverse"
        ? (() => {
          const original = cur.events.get(command.operation_id)?.command;
          return original?.action === "refund" ? original.expense_id : undefined;
        })()
        : undefined;
  if (expenseId && !validRefundTimeline(events, expenseId)) return fail("refund_exceeds");
  const result = Object.freeze({
    owner: ledger.owner, version: event.version, events,
    receipts: Object.freeze([...ledger.receipts, Object.freeze({ key: command.key, canonical, event })]),
  });
  return Object.freeze({ status: "accepted", ledger: result, event });
}

export type AccountBalance = Readonly<{
  id: string; name: string; currency: Currency; archived: boolean;
  opened_day: string; balance_minor: Minor;
}>;
function assertOwner(ledger: FinanceLedger, owner: string) {
  // Deliberately do not distinguish another owner from a nonexistent one.
  if (owner !== ledger.owner) throw Error("Forbidden finance query");
}
export function financeBalances(ledger: FinanceLedger, owner: string, through?: string): AccountBalance[] {
  assertOwner(ledger, owner);
  const current = derive(ledger, through === undefined ? undefined : localFinanceDay(through));
  return [...current.accounts.values()].map(a => Object.freeze({
    id: a.id, name: a.name, currency: a.currency, archived: a.archived,
    opened_day: a.opened_day, balance_minor: a.balance.toString(),
  }));
}

export type CurrencySummary = Readonly<{
  currency: Currency;
  opening_minor: Minor; income_minor: Minor; expense_minor: Minor;
  refund_minor: Minor; fee_minor: Minor; correction_minor: Minor;
  transfer_in_minor: Minor; transfer_out_minor: Minor;
  operating_minor: Minor; cash_change_minor: Minor;
}>;
/** Inclusive local-day report, per currency only. Refunds reduce expenses,
 * not increase income. Reversals compensate on their own effective day. */
export function financeSummary(ledger: FinanceLedger, owner: string, from: string, through: string): CurrencySummary[] {
  assertOwner(ledger, owner);
  localFinanceDay(from); localFinanceDay(through);
  if (from > through) return invalid();
  const totals = new Map<Currency, Record<PostingClass, bigint>>();
  for (const e of ledger.events) {
    if (e.day < from || e.day > through) continue;
    for (const p of e.postings) {
      let row = totals.get(p.currency);
      if (!row) {
        row = { opening: 0n, income: 0n, expense: 0n, refund: 0n,
          fee: 0n, correction: 0n, transfer_in: 0n, transfer_out: 0n };
        totals.set(p.currency, row);
      }
      row[p.kind] += BigInt(p.delta_minor);
    }
  }
  return [...totals].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([currency,row]) => {
    const expense = -(row.expense + row.fee + row.refund);
    const operating = row.income - expense;
    return Object.freeze({ currency, opening_minor: row.opening.toString(),
      income_minor: row.income.toString(), expense_minor: expense.toString(),
      refund_minor: row.refund.toString(), fee_minor: (-row.fee).toString(),
      correction_minor: row.correction.toString(), transfer_in_minor: row.transfer_in.toString(),
      transfer_out_minor: (-row.transfer_out).toString(), operating_minor: operating.toString(),
      cash_change_minor: (row.opening + row.correction + operating + row.transfer_in + row.transfer_out).toString(),
    });
  });
}

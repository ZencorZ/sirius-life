import test from "node:test";
import assert from "node:assert/strict";
import { createCsrfCoordinator } from "./csrf-client";
function deferred<T>() {
  let resolve!: (x: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
test("concurrent first callers share one acquisition; no token cache after settle", async () => {
  const fetch = deferred<string>();
  let calls = 0;
  const c = createCsrfCoordinator(async () => {
    calls++;
    return calls === 1 ? fetch.promise : "next";
  });
  const a = c.get(),
    b = c.get(),
    d = c.get();
  await tick();
  assert.equal(calls, 1);
  fetch.resolve("first");
  assert.deepEqual(await Promise.all([a, b, d]), ["first", "first", "first"]);
  assert.equal(await c.get(), "next");
  assert.equal(calls, 2);
});
test("one caller abort does not cancel active shared acquisition", async () => {
  const response = deferred<string>();
  let signal: AbortSignal | undefined;
  const c = createCsrfCoordinator(async (s) => {
    signal = s;
    return response.promise;
  });
  const cancelled = new AbortController(),
    a = c.get(cancelled.signal),
    b = c.get();
  await tick();
  cancelled.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(signal?.aborted, false);
  response.resolve("same-session");
  assert.equal(await b, "same-session");
});
test("reset invalidates stale A even if transport ignores abort; B waits, never sees A token", async () => {
  const aResponse = deferred<string>();
  let calls = 0,
    oldSignal: AbortSignal | undefined;
  const c = createCsrfCoordinator(async (signal) => {
    calls++;
    if (calls === 1) {
      oldSignal = signal;
      return aResponse.promise;
    }
    return "B";
  });
  const a = c.get();
  const rejected = assert.rejects(a, { name: "AbortError" });
  await tick();
  c.reset();
  assert.equal(oldSignal?.aborted, true);
  const b = c.get(),
    b2 = c.get();
  await tick();
  assert.equal(calls, 1);
  aResponse.resolve("A");
  await rejected;
  assert.deepEqual(await Promise.all([b, b2]), ["B", "B"]);
  assert.equal(calls, 2);
});
test("failed issuance clears flight; caller already aborted starts no request", async () => {
  let calls = 0;
  const c = createCsrfCoordinator(async () => {
    if (++calls === 1) throw Error("offline");
    return "fresh";
  });
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(c.get(abort.signal), { name: "AbortError" });
  assert.equal(calls, 0);
  await assert.rejects(c.get(), /offline/);
  assert.equal(await c.get(), "fresh");
  assert.equal(calls, 2);
});

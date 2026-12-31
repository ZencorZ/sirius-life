// Coordinate only concurrent token acquisition. Never persist a token or
// weaken the server's cookie/token verification. Epoch changes invalidate
// every old caller, including transports that ignore AbortSignal.
export function createCsrfCoordinator(
  fetchToken: (signal: AbortSignal) => Promise<string>,
) {
  let generation = 0;
  let tail: Promise<void> = Promise.resolve();
  let flight:
    { controller: AbortController; value: Promise<string> } | undefined;
  function reset() {
    generation++;
    flight?.controller.abort();
    flight = undefined;
  }
  function wait<T>(value: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return value;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const aborted = () => reject(signal.reason);
      signal.addEventListener("abort", aborted, { once: true });
      const clean = () => signal.removeEventListener("abort", aborted);
      value.then(
        (v) => {
          clean();
          resolve(v);
        },
        (e) => {
          clean();
          reject(e);
        },
      );
    });
  }
  async function get(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const epoch = generation;
    if (!flight) {
      const controller = new AbortController();
      // Across auth epochs, finish/cancel earlier issuance before another
      // request could set a new cookie. No stale token is ever returned.
      const value = tail.then(async () => {
        controller.signal.throwIfAborted();
        const token = await fetchToken(controller.signal);
        controller.signal.throwIfAborted();
        return token;
      });
      const own = { controller, value };
      flight = own;
      const clear = () => {
        if (flight === own) flight = undefined;
      };
      tail = value.then(clear, clear);
    }
    const token = await wait(flight.value, signal);
    signal?.throwIfAborted();
    if (epoch !== generation)
      throw new DOMException("Inactive session", "AbortError");
    return token;
  }
  return { get, reset };
}

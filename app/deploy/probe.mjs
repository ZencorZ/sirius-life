import { get } from "node:https";
import { readFileSync } from "node:fs";
const ca = readFileSync("/run/secrets/certificate");
async function check(path, expected, headers = {}) {
  const code = await new Promise((resolve, reject) => {
    get(
      {
        hostname: "127.0.0.1",
        port: 8443,
        servername: "localhost",
        headers: { host: "localhost:8443", ...headers },
        ca,
        path,
      },
      (r) => {
        r.resume();
        resolve(r.statusCode);
      },
    ).on("error", reject);
  });
  if (code !== expected) throw Error(path + " unexpected status " + code);
}
await check("/health/ready", 204);
if (process.argv.includes("smoke")) {
  for (const [path, status] of [
    ["/", 200],
    ["/health/live", 204],
    ["/api/tasks", 401],
    ["/api/inbox", 401],
    ["/runtime.mjs", 404],
    ["/api/access", 404],
    ["/mcp", 404],
  ])
    await check(path, status);
  await check("/health/live", 403, { "x-forwarded-for": "127.0.0.1" });
  await check("/health/live", 403, { host: "untrusted.invalid" });
  if ((await fetch("http://127.0.0.1:8080/health/ready")).status !== 403)
    throw Error("Direct backend access");
}

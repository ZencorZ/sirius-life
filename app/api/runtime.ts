import { fileURLToPath } from "node:url";
import { access } from "node:fs/promises";
import { runtimeConfig } from "./runtime-config";
import { connectPostgres } from "./database";
import { migrate } from "./migrations";
import { start } from "./start";

async function run() {
  const [command, ...extra] = process.argv.slice(2);
  if (extra.length || !["serve", "migrate", "check-schema"].includes(command))
    throw Error("Unknown command");
  const config = await runtimeConfig(process.env);
  if (command === "serve")
    await access(new URL("./public/index.html", import.meta.url));
  const db = connectPostgres(config.pg);
  if (command !== "serve") {
    try {
      await migrate(db, command === "check-schema");
      console.log("Schema OK");
    } finally {
      await db.close();
    }
    return;
  }
  const { app, url } = await start(config.port, db, {
    host: config.host,
    root: fileURLToPath(new URL("./public/", import.meta.url)),
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => process.exit(1), 15000);
    timeout.unref();
    try {
      await app.close();
      console.log("Stopped");
    } catch {
      process.exitCode = 1;
    } finally {
      clearTimeout(timeout);
    }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  console.log(url);
}
run().catch(() => {
  console.error(
    "Local server failed. Check configuration, database, build and migrations.",
  );
  process.exitCode = 1;
});

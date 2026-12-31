import { deliver } from "./delivery";
import { fileURLToPath } from "node:url";
import { access } from "node:fs/promises";
import { runtimeConfig } from "./runtime-config";
import { connectPostgres, connectProductionPostgres } from "./database";
import type { RuntimeCommand } from "./production-config";
import { migrate } from "./migrations";
import { start } from "./start";

async function run() {
  const [command, ...extra] = process.argv.slice(2);
  const admin = command === "admin";
  if (
    admin
      ? extra.length !== 1
      : extra.length !== 0 ||
        !["serve", "migrate", "check-schema"].includes(command)
  )
    throw Error("Unknown command");
  const config = await runtimeConfig(process.env, command as RuntimeCommand);
  if (command === "serve")
    await access(new URL("./public/index.html", import.meta.url));
  const db = config.kind === "production"
    ? await connectProductionPostgres(config)
    : connectPostgres(config.pg);
  if (command !== "serve") {
    try {
      if (admin) {
        if ((!config.proxy && config.kind !== "production") || process.stdin.isTTY) throw Error();
        await migrate(db, true);
        let login = "";
        for await (const chunk of process.stdin) {
          login += chunk;
          if (login.length > 50) throw Error();
        }
        await deliver(
          db,
          extra[0],
          login.replace(/\r?\n$/, ""),
          process.env.LIFE_DELIVERY_DIR ?? "",
          true,
        );
        console.log("Admin operation complete");
        return;
      }
      await migrate(db, command === "check-schema");
      console.log("Schema OK");
    } finally {
      await db.close();
    }
    return;
  }
  const { app, url } = await start(config.port, db, {
    host: config.host,
    proxy: config.proxy,
    production: config.kind === "production" ? config : undefined,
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

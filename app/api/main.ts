import { postgres } from "./database";
import { start } from "./start";
if (process.env.LIFE_MODE && process.env.LIFE_MODE !== "dev")
  throw Error("Use the dedicated server entry point");
const pg = process.argv.includes("--postgres") ? postgres() : undefined;
const { app, url } = await start(5173, pg ?? ".data");
try {
  const mcp =
    process.argv.includes("--mcp") && pg
      ? await (await import("./oauth")).launch(pg, app)
      : undefined;
  console.log(url, mcp?.resource ?? "");
  process.once("SIGINT", async () => {
    await mcp?.close();
    await app.close();
  });
} catch (error) {
  await app.close();
  throw error;
}

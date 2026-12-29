import { postgres } from "./database";
import { start } from "./start";
const { app, url } = await start(
  5173,
  process.argv.includes("--postgres") ? postgres() : ".data",
);
console.log(url);
process.once("SIGINT", () => app.close());

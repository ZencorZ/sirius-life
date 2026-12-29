import { start } from "./start";
const { app, url } = await start(5173, ".data");
console.log(url);
process.once("SIGINT", () => app.close());

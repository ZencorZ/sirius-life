import type { Database } from "./database";
import { server } from "./server";
import files from "@fastify/static";
import { resolve } from "node:path";
export async function start(port: number, path?: string | Database) {
  const app = await server(path);
  await app.register(files, { root: resolve("web/dist") });
  const url = await app.listen({ host: "127.0.0.1", port });
  return { app, url };
}

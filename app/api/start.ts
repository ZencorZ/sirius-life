import type { Database } from "./database";
import { server } from "./server";
import files from "@fastify/static";
import { resolve } from "node:path";
export async function start(
  port: number,
  path?: string | Database,
  options?: { host: "127.0.0.1"; root: string },
) {
  const app = await server(path);
  try {
    await app.register(files, { root: options?.root ?? resolve("web/dist") });
    const url = await app.listen({ host: options?.host ?? "127.0.0.1", port });
    return { app, url };
  } catch (error) {
    await app.close();
    throw error;
  }
}

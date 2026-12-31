import type { ProxyProfile } from "./web-policy";
import type { Database } from "./database";
import { isProductionConfig, type ProductionConfig } from "./production-config";
import { server } from "./server";
import files from "@fastify/static";
import type { FastifyInstance } from "fastify";
import { resolve } from "node:path";
// @fastify/static otherwise replaces the server hook's explicit no-store
// with its own public max-age header. The server owns the cache policy.
export async function registerStaticFiles(app: FastifyInstance, root: string) {
  await app.register(files, { root, cacheControl: false });
}
export async function start(
  port: number,
  path?: string | Database,
  options?: { host: string; root: string; proxy?: ProxyProfile; production?: ProductionConfig },
) {
  if (options?.host && options.host !== "127.0.0.1" &&
      (!isProductionConfig(options.production) || options.production.command !== "serve" ||
       options.production.host !== options.host || options.production.port !== port))
    throw Error("External bind requires validated production topology");
  if (options?.production &&
      (!isProductionConfig(options.production) || options.production.command !== "serve" ||
       options.production.host !== options.host || options.production.port !== port))
    throw Error("Production listener must match approved topology");
  const app = await server(path, options?.proxy, options?.production);
  try {
    await registerStaticFiles(app, options?.root ?? resolve("web/dist"));
    const url = await app.listen({ host: options?.host ?? "127.0.0.1", port });
    return { app, url };
  } catch (error) {
    await app.close();
    throw error;
  }
}

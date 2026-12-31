import type { ProxyProfile } from "./web-policy";
import type { Database } from "./database";
import { isProductionConfig, type ProductionConfig } from "./production-config";
import { server } from "./server";
import files from "@fastify/static";
import { resolve } from "node:path";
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
    await app.register(files, { root: options?.root ?? resolve("web/dist") });
    const url = await app.listen({ host: options?.host ?? "127.0.0.1", port });
    return { app, url };
  } catch (error) {
    await app.close();
    throw error;
  }
}

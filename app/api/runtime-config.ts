import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { productionConfig, type RuntimeCommand } from "./production-config";

const port = z
  .string()
  .regex(/^[1-9]\d{0,4}$/)
  .transform(Number)
  .pipe(z.number().max(65535));
const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
// Existing local/test schema remains limited to isolated loopback staging.
const settings = z.object({
  NODE_ENV: z.literal("test"),
  LIFE_MODE: z.enum(["server", "secure-staging"]),
  LIFE_BIND_HOST: z.literal("127.0.0.1"),
  LIFE_PORT: port,
  LIFE_PG_HOST: z.literal("127.0.0.1"),
  LIFE_PG_PORT: port,
  LIFE_PG_USER: identifier,
  LIFE_PG_DATABASE: identifier,
  LIFE_PG_PASSWORD_FILE: z.string().refine(isAbsolute),
  LIFE_PG_PASSWORD: z.never().optional(),
  LIFE_MCP_ENABLED: z.literal("false"),
});
export async function runtimeConfig(env: NodeJS.ProcessEnv, command?: RuntimeCommand) {
  if (env.NODE_ENV === "production") return productionConfig(env, command);
  const parsed = settings.safeParse(env);
  if (!parsed.success) throw Error("Invalid local server settings");
  const c = parsed.data;
  const password = (await readFile(c.LIFE_PG_PASSWORD_FILE, "utf8")).replace(
    /\r?\n$/,
    "",
  );
  if (!password.trim() || /[\r\n\0]/.test(password))
    throw Error("Invalid database password file");
  let proxy;
  if (c.LIFE_MODE === "secure-staging") {
    const origin = env.LIFE_WEB_ORIGIN ?? "";
    const file = env.LIFE_PROXY_SECRET_FILE ?? "";
    if (
      env.LIFE_TRUSTED_PROXY !== "127.0.0.1" ||
      !isAbsolute(file) ||
      !/^https:\/\/[a-z0-9.-]+(:[1-9]\d{0,4})?$/.test(origin) ||
      new URL(origin).origin !== origin
    )
      throw Error("Invalid proxy settings");
    const proof = (await readFile(file, "utf8")).replace(/\r?\n$/, "");
    if (!/^[\w-]{43}$/.test(proof) || proof === password)
      throw Error("Invalid proxy proof");
    proxy = { origin, proof, peer: "127.0.0.1" as const };
  } else if (
    ["LIFE_WEB_ORIGIN", "LIFE_PROXY_SECRET_FILE", "LIFE_TRUSTED_PROXY"].some(
      (key) => env[key] !== undefined,
    )
  )
    throw Error("Unexpected proxy settings");
  return {
    kind: "local" as const,
    proxy,
    host: c.LIFE_BIND_HOST,
    port: c.LIFE_PORT,
    pg: {
      host: c.LIFE_PG_HOST,
      port: c.LIFE_PG_PORT,
      user: c.LIFE_PG_USER,
      database: c.LIFE_PG_DATABASE,
      password,
    },
  };
}

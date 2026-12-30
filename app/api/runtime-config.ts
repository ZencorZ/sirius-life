import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";

const port = z
  .string()
  .regex(/^[1-9]\d{0,4}$/)
  .transform(Number)
  .pipe(z.number().max(65535));
const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
// This build is deliberately limited to isolated loopback staging.
const settings = z.object({
  NODE_ENV: z.literal("test"),
  LIFE_MODE: z.literal("server"),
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
export async function runtimeConfig(env: NodeJS.ProcessEnv) {
  const parsed = settings.safeParse(env);
  if (!parsed.success) throw Error("Invalid local server settings");
  const c = parsed.data;
  const password = (await readFile(c.LIFE_PG_PASSWORD_FILE, "utf8")).replace(
    /\r?\n$/,
    "",
  );
  if (!password.trim() || /[\r\n\0]/.test(password))
    throw Error("Invalid database password file");
  return {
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

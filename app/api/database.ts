import { PGlite } from "@electric-sql/pglite";
import { Pool, type PoolClient } from "pg";

export interface Sql {
  exec(sql: string): Promise<unknown>;
  query<T extends object = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}
export interface Database extends Sql {
  transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function postgres(schema = "public"): Database {
  const port = Number(process.env.LIFE_PG_PORT ?? 55432);
  const password = process.env.LIFE_PG_PASSWORD;
  if (
    process.env.NODE_ENV === "production" ||
    !password ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^(public|test_[a-f0-9]{32})$/.test(schema)
  )
    throw Error("Invalid local PostgreSQL configuration");
  return connectPostgres(
    {
      host: "127.0.0.1",
      port,
      user: "sirius_dev",
      database: "sirius_dev",
      password,
    },
    schema,
  );
}
export function connectPostgres(
  connection: {
    host: "127.0.0.1";
    port: number;
    user: string;
    database: string;
    password: string;
  },
  schema = "public",
): Database {
  if (
    process.env.NODE_ENV === "production" ||
    connection.host !== "127.0.0.1" ||
    !/^(public|test_[a-f0-9]{32})$/.test(schema)
  )
    throw Error("Local PostgreSQL only");
  const pool = new Pool({
    ...connection,
    statement_timeout: 15000,
    options: "-c search_path=" + schema + " -c DateStyle=ISO,YMD",
    connectionTimeoutMillis: 5000,
    max: 8,
  });
  pool.on("error", () => console.error("Idle database connection lost"));
  function executor(client: Pool | PoolClient): Sql {
    return {
      exec: (sql) => client.query(sql),
      async query<T extends object>(sql: string, params?: unknown[]) {
        const result = await client.query<T>(sql, params);
        return { rows: result.rows };
      },
    };
  }
  return {
    ...executor(pool),
    close: () => pool.end(),
    async transaction(work) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        const result = await work(executor(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          discard = true;
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
  };
}
export function embedded(path?: string): Database {
  return new PGlite(path);
}

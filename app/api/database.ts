import { PGlite } from "@electric-sql/pglite";
import { Pool, type PoolClient } from "pg";
import { isProductionConfig, type ProductionConfig } from "./production-config";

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
  return createPool(connection, schema);
}

const productionConnections = new WeakMap<Database, ProductionConfig>();
export function isProductionConnection(db: unknown, config: unknown) {
  return typeof db === "object" && db !== null && isProductionConfig(config) &&
    productionConnections.get(db as Database) === config;
}
export async function connectProductionPostgres(config: ProductionConfig): Promise<Database> {
  if (process.env.NODE_ENV !== "production" || !isProductionConfig(config))
    throw Error("Validated production connection required");
  const db = createPool(config.pg, "public");
  try {
    const result = await db.query<{
      database: string; role: string; address: string; port: number;
      restricted: boolean; schema_create: boolean; db_create: boolean; owns_public: boolean; marker_writable: boolean;
      isolated: boolean; deployment_id: string;
    }>(
      `SELECT current_database() AS database, current_user AS role,
       host(inet_server_addr()) AS address, inet_server_port() AS port,
       NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
       OR NOT r.rolcanlogin OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)) AS restricted,
       has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
       has_database_privilege(current_user, current_database(), 'CREATE') AS db_create,
       EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
         WHERE n.nspname='public' AND t.relowner=r.oid) AS owns_public,
       (has_schema_privilege(current_user,'life_identity','CREATE') OR
        has_table_privilege(current_user,'life_identity.cluster','INSERT,UPDATE,DELETE,TRUNCATE')) AS marker_writable,
       NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datallowconn
         AND d.datname<>current_database() AND has_database_privilege(current_user,d.oid,'CONNECT')) AS isolated,
       c.deployment_id FROM pg_roles r CROSS JOIN life_identity.cluster c
       WHERE r.rolname=current_user AND c.singleton`,
    );
    const row = result.rows[0];
    if (result.rows.length !== 1 || row.database !== config.pg.database ||
        row.role !== config.pg.user || row.address !== config.pg.host || row.port !== config.pg.port ||
        row.deployment_id !== config.deploymentId || row.restricted !== true ||
        row.db_create !== false || row.isolated !== true || row.marker_writable !== false ||
        (config.command !== "migrate" && row.owns_public !== false) ||
        row.schema_create !== (config.command === "migrate"))
      throw Error("Unexpected production database identity");
  } catch (error) {
    await db.close();
    throw error;
  }
  productionConnections.set(db, config);
  return db;
}

function createPool(connection: {
  host: string; port: number; user: string; database: string; password: string;
}, schema: string): Database {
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

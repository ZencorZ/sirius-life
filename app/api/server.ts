import { financeRoutes } from "./finance-routes";
import { HabitService } from "./habit-service";
import { preferenceRoutes } from "./account-preferences-routes";
import { RecurringTaskService } from "./recurring-task-service";
import { searchInput } from "@life/contracts";
import { search } from "./search";
import { validWebRequest, type ProxyProfile } from "./web-policy";
import { inboxRoutes } from "./inbox";
import { journalRoutes } from "./journal";
import { auth, identity } from "./auth";
import Fastify from "fastify";
import { embedded, isProductionConnection, type Database } from "./database";
import { isProductionConfig, type ProductionConfig } from "./production-config";
import { migrate } from "./migrations";
import { z } from "zod";
import { command } from "@life/contracts";
import { TaskService } from "./task-service";
import { access } from "./access";
export async function server(path?: string | Database, proxy?: ProxyProfile, production?: ProductionConfig) {
  if (process.env.NODE_ENV === "production" &&
      (!isProductionConfig(production) || production.command !== "serve" ||
       !production.proxy || proxy !== production.proxy || !isProductionConnection(path, production)))
    throw Error("Validated secure production preview required");
  if (production && process.env.NODE_ENV !== "production")
    throw Error("Unexpected production configuration");
  if (proxy && typeof path !== "object") throw Error("Database required");
  const db = typeof path === "object" ? path : embedded(path);

  try {
    await migrate(db, typeof path === "object");
  } catch (error) {
    await db.close();
    throw error;
  }
  const app = Fastify({ bodyLimit: 8192 });
  app.addHook("onClose", async () => db.close());
  app.addHook("onRequest", async (req, res) => {
    res.header("Cache-Control", "no-store");
    res.header("Content-Security-Policy", "frame-ancestors 'none'");
    if (!validWebRequest(req, proxy)) return res.code(403).send();
  });
  app.setErrorHandler((error: any, _, res) => {
    res.status(error.statusCode ?? 500).send({ error: "request failed" });
  });
  app.get("/health/live", async (_, res) => res.code(204).send());
  app.get("/health/ready", async (_, res) => {
    try {
      await migrate(db, true);
      return res.code(204).send();
    } catch {
      return res.code(503).send();
    }
  });
  await auth(app, db, !!proxy);
  if (!proxy) access(app, db);
  journalRoutes(app, db);
  inboxRoutes(app, db);
  app.post("/api/search", async (req, res) => {
    const me = await identity(db, req);
    if (!me || me.sid !== req.headers["x-session-id"])
      return res.code(401).send();
    const input = searchInput.safeParse(req.body);
    if (!input.success) return res.code(400).send();
    return search(db, me.id, input.data);
  });
  const tasks = new TaskService(db);
  app.route({
    method: ["GET", "POST"],
    url: "/api/tasks",
    async handler(req, res) {
      res.header("Cache-Control", "no-store");
      const me = await identity(db, req);
      if (!me || req.headers["x-session-id"] !== me.sid)
        return res.code(401).send();
      const owner = me.id;
      if (req.method === "GET") return tasks.read(owner);
      const key = z.uuid().safeParse(req.headers["idempotency-key"]);
      const parsed = command.safeParse(req.body);
      if (!key.success || !parsed.success) return res.code(400).send();
      const result = await tasks.write(owner, key.data, parsed.data);
      return typeof result === "number" ? res.code(result).send() : result;
    },
  });
  // Only authenticated dev/staging adapter. Production remains on its
  // separately reviewed candidate and has no recurring route or DB grants.
  if (process.env.NODE_ENV !== "production") {
    preferenceRoutes(app, db);
    financeRoutes(app, db);
    const recurring = new RecurringTaskService(db);
    const habits = new HabitService(db);
    app.post("/api/habits", async (req, res) => {
      const me = await identity(db, req);
      if (!me || me.sid !== req.headers["x-session-id"])
        return res.code(401).send();
      const result = await habits.run(me.id, req.body);
      return typeof result === "number" ? res.code(result).send() : result;
    });
    app.post("/api/recurring-tasks", async (req, res) => {
      const me = await identity(db, req);
      if (!me || me.sid !== req.headers["x-session-id"])
        return res.code(401).send();
      const result = await recurring.run(me.id, req.body);
      return typeof result === "number" ? res.code(result).send() : result;
    });
  }
  return app;
}

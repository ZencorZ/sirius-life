import type { FastifyInstance } from "fastify";
import type { Database } from "./database";
import { identity } from "./auth";
import { AccountPreferencesService, devPreferenceModules } from "./account-preferences-service";

export function preferenceRoutes(app: FastifyInstance, db: Database) {
  if (process.env.NODE_ENV === "production") return;
  const service = new AccountPreferencesService(db, devPreferenceModules);
  app.route({
    method: ["GET", "POST"],
    url: "/api/account-preferences",
    async handler(req, res) {
      res.header("Cache-Control", "no-store");
      const me = await identity(db, req);
      if (!me || req.headers["x-session-id"] !== me.sid)
        return res.code(401).send();
      if (req.method === "GET" || req.method === "HEAD") {
        const result = await service.read(me.id);
        return typeof result === "number" ? res.code(result).send() : result;
      }
      const result = await service.patch(me.id, req.body);
      if (typeof result === "number") return res.code(result).send();
      if (result.status !== "changed" && result.status !== "unchanged")
        return res.code(409).send(result);
      return result;
    },
  });
  // A distinct versioned presentation result; old search clients keep their
  // previous response shape. Hide is not authorization for domain operations.
  app.post("/api/account-preferences/search", async (req, res) => {
    res.header("Cache-Control", "no-store");
    const me = await identity(db, req);
    if (!me || req.headers["x-session-id"] !== me.sid)
      return res.code(401).send();
    const result = await service.search(me.id, req.body);
    return typeof result === "number" ? res.code(result).send() : result;
  });
}

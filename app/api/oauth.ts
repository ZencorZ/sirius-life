import { RecurringTaskService } from "./recurring-task-service";
import { InboxService, inboxScopes } from "./inbox";
import { JournalService, journalScopes } from "./journal";
import { createServer, type IncomingMessage } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import Provider, { errors } from "oidc-provider";
import type { Database } from "./database";
import type { FastifyInstance } from "fastify";
import { sessionIdentity } from "./auth";
import { secret, digest } from "./tokens";
import {
  TaskService,
  scopes as taskScopes,
  record,
  authorized,
} from "./task-service";
import { serveTasks } from "./tools";
export const client = "sirius-local",
  callback = "http://localhost:5190/callback";
const scopes = [...taskScopes, ...journalScopes, ...inboxScopes];
const labels = [
  "Чтение задач",
  "Создание и изменение задач",
  "Предложения удаления с подтверждением в приложении",
  "Чтение дневника и настроения",
  "Запись дневника и настроения",
  "Предложения удаления записей дневника",
  "Чтение входящих",
  "Запись и распределение входящих",
];
export async function launch(
  db: Database,
  app: FastifyInstance,
  port = 5174,
  callbackPort = 5190,
) {
  if (process.env.NODE_ENV === "production") throw Error("Dev only");
  const callback = "http://localhost:" + callbackPort + "/callback";
  const host = "127.0.0.1:" + port,
    issuer = "http://" + host,
    resource = issuer + "/mcp";
  const metadata = issuer + "/.well-known/oauth-protected-resource/mcp";
  const csrf = secret(),
    service = new TaskService(db),
    journal = new JournalService(db),
    inbox = new InboxService(db),
    recurring = new RecurringTaskService(db);
  // Only this issuer can resolve its opaque access tokens. Keys never leave this process.
  const provider = new Provider(issuer, {
    jwks: {
      keys: [
        generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
          format: "jwk",
        }),
      ],
    },
    clients: [
      {
        client_id: client,
        redirect_uris: [callback],
        response_types: ["code"],
        grant_types: ["authorization_code"],
        token_endpoint_auth_method: "none",
        application_type: "native",
      },
    ],
    cookies: {
      keys: [secret()],
      short: { secure: false },
      long: { secure: false },
    },
    ttl: {
      AccessToken: 900,
      Grant: 900,
      Session: 900,
      Interaction: 300,
      AuthorizationCode: 60,
    },
    pkce: { required: () => true },
    features: {
      pushedAuthorizationRequests: { enabled: false },
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      resourceIndicators: {
        enabled: true,
        getResourceServerInfo(_ctx, indicator) {
          if (indicator !== resource) throw new errors.InvalidTarget();
          return {
            scope: scopes.join(" "),
            audience: resource,
            accessTokenFormat: "opaque",
            accessTokenTTL: 900,
          };
        },
      },
    },
    interactions: { url: (_ctx, i) => "/consent/" + i.uid },
    findAccount: async (_ctx, sub) => ({
      accountId: sub,
      claims: async () => ({ sub }),
    }),
  });
  provider.on("server_error", () => console.error("OAuth server error"));
  const oauth = provider.callback();
  const server = createServer(async (req, res) => {
    const end = (status: number, message = "") => {
      res.writeHead(status);
      res.end(message);
    };
    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      if (
        req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== issuer)
      )
        return end(403);
      const path = req.url?.split("?")[0];
      if (
        path === "/.well-known/oauth-protected-resource/mcp" ||
        path === "/.well-known/oauth-protected-resource"
      ) {
        res.setHeader("Content-Type", "application/json");
        return end(
          200,
          JSON.stringify({
            resource,
            authorization_servers: [issuer],
            scopes_supported: scopes,
            bearer_methods_supported: ["header"],
          }),
        );
      }
      if (path === "/mcp") {
        const challenge = () => {
          res.setHeader(
            "WWW-Authenticate",
            'Bearer resource_metadata="' + metadata + '"',
          );
          end(401);
        };
        const bearer = /^Bearer ([\w.-]{10,512})$/i.exec(
          req.headers.authorization ?? "",
        )?.[1];
        if (!bearer) return challenge();
        const t = await provider.AccessToken.find(bearer);
        if (
          !t?.accountId ||
          !t.grantId ||
          t.clientId !== client ||
          t.aud !== resource ||
          !t.exp ||
          t.exp <= Date.now() / 1000
        )
          return challenge();
        const actor = {
          owner: t.accountId,
          client,
          grant: t.grantId,
          permissions: t.scope?.split(" ") ?? [],
        };
        const grant = await authorized(db, actor);
        if (!grant) return challenge();
        actor.permissions = actor.permissions.filter((s) =>
          grant.scopes.includes(s),
        );
        if (!actor.permissions.length) return end(403);
        if (req.method !== "POST") {
          res.setHeader("Allow", "POST");
          return end(405);
        }
        if (
          !Number.isInteger(Number(req.headers["content-length"])) ||
          Number(req.headers["content-length"]) > 32768
        )
          return end(413);
        return await serveTasks(req, res, actor, service, journal, inbox, recurring);
      }
      if (path?.startsWith("/consent/")) {
        const i = await provider.interactionDetails(req, res);
        const me = await sessionIdentity(
          db,
          app.parseCookie(req.headers.cookie ?? "").life_local,
        );
        if (!me) return end(401, "Sign in to Sirius Life first");
        const requested = scopes.filter((s) =>
          String(i.params.scope).split(" ").includes(s),
        );
        if (
          path !== "/consent/" + i.uid ||
          !requested.length ||
          i.params.resource !== resource ||
          i.params.client_id !== client ||
          i.params.redirect_uri !== callback ||
          i.params.code_challenge_method !== "S256"
        )
          return end(400);
        const nonce = digest(csrf + i.uid + me.sid);
        if (req.method === "GET") {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return end(
            200,
            '<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width"><title>Доступ Sirius Life</title><h1>Разрешить доступ?</h1><p>Аккаунт ' +
              me.login.replace(/[^a-z0-9_-]/gi, "") +
              ' · клиент sirius-local · до 15 минут</p><p>Разрешайте доступ только для запущенного вами локального клиента. Отзыв в разделе MCP.</p><form method="post">' +
              requested
                .map(
                  (s) =>
                    '<p><label><input type="checkbox" checked name="' +
                    s +
                    '">' +
                    labels[scopes.indexOf(s)] +
                    "</label></p>",
                )
                .join("") +
              '<input type="hidden" name="nonce" value="' +
              nonce +
              '"><button name="choice" value="yes">Разрешить</button> <button name="choice" value="no">Отказать</button></form></html>',
          );
        }
        if (req.method !== "POST" || req.headers.origin !== issuer)
          return end(403);
        const body = await form(req);
        if (body.get("nonce") !== nonce) return end(403);

        const selected = requested.filter((s) => body.has(s));
        if (body.get("choice") !== "yes" || !selected.length) {
          await record(
            db,
            { owner: me.id, client, grant: digest(i.uid), permissions: [] },
            "consent",
            "denied",
          );
          return await provider.interactionFinished(req, res, {
            error: "access_denied",
          });
        }
        const grant = new provider.Grant({
          accountId: me.id,
          clientId: client,
        });
        grant.addResourceScope(resource, selected);
        grant.rejectResourceScope(
          resource,
          requested.filter((s) => !selected.includes(s)),
        );
        const id = await grant.save();
        await db.transaction(async (tx) => {
          const current = await sessionIdentity(
            tx,
            app.parseCookie(req.headers.cookie ?? "").life_local,
          );
          if (!current || current.sid !== me.sid) throw Error();
          await tx.query(
            "INSERT INTO mcp_grants VALUES($1,$2,$3,$4,now()+interval '15 minutes',NULL,$5)",
            [id, me.id, client, selected, digest(i.uid)],
          );
          await record(
            tx,
            { owner: me.id, client, grant: id, permissions: selected },
            "consent",
            "ok",
          );
        });
        return await provider.interactionFinished(
          req,
          res,
          { login: { accountId: me.id }, consent: { grantId: id } },
          { mergeWithLastSubmission: false },
        );
      }
      // Require a fresh interaction. Never forward application cookies to the provider.
      req.headers.cookie = (req.headers.cookie ?? "")
        .split(";")
        .filter(
          (v) =>
            v.trim().startsWith("_interaction") ||
            v.trim().startsWith("_resume"),
        )
        .join(";");
      if (
        !path ||
        !/^\/(?:auth(?:\/[A-Za-z0-9_-]+)?|token|jwks|\.well-known\/(?:openid-configuration|oauth-authorization-server))$/.test(
          path,
        )
      )
        return end(404);
      if (path === "/token") {
        const body = await form(req);
        if (
          body.getAll("resource").length !== 1 ||
          body.get("resource") !== resource
        ) {
          res.setHeader("Content-Type", "application/json");
          return end(400, '{"error":"invalid_target"}');
        }
        Object.assign(req, { body: Object.fromEntries(body) });
      }
      await oauth(req, res);
    } catch {
      if (!res.headersSent) end(400, "Request failed");
      else res.end();
    }
  });
  await new Promise<void>((ok, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", ok),
  );

  return {
    issuer,
    resource,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
async function form(req: IncomingMessage) {
  if (
    !req.headers["content-type"]?.startsWith(
      "application/x-www-form-urlencoded",
    )
  )
    throw Error();
  let s = "";
  for await (const b of req) {
    s += b;
    if (s.length > 8192) throw Error();
  }
  const params = new URLSearchParams(s);
  for (const k of params.keys())
    if (params.getAll(k).length !== 1) throw Error();
  return params;
}

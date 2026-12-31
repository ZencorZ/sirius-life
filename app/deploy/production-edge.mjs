// Private Life-only hop behind a separately verified TLS Caddy site.
// It never listens on a public interface, receives TLS key material, or joins the DB network.
import { createServer, request } from "node:http";
import { openSync, fstatSync, readFileSync, closeSync, constants } from "node:fs";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

const MAX_BODY = 32768;
// Bound connect + upstream headers before the existing 15s client socket idle limit.
const UPSTREAM_HEADER_DEADLINE_MS = 12000;
const privateHost = (s) => {
  if (typeof s !== "string" || isIP(s) !== 4) return false;
  const [a, b, , d] = s.split(".").map(Number);
  return d >= 2 && d <= 254 &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
};
const subnet = (s) => s.split(".").slice(0, 3).join(".");
export function edgeSettings(env) {
  const bind = env.LIFE_EDGE_BIND, caddyPeer = env.LIFE_EDGE_CADDY_PEER,
    webPeer = env.LIFE_EDGE_WEB_PEER, web = env.LIFE_EDGE_WEB,
    origin = env.LIFE_WEB_ORIGIN ?? "";
  if (env.NODE_ENV !== "production" || env.LIFE_EDGE_MODE !== "private-production" ||
      ![bind, caddyPeer, webPeer, web].every(privateHost) ||
      bind === caddyPeer || webPeer === web ||
      subnet(bind) !== subnet(caddyPeer) || subnet(webPeer) !== subnet(web) ||
      subnet(bind) === subnet(web) ||
      !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin) ||
      new URL(origin).origin !== origin ||
      isIP(new URL(origin).hostname) ||
      !new URL(origin).hostname.split(".").every((s) =>
        s.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)) ||
      env.LIFE_PROXY_SECRET_FILE !== "/run/secrets/proof")
    throw Error("Invalid private edge configuration");
  return { bind, caddyPeer, webPeer, web, origin };
}
function proofFromFile() {
  if (process.platform !== "linux") throw Error("Linux edge required");
  const fd = openSync("/run/secrets/proof", constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== 0 || ![0o400, 0o440].includes(stat.mode & 0o7777) || stat.size > 64)
      throw Error("Protected proof required");
    const proof = readFileSync(fd, "utf8").replace(/\r?\n$/, "");
    if (!/^[A-Za-z0-9_-]{43}$/.test(proof) ||
        Buffer.from(proof, "base64url").toString("base64url") !== proof)
      throw Error("Invalid proof");
    return proof;
  } finally { closeSync(fd); }
}
export function canonicalClientIP(value) {
  if (typeof value !== "string" || !isIP(value) || value.includes("%")) return;
  if (isIP(value) === 4) return value;
  const normalized = new URL("http://[" + value + "]").hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(normalized);
  if (!mapped) return normalized;
  const a = Number.parseInt(mapped[1], 16), b = Number.parseInt(mapped[2], 16);
  return [a >> 8, a & 255, b >> 8, b & 255].join(".");
}
const accepted = new Set([
  "host", "origin", "cookie", "x-csrf-token", "x-session-id",
  "idempotency-key", "content-type", "accept", "if-none-match", "if-modified-since",
  "x-forwarded-proto", "x-forwarded-for", "content-length", "transfer-encoding",
]);
function allowedRoute(method, url) {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//") ||
      /[\\#\r\n]/.test(url)) return false;
  if (method === "POST" && url === "/api/search") return true;
  const path = url.split("?")[0];
  if (["GET", "HEAD"].includes(method))
    return path === "/" || /^\/assets\/[A-Za-z0-9._-]+$/.test(path) ||
      ["/api/auth/csrf", "/api/auth/me", "/api/auth/sessions", "/api/tasks",
       "/api/journal", "/api/inbox"].includes(path);
  if (method === "POST")
    return ["/api/auth/login", "/api/auth/register", "/api/auth/reset-password",
      "/api/auth/logout", "/api/auth/logout-all", "/api/tasks", "/api/journal",
      "/api/journal/decision", "/api/inbox"].includes(path);
  return method === "DELETE" && /^\/api\/auth\/sessions\/[0-9a-f-]{36}$/.test(path);
}
export function edgeHeaders({ rawHeaders, remoteAddress, method, url }, config) {
  if (remoteAddress !== config.caddyPeer || !allowedRoute(method, url)) return;
  const headers = {};
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const key = rawHeaders[i].toLowerCase(), value = rawHeaders[i + 1];
    if (key === "forwarded" || key === "x-real-ip" || key === "x-life-proxy" ||
        (key.startsWith("x-forwarded-") && !["x-forwarded-proto", "x-forwarded-for"].includes(key))) return;
    if (!accepted.has(key)) continue;
    if (Object.hasOwn(headers, key)) return;
    headers[key] = value;
  }
  // Caddy/HTTP2 may coalesce Cookie lines. Reject ambiguous cookie names
  // even when a duplicate no longer appears as a separate raw header.
  if (headers.cookie) {
    const names = new Set();
    if (/[,\r\n]/.test(headers.cookie)) return;
    for (const part of headers.cookie.split(";")) {
      const match = /^\s*([^=;\s]+)=/.exec(part);
      if (!match || names.has(match[1])) return;
      names.add(match[1]);
    }
  }
  if ("https://" + headers.host !== config.origin ||
      headers["x-forwarded-proto"] !== "https" ||
      ((headers.origin !== undefined || !["GET", "HEAD"].includes(method)) &&
       headers.origin !== config.origin) ||
      !canonicalClientIP(headers["x-forwarded-for"]) ||
      (headers["content-length"] !== undefined &&
       (!/^\d+$/.test(headers["content-length"]) || +headers["content-length"] > MAX_BODY)) ||
      (headers["transfer-encoding"] !== undefined &&
       (headers["content-length"] !== undefined || headers["transfer-encoding"].toLowerCase() !== "chunked")))
    return;
  headers["x-forwarded-for"] = canonicalClientIP(headers["x-forwarded-for"]);
  delete headers["content-length"];
  delete headers["transfer-encoding"];
  return headers;
}
const responseHeaders = new Set([
  "content-type", "content-length", "cache-control", "content-security-policy",
  "set-cookie", "etag", "last-modified", "vary",
]);
function upstream(config, path, method, headers, body) {
  return request({
    host: config.web, port: 8080, localAddress: config.webPeer, path, method,
    headers: { ...headers, "x-life-proxy": config.proof, "content-length": body.length },
    timeout: 15000,
  });
}
function inspectHealth(config) {
  return new Promise((resolve, reject) => {
    const out = upstream(config, "/health/ready", "GET", {
      host: new URL(config.origin).host, "x-forwarded-proto": "https", "x-forwarded-for": "127.0.0.1",
    }, Buffer.alloc(0));
    const deadline = setTimeout(() => out.destroy(), 10000);
    out.once("response", (res) => {
      res.resume();
      res.once("end", () => {
        clearTimeout(deadline);
        res.statusCode === 204 ? resolve() : reject(Error("Private readiness failed"));
      });
    });
    out.once("timeout", () => out.destroy());
    out.once("error", () => { clearTimeout(deadline); reject(Error("Private readiness failed")); });
    out.end();
  });
}
export function buildEdge(config) {
  let active = 0;
  const edge = createServer({
    maxHeaderSize: 16384, requestTimeout: 15000, headersTimeout: 10000,
    keepAliveTimeout: 5000,
  }, async (req, res) => {
    const reject = (status) => {
      if (!res.headersSent) res.writeHead(status, { "Cache-Control": "no-store", Connection: "close" });
      res.end();
    };
    const headers = edgeHeaders({
      rawHeaders: req.rawHeaders, remoteAddress: req.socket.remoteAddress, method: req.method, url: req.url,
    }, config);
    if (!headers) { reject(403); return; }
    if (active >= 16) { reject(503); return; }
    active++;
    let out, upstreamDeadline, released = false, bodyComplete = false;
    const finish = () => {
      if (released) return;
      released = true;
      active--;
      clearTimeout(deadline);
      clearTimeout(upstreamDeadline);
    };
    const failUpstream = (status) => {
      if (released || res.destroyed || res.writableEnded) return;
      clearTimeout(upstreamDeadline);
      // A valid request whose upstream has not produced headers gets a bounded
      // empty gateway response, not an unexplained incoming TCP reset. Never
      // turn a truncated already-started response into a successful response.
      if (res.headersSent) res.destroy(); else reject(status);
      out?.destroy();
    };
    const deadline = setTimeout(() => {
      if (bodyComplete) failUpstream(504);
      else { out?.destroy(); req.destroy(); res.destroy(); finish(); }
    }, 20000);
    res.once("finish", finish);
    res.once("close", () => { out?.destroy(); finish(); });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) { reject(413); req.destroy(); return; }
        chunks.push(chunk);
      }
      if (released || req.aborted) return;
      if (size && ["GET", "HEAD"].includes(req.method)) { reject(400); return; }
      const body = Buffer.concat(chunks, size);
      bodyComplete = true;
      // Node's request socket timeout does not reliably bound an unresolved TCP
      // connect. The absolute header deadline begins before creating the socket.
      upstreamDeadline = setTimeout(() => failUpstream(504), UPSTREAM_HEADER_DEADLINE_MS);
      out = upstream(config, req.url, req.method, headers, body);
      out.once("timeout", () => failUpstream(504));
      out.once("error", () => failUpstream(502));
      out.once("response", (up) => {
        if (released || res.destroyed || res.writableEnded) { up.destroy(); return; }
        clearTimeout(upstreamDeadline);
        const response = {};
        for (const [key, value] of Object.entries(up.headers))
          if (responseHeaders.has(key)) response[key] = value;
        up.once("error", () => res.destroy());
        up.once("aborted", () => res.destroy());
        try { res.writeHead(up.statusCode, response); up.pipe(res); }
        catch { up.destroy(); failUpstream(502); }
      });
      out.end(body);
    } catch {
      if (bodyComplete) failUpstream(502);
      else if (!res.destroyed && !res.writableEnded) reject(400);
    }
  });
  edge.maxConnections = 32;
  edge.setTimeout(15000);
  return edge;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = { ...edgeSettings(process.env), proof: proofFromFile() };
    if (process.argv.length === 3 && process.argv[2] === "check") {
      await inspectHealth(config);
    } else if (process.argv.length === 2) {
      const app = buildEdge(config);
      app.on("error", () => { console.error("Private Life edge failed"); process.exitCode = 1; });
      app.listen(8081, config.bind);
      process.once("SIGTERM", () => app.close());
    } else throw Error("Unknown edge command");
  } catch { console.error("Private Life edge failed"); process.exitCode = 1; }
}

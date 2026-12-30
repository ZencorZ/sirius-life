// Loopback-only TLS fixture for the secure-staging contract.
import { createServer } from "node:https";
import { request } from "node:http";
import { readFileSync } from "node:fs";
const secret = (name) => readFileSync("/run/secrets/" + name);
const proof = secret("proof").toString().trim();
if (!/^[A-Za-z0-9_-]{43}$/.test(proof)) throw Error("Invalid proof");
const proxy = createServer(
  { cert: secret("certificate"), key: secret("tls_key") },
  (req, res) => {
    const deny = () => res.writeHead(403).end();
    if (
      req.socket.servername !== "localhost" ||
      req.headers.host !== "localhost:8443" ||
      !req.url.startsWith("/") ||
      req.url.startsWith("//")
    )
      return deny();
    const headers = {};
    for (const [key, values] of Object.entries(req.headersDistinct)) {
      if (
        /^(forwarded|x-real-ip|x-life-proxy|x-forwarded-.*)$/i.test(key) ||
        values.length !== 1
      )
        return deny();
      if (
        [
          "host",
          "origin",
          "cookie",
          "x-csrf-token",
          "x-session-id",
          "idempotency-key",
          "content-type",
          "accept",
          "if-none-match",
          "if-modified-since",
        ].includes(key)
      )
        headers[key] = values[0];
    }
    const out = request(
      {
        host: "127.0.0.1",
        port: 8080,
        path: req.url,
        method: req.method,
        headers: {
          ...headers,
          "x-life-proxy": proof,
          "x-forwarded-proto": "https",
          "x-forwarded-for": req.socket.remoteAddress,
        },
      },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      },
    );
    out.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.on("aborted", () => out.destroy());
    req.pipe(out);
  },
);
proxy.listen(8443, "127.0.0.1");
process.once("SIGTERM", () => proxy.close());

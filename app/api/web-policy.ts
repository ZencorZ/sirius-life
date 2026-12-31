import type { FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export type ProxyProfile = { origin: string; peer: string; proof: string };
const verified = new WeakMap<FastifyRequest, string>();
export const sessionCookie = (secure: boolean) =>
  secure ? "__Host-life" : "life_local";
export function verifiedProxy(req: FastifyRequest) {
  return verified.get(req);
}
export function validWebRequest(req: FastifyRequest, profile?: ProxyProfile) {
  if (!req.raw.url?.startsWith("/") || req.raw.url.startsWith("//")) return false;
  const h = req.headers;
  const origin = profile?.origin ?? "http://" + h.host;
  const mutating = !["GET", "HEAD"].includes(req.method);
  if ((mutating || h.origin !== undefined) && h.origin !== origin) return false;
  const seen = new Set<string>();
  for (let i = 0; i < req.raw.rawHeaders.length; i += 2) {
    const key = req.raw.rawHeaders[i].toLowerCase();
    if (
      [
        "origin",
        "host",
        "cookie",
        "x-life-proxy",
        "x-session-id",
        "x-csrf-token",
        "idempotency-key",
      ].includes(key) ||
      key.startsWith("x-forwarded-")
    ) {
      if (seen.has(key)) return false;
      seen.add(key);
    }
    if (
      key === "forwarded" ||
      key === "x-real-ip" ||
      (key.startsWith("x-forwarded-") &&
        (!profile || !["x-forwarded-proto", "x-forwarded-for"].includes(key)))
    )
      return false;
  }
  if (!profile)
    return !h["x-life-proxy"] && /^127\.0\.0\.1(:\d+)?$/.test(h.host ?? "");
  const client = h["x-forwarded-for"],
    proof = h["x-life-proxy"];
  if (
    req.raw.socket.remoteAddress !== profile.peer ||
    "https://" + h.host !== profile.origin ||
    h["x-forwarded-proto"] !== "https" ||
    typeof client !== "string" ||
    !isIP(client) ||
    client.includes("%") ||
    typeof proof !== "string" ||
    !/^[-_a-zA-Z0-9]{43}$/.test(proof) ||
    !timingSafeEqual(Buffer.from(profile.proof), Buffer.from(proof))
  )
    return false;
  const canonical = isIP(client) === 6
    ? new URL("http://[" + client + "]").hostname.slice(1, -1) : client;
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(canonical);
  if (mapped) {
    const a = Number.parseInt(mapped[1], 16), b = Number.parseInt(mapped[2], 16);
    verified.set(req, [a >> 8, a & 255, b >> 8, b & 255].join("."));
  } else verified.set(req, canonical);
  return true;
}

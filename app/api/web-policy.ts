import type { FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export type ProxyProfile = { origin: string; peer: "127.0.0.1"; proof: string };
const verified = new WeakMap<FastifyRequest, string>();
export const sessionCookie = (secure: boolean) =>
  secure ? "__Host-life" : "life_local";
export function verifiedProxy(req: FastifyRequest) {
  return verified.get(req);
}
export function validWebRequest(req: FastifyRequest, profile?: ProxyProfile) {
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
  verified.set(
    req,
    isIP(client) === 6 ? new URL("http://[" + client + "]").hostname : client,
  );
  return true;
}

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import type { ProxyProfile } from "./web-policy";

export type RuntimeCommand = "serve" | "migrate" | "check-schema" | "admin";
type Role = "life_prod_app" | "life_prod_migrator" | "life_prod_issuer";
const roles: Readonly<Record<RuntimeCommand, Role>> = Object.freeze({
  serve: "life_prod_app",
  "check-schema": "life_prod_app",
  migrate: "life_prod_migrator",
  admin: "life_prod_issuer",
});
function privateHost(address: string | undefined): address is string {
  if (!address || isIP(address) !== 4) return false;
  const [a, b, , d] = address.split(".").map(Number);
  return (
    d >= 2 && d <= 254 &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
  );
}
const subnet = (address: string) => address.split(".").slice(0, 3).join(".");
function originValid(value: string) {
  // Exactly one canonical HTTPS DNS hostname on the default port. No IP,
  // userinfo, path, wildcard, or implicit localhost production profile.
  if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value)) return false;
  const url = new URL(value);
  return url.origin === value && !isIP(url.hostname) &&
    url.hostname.split(".").every((part) =>
      part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)
    );
}
export type ProductionAdmission = Readonly<{
  authorization: "production-preview-v1";
  revision: string;
  origin: string;
  webBind: string;
  proxyPeer: string;
  databaseHost: string;
  database: "life_prod";
  deploymentId: string;
}>;
export function parseProductionSettings(env: NodeJS.ProcessEnv, command?: RuntimeCommand) {
  const origin = env.LIFE_WEB_ORIGIN ?? "";
  const host = env.LIFE_BIND_HOST, peer = env.LIFE_TRUSTED_PROXY, db = env.LIFE_PG_HOST;
  const revision = env.LIFE_REVISION ?? "";
  const deploymentId = env.LIFE_DEPLOYMENT_ID ?? "";
  const passwordFile = env.LIFE_PG_PASSWORD_FILE ?? "";
  const proofFile = env.LIFE_PROXY_SECRET_FILE;
  const releaseFile = env.LIFE_RELEASE_FILE ?? "";
  if (
    env.NODE_ENV !== "production" || env.LIFE_MODE !== "secure-production" ||
    !command || !Object.hasOwn(roles, command) ||
    !privateHost(host) || !privateHost(peer) || !privateHost(db) ||
    host === peer || subnet(host) !== subnet(peer) || subnet(host) === subnet(db) ||
    !originValid(origin) || !/^[a-f0-9]{40}$/.test(revision) ||
    !/^[a-f0-9]{32}$/.test(deploymentId) ||
    env.LIFE_PORT !== "8080" || env.LIFE_PG_PORT !== "5432" ||
    env.LIFE_PG_DATABASE !== "life_prod" || env.LIFE_PG_USER !== roles[command] ||
    env.LIFE_MCP_ENABLED !== "false" || env.LIFE_PG_PASSWORD !== undefined ||
    !isAbsolute(passwordFile) || !isAbsolute(releaseFile) || passwordFile === releaseFile ||
    (command === "serve" ? !proofFile || !isAbsolute(proofFile) ||
      proofFile === passwordFile || proofFile === releaseFile : proofFile !== undefined)
  ) throw Error("Invalid production preview settings");
  const admission: ProductionAdmission = {
    authorization: "production-preview-v1", revision, origin, webBind: host,
    proxyPeer: peer, databaseHost: db, database: "life_prod", deploymentId,
  };
  return { command, admission, passwordFile, proofFile, releaseFile, role: roles[command] };
}
export function checkProductionAdmission(content: string, expected: ProductionAdmission) {
  const value = JSON.parse(content) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, val]) =>
        Object.hasOwn(value, key) && (value as Record<string, unknown>)[key] === val
      )) throw Error("Production preview admission mismatch");
}
async function protectedFile(path: string) {
  // Production secrets/admission are operator-owned, read-only bind mounts.
  // Never follow a symlink, accept a writable file, or read an unbounded input.
  if (process.platform !== "linux") throw Error("Linux production preview required");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== 0 ||
        ![0o400, 0o440].includes(stat.mode & 0o7777) || stat.size > 4096)
      throw Error("Protected production file required");
    return await file.readFile("utf8");
  } finally { await file.close(); }
}

export type ProductionConfig = Readonly<{
  kind: "production";
  command: RuntimeCommand;
  deploymentId: string;
  host: string;
  port: 8080;
  proxy?: Readonly<ProxyProfile>;
  pg: Readonly<{ host: string; port: 5432; user: Role; database: "life_prod"; password: string }>;
}>;
const validated = new WeakSet<ProductionConfig>();
export function isProductionConfig(value: unknown): value is ProductionConfig {
  return typeof value === "object" && value !== null && validated.has(value as ProductionConfig);
}
export async function productionConfig(env: NodeJS.ProcessEnv, command?: RuntimeCommand) {
  const c = parseProductionSettings(env, command);
  checkProductionAdmission(await protectedFile(c.releaseFile), c.admission);
  const password = (await protectedFile(c.passwordFile)).replace(/\r?\n$/, "");
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error("Invalid production database password");
  let proxy: Readonly<ProxyProfile> | undefined;
  if (c.command === "serve" && c.proofFile) {
    const proof = (await protectedFile(c.proofFile)).replace(/\r?\n$/, "");
    if (!/^[A-Za-z0-9_-]{43}$/.test(proof) ||
        Buffer.from(proof, "base64url").toString("base64url") !== proof)
      throw Error("Invalid production proxy proof");
    proxy = Object.freeze({ origin: c.admission.origin, peer: c.admission.proxyPeer, proof });
  }
  const config: ProductionConfig = Object.freeze({
    kind: "production", command: c.command, deploymentId: c.admission.deploymentId,
    host: c.admission.webBind, port: 8080, proxy,
    pg: Object.freeze({ host: c.admission.databaseHost, port: 5432,
      user: c.role, database: c.admission.database, password }),
  });
  validated.add(config);
  return config;
}

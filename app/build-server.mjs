import { build } from "esbuild";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import { resolve } from "node:path";

// Build the optimized client even when staging uses NODE_ENV=test.
process.env.NODE_ENV = "production";
const { build: buildWeb } = await import("vite");
await buildWeb({
  root: "web",
  build: { outDir: resolve("dist/public"), emptyOutDir: true },
});

// Keep native packages external for target-platform npm ci.
await build({
  entryPoints: ["api/runtime.ts"],
  outfile: "dist/runtime.mjs",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  packages: "external",
  alias: { "@life/contracts": resolve("contracts/index.ts") },
});
for (const name of await readdir("api")) {
  if (/^\d+\.sql$/.test(name)) await copyFile("api/" + name, "dist/" + name);
}
for (const dir of ["api", "contracts", "web"]) {
  await mkdir("dist/" + dir, { recursive: true });
  await copyFile(dir + "/package.json", "dist/" + dir + "/package.json");
}
for (const name of ["package.json", "package-lock.json"])
  await copyFile(name, "dist/" + name);

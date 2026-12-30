import { fileURLToPath } from "node:url";
import { open, unlink, lstat, realpath } from "node:fs/promises";
import { join, isAbsolute, relative, sep } from "node:path";
import type { Database } from "./database";
import { issue, revokeInvite } from "./tokens";
export async function deliver(
  db: Database,
  command: string,
  login: string,
  dir: string,
  strict: boolean,
) {
  if (command === "revoke-invite") {
    await revokeInvite(db, login);
    return;
  }
  if (command !== "invite" && command !== "reset-verified")
    throw Error("Invalid action");
  if (strict) {
    const stat = await lstat(dir);
    // A different working directory must not allow delivery inside dist/public.
    const artifact = await realpath(
      fileURLToPath(new URL(".", import.meta.url)),
    );
    const outside = relative(artifact, dir);
    if (
      !outside.startsWith(".." + sep) ||
      !relative(process.cwd(), dir).startsWith(".." + sep) ||
      !isAbsolute(dir) ||
      (await realpath(dir)) !== dir ||
      !stat.isDirectory() ||
      !process.getuid ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077
    )
      throw Error("Private Linux directory required");
  }
  const file = join(dir, command + ".secret");
  const handle = await open(file, "wx", 0o600);
  try {
    try {
      await issue(
        db,
        login,
        command === "invite" ? "invite" : "reset",
        async (token) => {
          await handle.writeFile(token);
          await handle.sync();
        },
      );
    } finally {
      await handle.close();
    }
  } catch (e) {
    await unlink(file);
    throw e;
  }
}

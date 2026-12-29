import { open, mkdir, unlink } from "node:fs/promises";
import { embedded, postgres } from "./database";
import { migrate } from "./migrations";
import { issue } from "./tokens";
async function main() {
  const [mode, command, login, ...rest] = process.argv.slice(2);
  if (
    process.env.NODE_ENV === "production" ||
    !["pg", "local"].includes(mode) ||
    rest.length ||
    !(
      (command === "invite" && login === undefined) ||
      (command === "reset-verified" && login)
    )
  )
    throw Error();
  const db = mode === "pg" ? postgres() : embedded(".data");
  try {
    await migrate(db, mode === "pg");
    await mkdir(".tools", { recursive: true });
    const file = ".tools/" + command + ".secret";
    const handle = await open(file, "wx", 0o600);
    try {
      try {
        await handle.writeFile(await issue(db, login));
      } finally {
        await handle.close();
      }
    } catch (e) {
      await unlink(file);
      throw e;
    }
    console.log("Private delivery file: " + file);
  } finally {
    await db.close();
  }
}
main().catch(() => {
  console.error("Failed. Check mode, account, DB and existing delivery file.");
  process.exitCode = 1;
});

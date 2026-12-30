import { mkdir } from "node:fs/promises";
import { embedded, postgres } from "./database";
import { migrate } from "./migrations";
import { deliver } from "./delivery";
async function main() {
  const [mode, command, login, ...extra] = process.argv.slice(2);
  if (
    process.env.NODE_ENV === "production" ||
    (process.env.LIFE_MODE && process.env.LIFE_MODE !== "dev") ||
    !["pg", "local"].includes(mode) ||
    extra.length ||
    !login
  )
    throw Error();
  const db = mode === "pg" ? postgres() : embedded(".data");
  try {
    await migrate(db, mode === "pg");
    await mkdir(".tools", { recursive: true });
    await deliver(db, command, login, ".tools", false);
    console.log(
      command === "revoke-invite"
        ? "Invitation revoked"
        : "Private delivery file: .tools/" + command + ".secret",
    );
  } finally {
    await db.close();
  }
}
main().catch(() => {
  console.error("Failed. Check mode, account, DB and existing delivery file.");
  process.exitCode = 1;
});

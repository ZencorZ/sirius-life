import { postgres } from "./database";
import { migrate } from "./migrations";
const db = postgres();
try {
  await migrate(db);
  console.log("Local PostgreSQL schema ready");
} finally {
  await db.close();
}

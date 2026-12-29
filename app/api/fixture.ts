import { randomUUID } from "node:crypto";
import { postgres } from "./database";
import { migrate } from "./migrations";

export async function fixture() {
  const schema = "test_" + randomUUID().replaceAll("-", "");
  const admin = postgres();
  const open = () => postgres(schema);
  try {
    await admin.query("CREATE SCHEMA " + schema);
  } finally {
    await admin.close();
  }
  const drop = async () => {
    const db = postgres();
    try {
      await db.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await db.close();
    }
  };
  const db = open();
  try {
    await migrate(db);
    return { open, drop };
  } catch (error) {
    await drop();
    throw error;
  } finally {
    await db.close();
  }
}

import type { RowDataPacket } from "mysql2";
import { getPool } from "@/lib/db";

/** Adds a column only when it is missing. Returns true when the column was created. */
export async function addColumnIfMissing(table: string, column: string, definition: string) {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, column],
  );
  if (rows.length > 0) return false;
  await getPool().query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

export async function tableExists(table: string) {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table],
  );
  return rows.length > 0;
}

/** Caches a schema setup promise, and clears it on failure so the next request retries. */
export function once(setup: () => Promise<void>) {
  let ready: Promise<void> | null = null;
  return () => {
    if (!ready) {
      ready = setup().catch((error) => {
        ready = null;
        throw error;
      });
    }
    return ready;
  };
}

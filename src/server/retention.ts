import { sql } from "drizzle-orm";
import type { Db } from "./db/client.ts";

export type RetentionResult = { checksDeleted: number; incidentsDeleted: number };

const DAY_MS = 86_400_000;

/** Deletes in batches so a large backlog never holds one long lock on the table. */
async function deleteInBatches(
  db: Db,
  batch: (limit: number) => ReturnType<typeof sql>,
  batchSize: number,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await db.execute<{ n: number }>(batch(batchSize));
    const deleted = Number(rows[0]?.n ?? 0);
    total += deleted;
    // A short batch means nothing older is left: no extra round trip to find zero rows.
    if (deleted < batchSize) return total;
  }
}

export async function runRetention(options: {
  db: Db;
  now?: Date;
  checkDays: number;
  incidentDays: number;
  batchSize?: number;
}): Promise<RetentionResult> {
  const { db, checkDays, incidentDays } = options;
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? 5000;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error("batchSize must be >= 1");
  const checksBefore = new Date(now.getTime() - checkDays * DAY_MS).toISOString();
  const incidentsBefore = new Date(now.getTime() - incidentDays * DAY_MS).toISOString();

  const checksDeleted = await deleteInBatches(
    db,
    (limit) => sql`with gone as (
      delete from msl.checks where id in (
        select id from msl.checks where checked_at < ${checksBefore}::timestamptz limit ${limit})
      returning 1)
      select count(*)::int as n from gone`,
    batchSize,
  );
  // Open incidents (ended_at null) are never deleted, however old they are.
  const incidentsDeleted = await deleteInBatches(
    db,
    (limit) => sql`with gone as (
      delete from msl.incidents where id in (
        select id from msl.incidents
        where ended_at is not null and ended_at < ${incidentsBefore}::timestamptz limit ${limit})
      returning 1)
      select count(*)::int as n from gone`,
    batchSize,
  );
  return { checksDeleted, incidentsDeleted };
}

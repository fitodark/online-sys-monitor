import postgres from "postgres";

// Shared test helper. Imports packages only, so it type-checks before the schema exists.
export const TEST_DATABASE_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://msl:msl@127.0.0.1:55432/msl_test";

export function createTestSql(): postgres.Sql {
  return postgres(TEST_DATABASE_URL, { max: 5, onnotice: () => {} });
}

// Empties every table §4 defines. Call it in beforeEach of any test that writes rows.
export async function resetDb(sql: postgres.Sql): Promise<void> {
  await sql`truncate table msl.audit_events, msl.incidents, msl.checks, msl.systems, msl.users restart identity cascade`;
}

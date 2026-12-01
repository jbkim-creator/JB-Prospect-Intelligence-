// Staging adapter. Supply a restricted database login via server secrets only.
import postgres from "npm:postgres@3.4.7";
import type { Database, Tx } from "./repository.ts";
export function connectDatabase(url: string): Database {
  if (!url) throw Error("missing database configuration");
  const sql = postgres(url, {
    prepare: false,
    max: 1,
    ssl: "verify-full",
    connect_timeout: 5,
    idle_timeout: 20,
  });
  return {
    async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
      return await sql.begin(async (scoped) => {
        const [session] = await scoped`select current_user as role`;
        if (session.role !== "jbro_network_staging_login") {
          throw Error("incorrect database role");
        }
        const tx: Tx = {
          async query(statement, params) {
            return Array.from(
              await scoped.unsafe(statement, params as never[]),
            );
          },
        };
        return await fn(tx);
      }) as T;
    },
  };
}

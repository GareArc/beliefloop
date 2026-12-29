import { SQL } from "bun"

// Any number, if no other lock of the application has it.
const HELD = 7_990_001
const DEADLINE_MS = 20_000

// Stops whoever writes the first row of `table` for which `when` holds, until `release` or `lose`. A test then knows exactly
// how far another process came, and can kill it there without a switch in the process. `when` is SQL about the row `new`.
export async function holdWrite(databaseUrl: string, table: string, when: string) {
  const client = new SQL(databaseUrl, { max: 1 })
  await client.unsafe(`select pg_advisory_lock(${HELD})`)
  await client.unsafe(`
    create function hold_write() returns trigger language plpgsql as $$
    begin
      if ${when} then perform pg_advisory_xact_lock_shared(${HELD}); end if;
      return new;
    end $$;
    create trigger hold_write before insert or update on ${table} for each row execute function hold_write();
  `)
  const waiting = `select pid from pg_locks where locktype = 'advisory' and objid = ${HELD} and not granted and database = (select oid from pg_database where datname = current_database())`
  const end = async () => {
    await client.unsafe(`select pg_advisory_unlock(${HELD})`)
    await client.unsafe(`drop function hold_write() cascade`)
    await client.close()
  }
  return {
    async reached(): Promise<void> {
      for (const until = Date.now() + DEADLINE_MS; Date.now() < until; await Bun.sleep(10)) if ((await client.unsafe(waiting)).length > 0) return
      throw new Error(`Nobody wrote to ${table}`)
    },
    // The write goes on. If its process is dead, PostgreSQL finds that out only after the statement.
    release: end,
    // The write never happens, as if its process had died just before it.
    async lose(): Promise<void> {
      await client.unsafe(`select pg_terminate_backend(pid) from (${waiting}) as held`)
      while ((await client.unsafe(waiting)).length > 0) await Bun.sleep(10)
      await end()
    },
  }
}

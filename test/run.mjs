import { runContract } from './contract.mjs';
import { memoryStore } from '../src/store-memory.mjs';
import { sqliteStore } from '../src/store.mjs';
import { postgresStore, SCHEMA_POSTGRES } from '../src/store-postgres.mjs';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';

const report = {
  pass: 0, fail: 0, failures: [],
  async test(title, fn) {
    const checks = [];
    const ok = (cond, label) => { checks.push([!!cond, label]); cond ? this.pass++ : this.fail++;
      if (!cond) this.failures.push(`${title} -> ${label}`); };
    try { await fn(ok); } catch (e) { this.fail++; this.failures.push(`${title} -> threw ${e.message}`); checks.push([false, `threw ${e.message}`]); }
    const bad = checks.filter(c => !c[0]);
    console.log(`  ${bad.length ? 'FAIL' : 'pass'}  ${title}`);
    for (const [good, label] of checks) if (!good || process.env.VERBOSE) console.log(`        ${good ? '-' : 'x'} ${label}`);
  },
};

const backends = [];
{ let s = memoryStore();
  backends.push({ name: 'memory', durable: false, reset: async () => { s = memoryStore(); }, connect: async () => s }); }
{ let dir, file, open = [];
  backends.push({ name: 'sqlite', durable: true,
    // Close every handle before deleting the directory: Windows refuses to unlink an open file.
    reset: async () => { for (const s of open) { try { s.close(); } catch {} } open = [];
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), 'foureyes-')); file = join(dir, 'approvals.db'); },
    connect: async () => { const s = sqliteStore(file); open.push(s); return s; } }); }

let pool;
try {
  const { default: pg } = await import('pg');
  pool = new pg.Pool({ host: process.env.PGHOST ?? '/tmp', port: +(process.env.PGPORT ?? 5433),
    user: process.env.PGUSER ?? 'postgres', database: process.env.PGDATABASE ?? 'foureyes_test', max: 8 });
  await pool.query(SCHEMA_POSTGRES);
  backends.push({ name: 'postgres', durable: true,
    reset: async () => { await pool.query('TRUNCATE requests, votes, delegations CASCADE'); },
    connect: async () => postgresStore({ pool, schema: false }) });
} catch (e) {
  const why = e.message.split('\n')[0];
  // A Pool exists from the moment it is constructed, before anything has connected, and the
  // contention section further down tests `pool` to decide whether Postgres is there. Clear it,
  // or an unreachable server turns into failures instead of a skip.
  await pool?.end().catch(() => {});
  pool = undefined;
  // Locally, no Postgres just means fewer backends. In CI it means fifty checks silently
  // did not run, and the suite still says it passed. Make that a failure where it matters.
  if (process.env.FOUREYES_REQUIRE_POSTGRES) {
    console.error(`\npostgres was required but is unavailable: ${why}`);
    process.exit(1);
  }
  console.log(`\n(skipping postgres: ${why})`);
}

for (const b of backends) {
  console.log(`\n== ${b.name} ==`);
  await runContract(b, report);
}
{
  console.log('\n== command line ==');
  const { runCli } = await import('./cli.mjs');
  await runCli(report);
}
{
  console.log('\n== framework adapters ==');
  const { runAdapters } = await import('./adapters.mjs');
  await runAdapters(report);
}
{
  console.log('\n== links, server and notifiers ==');
  const { runWeb } = await import('./web.mjs');
  await runWeb(report);
}
if (pool) {
  console.log('\n== postgres under contention ==');
  const { runRace } = await import('./race.mjs');
  await runRace(pool, report);
}
await pool?.end();
console.log(`\n${report.pass} passed, ${report.fail} failed`);
if (report.fail) { console.log('\nfailures:'); for (const f of report.failures) console.log('  ' + f); }
// Windows asserts inside libuv when a process exits while a piped stdout is still draining,
// so let the loop end on its own; only force it if something is still holding it open.
process.exitCode = report.fail ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 2000).unref();

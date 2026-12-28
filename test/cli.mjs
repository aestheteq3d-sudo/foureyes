import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createGate } from '../src/index.mjs';
import { sqliteStore } from '../src/store.mjs';
const run = promisify(execFile);

export async function runCli(report) {
  const T = (t, fn) => report.test(`cli: ${t}`, fn);
  const db = join(mkdtempSync(join(tmpdir(), 'foureyes-cli-')), 'approvals.db');
  const cli = async (...args) => {
    try { const { stdout, stderr } = await run(process.execPath, ['--no-warnings', 'bin/foureyes.mjs', ...args, '--store', `sqlite:${db}`], { cwd: process.cwd() });
      return { code: 0, out: stdout, err: stderr };
    } catch (e) { return { code: e.code ?? 1, out: e.stdout ?? '', err: e.stderr ?? e.message }; }
  };

  await T('it explains itself and refuses nonsense', async ok => {
    const help = await cli('help');
    ok(help.code === 0 && /approvals for agents/.test(help.out), 'help works');
    const bad = await cli('frobnicate');
    ok(bad.code === 2 && /unknown command/.test(bad.err), 'an unknown command exits 2');
    const empty = await cli('pending');
    ok(empty.code === 0 && /nothing is waiting/.test(empty.out), 'an empty queue says so');
  });

  // seed one request through the library, exactly as an app would
  const gate = createGate({ store: sqliteStore(db) });
  let ran = 0;
  const guarded = gate.guard(async ({ table }) => { ran++; return `dropped ${table}`; },
    { when: () => true, approvers: ['alice', 'bob'], quorum: 2, wait: false, name: 'dropTable' });
  const { request } = await guarded.ask({ table: 'customers' }, { requester: 'nightly-agent' });
  const short = request.id.slice(0, 8);

  await T('it lists and explains a waiting request', async ok => {
    const list = await cli('pending');
    ok(/dropTable/.test(list.out) && /nightly-agent/.test(list.out), 'the request is listed');
    ok(/0\/2/.test(list.out) && /alice, bob/.test(list.out), 'with votes so far and who may decide');
    const show = await cli('show', short);
    ok(show.code === 0 && /customers/.test(show.out), 'show finds it by the first few characters');
    ok(/2 needed/.test(show.out), 'and says how many approvals it needs');
    const missing = await cli('show', 'ffffffff');
    ok(missing.code === 1 && /no request starts with/.test(missing.err), 'an unknown id exits 1');
  });

  await T('it enforces who may decide, from the terminal too', async ok => {
    const stranger = await cli('approve', short, '--as', 'mallory');
    ok(stranger.code === 1 && /not an approver/.test(stranger.err), 'a stranger is refused');
    const nameless = await cli('approve', short);
    ok(nameless.code === 2 && /say who you are/.test(nameless.err), 'you must say who you are');
    ok(ran === 0, 'nothing ran');
  });

  await T('two approvals release it, and a third is refused', async ok => {
    const one = await cli('approve', short, '--as', 'alice');
    ok(one.code === 0 && /now pending/.test(one.out), 'the first approval leaves it pending');
    const repeat = await cli('approve', short, '--as', 'alice');
    ok(repeat.code === 1 && /already voted/.test(repeat.err), 'alice cannot vote twice');
    const two = await cli('approve', short, '--as', 'bob');
    ok(two.code === 0 && /now approved/.test(two.out), 'the second approval releases it');
    const late = await cli('approve', request.id, '--as', 'carol');
    ok(late.code === 1 && /already approved/.test(late.err), 'carol is too late');
    const show = await cli('show', request.id);
    ok(/vote +alice approve/.test(show.out) && /vote +bob approve/.test(show.out), 'both votes are on the record');
  });

  await T('it prints working links and warns about the secret', async ok => {
    const { request: r2 } = await guarded.ask({ table: 'orders' }, { requester: 'nightly-agent' });
    const out = await cli('link', r2.id.slice(0, 8), '--as', 'alice', '--base-url', 'https://approvals.example');
    ok(out.code === 0 && /approve +https:\/\/approvals\.example\/r\//.test(out.out), 'an approve link');
    ok(/deny +https:/.test(out.out), 'and a deny link');
    ok(/FOUREYES_SECRET is not set/.test(out.err), 'with a warning that unsigned links will not work');
    const del = await cli('delegate', r2.id.slice(0, 8), '--from', 'alice', '--to', 'carol');
    ok(del.code === 0 && /alice handed dropTable to carol/.test(del.out), 'delegation works');
    const now = await cli('show', r2.id.slice(0, 8));
    ok(/carol/.test(now.out), 'and carol now appears among those who may decide');
  });

  await T('sweep reports what it did', async ok => {
    const out = await cli('sweep');
    ok(out.code === 0 && /escalated 0, expired 0/.test(out.out), 'nothing to do, and it says so');
  });
}

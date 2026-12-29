#!/usr/bin/env node
import { createGate } from '../src/index.mjs';
import { createLinks } from '../src/links.mjs';

const HELP = `foureyes — approvals for agents

  foureyes pending                        what is waiting
  foureyes show <id>                      one request, with its votes
  foureyes approve <id> --as <who>        cast an approval
  foureyes deny <id> --as <who> [--reason "..."]
  foureyes delegate <id> --from <who> --to <who>
  foureyes link <id> --as <who>           print that person's approve and deny links
  foureyes sweep                          escalate what is overdue, expire what is out of time
  foureyes serve [--port 8787]            run the approval page

  --store sqlite:approvals.db          default; or postgres (uses DATABASE_URL or PG* env)
  --base-url http://localhost:8787     what the links should point at
  Links are signed with FOUREYES_SECRET. Without it, each run signs with a new key and old links stop working.
`;

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const cmd = argv[0], id = argv[1]?.startsWith('--') ? undefined : argv[1];
if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); process.exit(0); }

const spec = flag('store', process.env.FOUREYES_STORE ?? 'sqlite:approvals.db');
let store, pool;
if (spec.startsWith('sqlite')) {
  const { sqliteStore } = await import('../src/store.mjs');
  store = sqliteStore(spec.slice(spec.indexOf(':') + 1) || 'approvals.db');
} else if (spec.startsWith('postgres')) {
  const { default: pg } = await import('pg');
  const { postgresStore } = await import('../src/store-postgres.mjs');
  pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : new pg.Pool();
  store = await postgresStore({ pool });
} else { console.error(`unknown store: ${spec}`); process.exit(2); }

const links = createLinks({ secret: process.env.FOUREYES_SECRET, baseUrl: flag('base-url', 'http://localhost:8787') });
const gate = createGate({ store, link: (r, w, d) => links.linkFor(r, w, d) });
const need = what => { if (!id) { console.error(`which request? ${what}`); process.exit(2); } return id; };
const fail = (why, code = 1) => { console.error(why); process.exit(code); };
const done = async code => { await pool?.end(); store.close?.(); process.exit(code); };
const when = t => t ? new Date(t).toISOString().replace('T', ' ').slice(0, 19) : '—';

switch (cmd) {
  case 'pending': {
    const list = await gate.pending();
    if (!list.length) { console.log('nothing is waiting'); break; }
    console.log(['request'.padEnd(10), 'tool'.padEnd(18), 'asked by'.padEnd(14), 'needs'.padEnd(6), 'may decide'].join(' '));
    for (const r of list) {
      const votes = await gate.votes(r.id);
      console.log([r.id.slice(0, 8).padEnd(10), String(r.tool).slice(0, 17).padEnd(18),
        String(r.requester ?? '—').slice(0, 13).padEnd(14),
        `${votes.filter(v => v.decision === 'approve').length}/${r.quorum}`.padEnd(6),
        (await gate.eligible(r)).join(', ')].join(' '));
    }
    break;
  }
  case 'show': {
    const r = await find(need('try: foureyes pending'));
    console.log(`${r.tool}  [${r.status}]`);
    console.log(`  id         ${r.id}`);
    console.log(`  asked by   ${r.requester ?? '—'}`);
    console.log(`  created    ${when(r.created_at)}`);
    console.log(`  expires    ${when(r.expires_at)}`);
    console.log(`  may decide ${(await gate.eligible(r)).join(', ') || 'anyone'}${r.quorum > 1 ? `  (${r.quorum} needed)` : ''}`);
    if (r.escalation?.length) console.log(`  escalates  ${r.escalation.join(', ')} at ${when(r.escalate_at)}`);
    console.log(`  arguments  ${JSON.stringify(r.args)}`);
    if (r.run_status) console.log(`  run        ${r.run_status}${r.error ? `: ${r.error}` : ''}`);
    const votes = await gate.votes(r.id);
    for (const v of votes) console.log(`  vote       ${v.by} ${v.decision}${v.reason ? ` — ${v.reason}` : ''} (${when(v.at)})`);
    break;
  }
  case 'approve': case 'deny': {
    const who = flag('as') ?? fail('say who you are: --as <who>', 2);
    const r = await find(need(`try: foureyes approve <id> --as ${who}`));
    const out = await gate.decide({ id: r.id, by: who, decision: cmd === 'approve' ? 'approve' : 'deny', reason: flag('reason') });
    if (!out.ok) fail(`not recorded: ${out.why}`);
    console.log(`${who} ${cmd === 'approve' ? 'approved' : 'denied'} ${r.tool} — now ${out.request.status}`);
    break;
  }
  case 'delegate': {
    const from = flag('from') ?? fail('--from <who>', 2), to = flag('to') ?? fail('--to <who>', 2);
    const r = await find(need('try: foureyes delegate <id> --from alice --to carol'));
    const out = await gate.delegate({ id: r.id, from, to, reason: flag('reason') });
    if (!out.ok) fail(`not delegated: ${out.why}`);
    console.log(`${from} handed ${r.tool} to ${to}`);
    break;
  }
  case 'link': {
    const who = flag('as') ?? fail('--as <who>', 2);
    const r = await find(need('try: foureyes link <id> --as alice'));
    console.log(`approve  ${links.linkFor(r, who, 'approve')}`);
    console.log(`deny     ${links.linkFor(r, who, 'deny')}`);
    if (!process.env.FOUREYES_SECRET) console.error('\nwarning: FOUREYES_SECRET is not set, so these links will not work in your server');
    break;
  }
  case 'sweep': {
    const { escalated, expired } = await gate.sweep();
    console.log(`escalated ${escalated}, expired ${expired}`);
    break;
  }
  case 'serve': {
    const { approvalServer } = await import('../src/server.mjs');
    const port = +flag('port', 8787);
    approvalServer({ gate, links, identify: req => new URL(req.url, 'http://x').searchParams.get('as') ?? undefined })
      .listen(port, () => console.log(`approvals on http://localhost:${port}  (add ?as=<who> to act as that person)`));
    setInterval(() => gate.sweep(), 30_000).unref?.();
    break;                                                    // stays up; no done()
  }
  default: console.error(`unknown command: ${cmd}\n\n${HELP}`); await done(2);
}
if (cmd !== 'serve') await done(0);

// ids may be given in full or by their first few characters
async function find(prefix) {
  const exact = await gate.get(prefix);
  if (exact) return exact;
  const hits = (await gate.pending()).filter(r => r.id.startsWith(prefix));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) fail(`${prefix} matches ${hits.length} requests; use more characters`, 2);
  return fail(`no request starts with ${prefix}`, 1);
}

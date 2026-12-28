// A support agent that can refund customers. Small refunds go through.
// Big ones stop and wait for a person. Run it: npm run demo
import { createGate, StillPending } from '../src/index.mjs';
import { sqliteStore } from '../src/store.mjs';
import { createLinks } from '../src/links.mjs';
import { approvalServer } from '../src/server.mjs';
import { consoleNotifier } from '../src/notify.mjs';
import { guardTool } from '../src/adapters.mjs';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'foureyes-demo-'));
const say = (...a) => console.log(...a);
const rule = t => say(`\n\x1b[1m${t}\x1b[0m\n${'─'.repeat(t.length)}`);

// --- the ledger we are protecting -------------------------------------------
const paidOut = [];
const stripeRefund = async ({ order, amount }) => {
  paidOut.push({ order, amount });
  return { refunded: amount, order, reference: `re_${Math.random().toString(36).slice(2, 10)}` };
};

// --- wiring ------------------------------------------------------------------
const links = createLinks({ secret: 'demo-secret', baseUrl: '' });
const gate = createGate({
  store: sqliteStore(join(dir, 'approvals.db')),
  notify: [consoleNotifier({ log: l => say(`  \x1b[2m${l}\x1b[0m`) })],
  link: (r, who, decision) => links.linkFor(r, who, decision),
});
const server = approvalServer({ gate, links, title: 'Refund approvals' }).listen(0);
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
links.linkFor = ((orig) => (...a) => base + orig.apply(links, a))(links.linkFor);

const refundTool = guardTool(gate, { name: 'refund', execute: stripeRefund }, {
  when: ({ amount }) => amount > 10000,            // over £100, ask a person
  approvers: ['alice', 'bob'], quorum: 1,
  escalateTo: ['head-of-support'], escalateAfter: '30m', expires: '4h',
  onPending: 'message',
});

// --- the agent at work --------------------------------------------------------
rule('A small refund: £12.40');
say('agent: refunding order #1001');
say('  ->', JSON.stringify(await refundTool.execute({ order: 1001, amount: 1240 }, { requester: 'support-agent' })));
say(`  paid out so far: ${paidOut.length} refund(s)`);

rule('A large refund: £900.00');
say('agent: refunding order #1002');
const answer = await refundTool.execute({ order: 1002, amount: 90000 }, { requester: 'support-agent' });
say('  ->', `\x1b[33m${answer}\x1b[0m`);
say(`  paid out so far: ${paidOut.length} refund(s)`);

const [request] = await gate.pending();
const approveLink = links.linkFor(request, 'alice', 'approve');

rule('Alice opens the link in her email');
const look = await fetch(approveLink);
say(`  GET ${approveLink.replace(base, '')} -> ${look.status}`);
say(`  the page asks: "${(await look.text()).match(/<h1>([^<]+)<\/h1>/)?.[1]}"`);
say(`  request is still: \x1b[33m${(await gate.get(request.id)).status}\x1b[0m   (looking is not approving)`);

rule('Alice clicks the button');
const click = await fetch(approveLink, { method: 'POST' });
say(`  POST -> ${click.status}: "${(await click.text()).match(/<h1>([^<]+)<\/h1>/)?.[1]}"`);

rule('The agent tries again');
say('agent: refunding order #1002');
say('  ->', JSON.stringify(await refundTool.execute({ order: 1002, amount: 90000 }, { requester: 'support-agent' })));
say('agent: refunding order #1002 (retried by mistake)');
say('  ->', JSON.stringify(await refundTool.execute({ order: 1002, amount: 90000 }, { requester: 'support-agent' })));
say(`\n  money actually paid out: \x1b[1m${paidOut.length} refunds, £${(paidOut.reduce((s, p) => s + p.amount, 0) / 100).toFixed(2)}\x1b[0m`);

rule('What the auditor sees');
for (const r of [request]) {
  const after = await gate.get(r.id);
  say(`  ${after.tool}  ${JSON.stringify(after.args)}`);
  say(`  asked by ${after.requester}, ${after.status} by ${after.decided_by}, work ${after.run_status}`);
  for (const v of await gate.votes(r.id)) say(`  vote: ${v.by} ${v.decision} at ${new Date(v.at).toISOString().slice(11, 19)}`);
}

rule('A refund nobody approves');
const denied = await refundTool.execute({ order: 1003, amount: 250000 }, { requester: 'support-agent' });
say(`  -> \x1b[33m${denied}\x1b[0m`);
const [waiting] = (await gate.pending());
await gate.decide({ id: waiting.id, by: 'bob', decision: 'deny', reason: 'customer kept the goods' });
try { await refundTool.execute({ order: 1003, amount: 250000 }, { requester: 'support-agent' }); }
catch (e) { say(`  -> \x1b[31m${e.message}\x1b[0m`); }
say(`\n  money paid out in total: \x1b[1m£${(paidOut.reduce((s, p) => s + p.amount, 0) / 100).toFixed(2)}\x1b[0m\n`);

server.close(); rmSync(dir, { recursive: true, force: true });

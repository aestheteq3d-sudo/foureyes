// Not shipped. This file exists so `tsc` proves the declarations describe the real API.
import { createGate, NotApproved, StillPending, ms } from 'foureyes';
import type { ApprovalRequest, Notifier } from 'foureyes';
import { sqliteStore, memoryStore, postgresStore } from 'foureyes/store';
import { createLinks, approvalServer } from 'foureyes/server';
import { slackNotifier, emailNotifier, webhookNotifier, fanout } from 'foureyes/notify';
import { guardTool, guardAll, guardMcpHandler, pendingMessage } from 'foureyes/adapters';

const links = createLinks({ secret: 'k', baseUrl: 'https://approvals.example', ttl: ms('12h') });

const audit: Notifier = (req, { eligible, link }) => {
  const first: string | undefined = eligible[0];
  if (first) console.log(req.tool, req.quorum, link(first, 'approve'));
};

const gate = createGate({
  store: sqliteStore('approvals.db'),
  notify: [audit, slackNotifier({ webhookUrl: 'https://hooks.slack', links }),
    fanout(webhookNotifier({ url: 'https://hook' }), emailNotifier({ send: async () => {}, addressOf: w => `${w}@x` }))],
  link: (r, who, decision) => links.linkFor(r, who, decision),
});

async function money(args: { amount: number; to: string }): Promise<{ reference: string }> {
  return { reference: `${args.to}-${args.amount}` };
}
const wire = gate.guard(money, {
  when: a => a.amount > 10_000,
  approvers: ['alice', 'bob'], quorum: 2,
  escalateTo: ['cfo'], escalateAfter: '30m', expires: '4h',
});

export async function main() {
  const out = await wire({ amount: 50_000, to: 'acme' }, { requester: 'agent' });
  const ref: string = out.reference;                       // the return type survives the wrapper

  const asked = await wire.ask({ amount: 50_000, to: 'acme' });
  if (!asked.done) { const r: ApprovalRequest = asked.request; console.log(pendingMessage(r), ref); }

  const [first] = await gate.pending();
  if (first) {
    await gate.decide({ id: first.id, by: 'alice', decision: 'approve' });
    await gate.delegate({ id: first.id, from: 'bob', to: 'carol' });
    const who: string[] = await gate.eligible(first);
    console.log(who, (await gate.votes(first.id)).map(v => v.decision));
  }
  const { escalated, expired } = await gate.sweep();
  console.log(escalated + expired);

  approvalServer({ gate, links, identify: req => req.headers['x-user'] as string | undefined }).listen(8787);

  const tool = { name: 'sendEmail', execute: async (a: { to: string }) => `sent ${a.to}` };
  const guardedTool = guardTool(gate, tool, { approvers: ['alice'], onPending: 'message' });
  const sent: string = await guardedTool.execute({ to: 'x@y' });   // the tool keeps its own signature
  const box = guardAll(gate, { sendEmail: tool }, name => name === 'sendEmail' && { approvers: ['alice'] });
  const mcp = guardMcpHandler(gate, 'removeFile', async (a: { path: string }) => a.path, { approvers: ['dba'] });
  console.log(sent, box.sendEmail.name, await mcp({ path: '/tmp/x' }));

  const mem = memoryStore(); const pg = await postgresStore({ pool: {} });
  createGate({ store: mem }); createGate({ store: pg });

  try { await wire({ amount: 1, to: 'z' }); }
  catch (e) {
    if (e instanceof NotApproved) console.log(e.code, e.request.status);
    if (e instanceof StillPending) console.log(e.request.id);
  }

  // @ts-expect-error a guarded call must match the wrapped function's arguments
  await wire({ amount: 'lots', to: 'acme' });
  // @ts-expect-error 'maybe' is not a decision
  await gate.decide({ id: 'x', by: 'alice', decision: 'maybe' });
  // @ts-expect-error a store is required
  createGate({ notify: [] });
}

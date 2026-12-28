import { createGate, StillPending } from '../src/index.mjs';
import { memoryStore } from '../src/store-memory.mjs';
import { guardTool, guardLangchainTool, guardMcpHandler, guardAll, guardFn, pendingMessage } from '../src/adapters.mjs';

export async function runAdapters(report) {
  const T = (t, fn) => report.test(`adapters: ${t}`, fn);
  const newGate = () => createGate({ store: memoryStore() });

  await T('an OpenAI-shaped tool keeps its shape', async ok => {
    const gate = newGate();
    let ran = 0;
    const tool = { name: 'sendEmail', description: 'send an email', parameters: { type: 'object' },
      execute: async ({ to }) => { ran++; return `sent to ${to}`; } };
    const guarded = guardTool(gate, tool, { when: () => true, approvers: ['alice'], onPending: 'message' });
    ok(guarded.description === 'send an email' && guarded.parameters.type === 'object', 'description and schema survive');
    const first = await guarded.execute({ to: 'bob@x' }, { requester: 'agent' });
    ok(/Waiting for a person to approve sendEmail/.test(first), 'the model is told to stop and wait');
    ok(ran === 0, 'nothing was sent');
    const [req] = await gate.pending();
    await gate.decide({ id: req.id, by: 'alice', decision: 'approve' });
    ok(await guarded.execute({ to: 'bob@x' }, { requester: 'agent' }) === 'sent to bob@x', 'and it goes once approved');
    ok(ran === 1, 'sent exactly once');
  });

  await T('a LangChain tool is still a LangChain tool', async ok => {
    const gate = newGate();
    class StructuredTool {
      constructor() { this.name = 'deleteRows'; this.schema = { table: 'string' }; this.calls = 0; }
      async invoke(input) { this.calls++; return `deleted ${input.table}`; }
      describe() { return `tool ${this.name}`; }
    }
    const tool = new StructuredTool();
    const guarded = guardLangchainTool(gate, tool, { when: () => true, approvers: ['alice'], wait: false });
    ok(guarded instanceof StructuredTool, 'the class is preserved');
    ok(guarded.describe() === 'tool deleteRows', 'its own methods still work');
    ok(guarded.schema.table === 'string', 'the schema survives');
    let pending;
    try { await guarded.invoke({ table: 'orders' }, { configurable: { requester: 'agent' } }); }
    catch (e) { pending = e; }
    ok(pending instanceof StillPending, 'invoking it stops for approval');
    ok(tool.calls === 0, 'the original never ran');
    await gate.decide({ id: pending.request.id, by: 'alice', decision: 'approve' });
    ok(await guarded.invoke({ table: 'orders' }, { configurable: { requester: 'agent' } }) === 'deleted orders', 'approved, it runs');
    ok(tool.calls === 1, 'exactly once');
  });

  await T('an MCP handler answers in MCP shape', async ok => {
    const gate = newGate();
    let ran = 0;
    const handler = async ({ path }) => { ran++; return { content: [{ type: 'text', text: `removed ${path}` }] }; };
    const guarded = guardMcpHandler(gate, 'removeFile', handler, { when: () => true, approvers: ['alice'] });
    const waiting = await guarded({ path: '/etc/passwd' }, { sessionId: 'session-7' });
    ok(waiting.content?.[0]?.type === 'text', 'the answer is still MCP content');
    ok(/Waiting for a person/.test(waiting.content[0].text) && waiting.isError === false, 'and explains the wait without erroring');
    const [req] = await gate.pending();
    ok(req.requester === 'session-7', 'the session is recorded as the requester');
    ok(ran === 0, 'the file is still there');
    await gate.decide({ id: req.id, by: 'alice', decision: 'approve' });
    const done = await guarded({ path: '/etc/passwd' }, { sessionId: 'session-7' });
    ok(done.content[0].text === 'removed /etc/passwd' && ran === 1, 'approved, it runs once');
  });

  await T('a whole toolbox can be wrapped by policy', async ok => {
    const gate = newGate();
    const hits = { read: 0, wire: 0, refund: 0 };
    const tools = {
      readBalance: { name: 'readBalance', execute: async () => { hits.read++; return 100; } },
      wireMoney: { name: 'wireMoney', execute: async () => { hits.wire++; return 'wired'; } },
      refund: { name: 'refund', execute: async () => { hits.refund++; return 'refunded'; } },
    };
    const dangerous = { wireMoney: { approvers: ['cfo'], quorum: 1 }, refund: { approvers: ['support-lead'] } };
    const guarded = guardAll(gate, tools, name => dangerous[name] && { when: () => true, onPending: 'message', ...dangerous[name] });
    ok(await guarded.readBalance.execute({}) === 100 && hits.read === 1, 'the harmless tool is untouched');
    ok(/Waiting/.test(await guarded.wireMoney.execute({ amount: 1 }, { requester: 'agent' })), 'the dangerous one waits');
    ok(/Waiting/.test(await guarded.refund.execute({ amount: 2 }, { requester: 'agent' })), 'so does the other');
    ok(hits.wire === 0 && hits.refund === 0, 'neither ran');
    const pend = await gate.pending();
    ok(pend.length === 2 && pend.map(p => p.tool).sort().join() === 'refund,wireMoney', 'both are waiting, named correctly');
    ok((await gate.eligible(pend.find(p => p.tool === 'wireMoney'))).join() === 'cfo', 'each with its own approver');
  });

  await T('a plain function needs no framework at all', async ok => {
    const gate = newGate();
    let ran = 0;
    const dropTable = async ({ table }) => { ran++; return `dropped ${table}`; };
    const guarded = guardFn(gate, dropTable, { when: () => true, approvers: ['dba'], onPending: 'request', name: 'dropTable' });
    const req = await guarded({ table: 'users' }, { requester: 'agent' });
    ok(req.tool === 'dropTable' && ran === 0, 'it hands back the request and waits');
    ok(pendingMessage(req).includes('dropTable'), 'and there is a ready sentence for the model');
    await gate.decide({ id: req.id, by: 'dba', decision: 'deny', reason: 'absolutely not' });
    let err; try { await guarded({ table: 'users' }, { requester: 'agent' }); } catch (e) { err = e; }
    ok(/absolutely not/.test(err.message) && ran === 0, 'and a refusal comes back with its reason');
  });
}

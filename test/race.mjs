// Postgres only: hammer the two atomic operations from many connections at once.
import { createGate } from '../src/index.mjs';
import { postgresStore } from '../src/store-postgres.mjs';

export async function runRace(pool, report) {
  const reset = () => pool.query('TRUNCATE requests, votes, delegations CASCADE');

  await report.test('postgres: ten approvers click at the same instant, five are needed', async ok => {
    await reset();
    const gates = await Promise.all(Array.from({ length: 10 }, async () => createGate({ store: await postgresStore({ pool, schema: false }) })));
    const people = Array.from({ length: 10 }, (_, i) => `approver${i}`);
    const work = async () => 'done';
    const guarded = gates[0].guard(work, { when: () => true, approvers: people, quorum: 5, wait: false, name: 'bigMove' });
    const { request } = await guarded.ask({ amount: 1 }, { requester: 'agent' });

    const results = await Promise.all(people.map((p, i) =>
      gates[i].decide({ id: request.id, by: p, decision: 'approve' })));
    const counted = results.filter(r => r.ok).length;
    const after = await gates[0].get(request.id);
    const votes = await gates[0].votes(request.id);

    ok(after.status === 'approved', `ends approved (${after.status})`);
    ok(counted >= 5, `at least the quorum was counted (${counted})`);
    ok(votes.length === counted, `votes on record match votes counted (${votes.length})`);
    ok(new Set(votes.map(v => v.by)).size === votes.length, 'nobody voted twice');
    ok(after.decided_by.split(',').length >= 5, `the record names who released it (${after.decided_by})`);
  });

  await report.test('postgres: twenty callers race to run the approved job', async ok => {
    await reset();
    let runs = 0;
    const work = async () => { runs++; await new Promise(r => setTimeout(r, 25)); return { n: runs }; };
    const gates = await Promise.all(Array.from({ length: 20 }, async () => createGate({ store: await postgresStore({ pool, schema: false }) })));
    const first = gates[0].guard(work, { when: () => true, approvers: ['alice'], wait: false, name: 'raceyJob' });
    const { request } = await first.ask({ amount: 1 }, { requester: 'agent' });
    await gates[0].decide({ id: request.id, by: 'alice', decision: 'approve' });

    const outs = await Promise.all(gates.map(g =>
      g.guard(work, { when: () => true, approvers: ['alice'], name: 'raceyJob' })({ amount: 1 }, { requester: 'agent' })));

    ok(runs === 1, `the job ran exactly once (runs=${runs})`);
    ok(outs.every(o => o.n === outs[0].n), 'every caller got the same answer');
    ok((await gates[0].get(request.id)).run_status === 'done', 'and the record says done');
  });

  await report.test('postgres: approve and deny arrive together, refusal wins', async ok => {
    await reset();
    const g1 = createGate({ store: await postgresStore({ pool, schema: false }) });
    const g2 = createGate({ store: await postgresStore({ pool, schema: false }) });
    let runs = 0;
    const work = async () => { runs++; return 'done'; };
    const guarded = g1.guard(work, { when: () => true, approvers: ['alice', 'bob'], quorum: 2, wait: false, name: 'splitVote' });
    const { request } = await guarded.ask({ amount: 1 }, { requester: 'agent' });
    await Promise.all([
      g1.decide({ id: request.id, by: 'alice', decision: 'approve' }),
      g2.decide({ id: request.id, by: 'bob', decision: 'deny', reason: 'no' }),
    ]);
    const after = await g1.get(request.id);
    ok(after.status === 'denied', `denied, not approved (${after.status})`);
    ok(runs === 0, 'and the work never ran');
  });
}

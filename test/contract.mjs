import { createGate, NotApproved, StillPending } from '../src/index.mjs';

export async function runContract(backend, report) {
  const { name, connect, durable, reset } = backend;
  const T = (title, fn) => report.test(`${name}: ${title}`, async ok => { await reset(); await fn(ok); });
  const tick = () => new Promise(r => setImmediate(r));
  const sleep = d => new Promise(r => setTimeout(r, d));
  // wait for the guarded call to actually register its request, whatever the database latency
  const waitForPending = async (g, n = 1) => {
    for (let i = 0; i < 400; i++) {
      const p = await g.pending();
      if (p.length >= n) return p[0];
      await sleep(5);
    }
    throw new Error('no pending request appeared');
  };
  const hold = p => (p.catch(() => {}), p);   // a promise we will await later, without crashing the run

  let runs = 0;
  const refund = async ({ amount }) => { runs++; await tick(); return { refunded: amount, n: runs }; };
  const fresh = async () => { runs = 0; return createGate({ store: await connect() }); };

  await T('a small refund needs nobody', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: a => a.amount > 10000, approvers: ['alice'] });
    const out = await guarded({ amount: 500 }, { requester: 'agent' });
    ok(out.refunded === 500 && (await g.pending()).length === 0, 'ran without asking');
  });

  await T('a big refund waits, then runs once approved', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: a => a.amount > 10000, approvers: ['alice'] });
    const p = hold(guarded({ amount: 90000 }, { requester: 'agent' }));
    const req = await waitForPending(g);
    ok(!!req, 'paused and asked a human');
    await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    const out = await p;
    ok(out.refunded === 90000 && runs === 1, 'ran exactly once after approval');
  });

  await T('clicking approve twice does not refund twice', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice'] });
    const p = hold(guarded({ amount: 90000 }, { requester: 'agent' }));
    const req = await waitForPending(g);
    const first = await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    const second = await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    await p;
    ok(first.ok && !second.ok, `second click refused (${second.why})`);
    ok(runs === 1, `money moved once (runs=${runs})`);
  });

  await T('two callers at once still refund once', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice'] });
    const a = hold(guarded({ amount: 90000 }, { requester: 'agent' }));
    const b = hold(guarded({ amount: 90000 }, { requester: 'agent' }));
    await waitForPending(g);
    const pend = await g.pending();
    ok(pend.length === 1, 'both callers share one request');
    await g.decide({ id: pend[0].id, by: 'alice', decision: 'approve' });
    const [x, y] = await Promise.all([a, b]);
    ok(runs === 1 && x.n === y.n, `one run, same answer to both (runs=${runs})`);
  });

  if (durable) await T('the process dies mid-approval and a new one resumes', async ok => {
    runs = 0;
    const dying = createGate({ store: await connect() });
    const guardedA = dying.guard(refund, { when: () => true, approvers: ['alice'], wait: false });
    const asked = await guardedA.ask({ amount: 90000 }, { requester: 'agent' });
    ok(!asked.done && !!asked.request, 'request survives in storage');
    // ---- the process dies here; nothing is kept in memory ----
    const reborn = createGate({ store: await connect() });
    await reborn.decide({ id: asked.request.id, by: 'alice', decision: 'approve' });
    const guardedB = reborn.guard(refund, { when: () => true, approvers: ['alice'] });
    const out = await guardedB({ amount: 90000 }, { requester: 'agent' });
    ok(out.refunded === 90000 && runs === 1, `a new process finishes the job (runs=${runs})`);
    const again = await guardedB({ amount: 90000 }, { requester: 'agent' });
    ok(runs === 1 && again.n === out.n, 'and asking again does not repeat it');
  });

  await T('who may say yes', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice', 'bob'], wait: false });
    const { request } = await guarded.ask({ amount: 90000 }, { requester: 'agent' });
    ok(!(await g.decide({ id: request.id, by: 'mallory', decision: 'approve' })).ok, 'a stranger cannot approve');
    const g2 = createGate({ store: await connect() });
    const sg = g2.guard(refund, { when: () => true, approvers: ['alice'], wait: false, name: 'selfRefund' });
    const self = await sg.ask({ amount: 90000 }, { requester: 'alice' });
    ok(!(await g2.decide({ id: self.request.id, by: 'alice', decision: 'approve' })).ok, 'nobody approves their own request');
    ok(runs === 0, 'nothing ran');
  });

  await T('nobody answers, and nothing happens', async ok => {
    let t = 1_000_000;
    // Each wait moves the fake clock a whole minute, so a 2h deadline arrives in ~120 polls, not 144,000.
    const g = createGate({ store: await connect(), now: () => t, clock: () => { t += 60_000; return Promise.resolve(); } });
    runs = 0;
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice'], expires: '2h' });
    let err; try { await guarded({ amount: 90000 }, { requester: 'agent' }); } catch (e) { err = e; }
    ok(err instanceof NotApproved && err.code === 'expired', `timed out rather than guessed (${err?.message})`);
    ok(runs === 0, 'money never moved');
  });

  await T('a refusal is final, and carries its reason', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice'] });
    const p = hold(guarded({ amount: 90000 }, { requester: 'agent' }));
    const req = await waitForPending(g);
    await g.decide({ id: req.id, by: 'alice', decision: 'deny', reason: 'customer already refunded' });
    let err; try { await p; } catch (e) { err = e; }
    ok(err instanceof NotApproved && /already refunded/.test(err.message), 'the caller is told why');
    ok(runs === 0, 'money never moved');
    ok(!(await g.decide({ id: req.id, by: 'alice', decision: 'approve' })).ok, 'and it stays refused');
  });

  await T('two of three must agree', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice', 'bob', 'carol'], quorum: 2 });
    const p = hold(guarded({ amount: 900000 }, { requester: 'agent' }));
    const req = await waitForPending(g);
    const one = await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    ok(one.ok && one.status === 'pending' && runs === 0, 'one approval is not enough');
    const twice = await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    ok(!twice.ok && (await g.get(req.id)).status === 'pending', 'and voting twice does not count twice');
    const two = await g.decide({ id: req.id, by: 'bob', decision: 'approve' });
    ok(two.status === 'approved', 'the second approver releases it');
    await p;
    ok(runs === 1, `ran once (runs=${runs})`);
    ok((await g.votes(req.id)).length === 2, 'both votes are on the record');
  });

  await T('one refusal beats any number of approvals', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice', 'bob', 'carol'], quorum: 3 });
    const p = hold(guarded({ amount: 900000 }, { requester: 'agent' }));
    const req = await waitForPending(g);
    await g.decide({ id: req.id, by: 'alice', decision: 'approve' });
    await g.decide({ id: req.id, by: 'bob', decision: 'deny', reason: 'not this one' });
    let err; try { await p; } catch (e) { err = e; }
    ok(err instanceof NotApproved && err.code === 'denied', 'denied despite an approval');
    ok(!(await g.decide({ id: req.id, by: 'carol', decision: 'approve' })).ok, 'and carol is too late');
    ok(runs === 0, 'money never moved');
  });

  await T('nobody answers, so it goes up the chain', async ok => {
    let t = 2_000_000; const told = [];
    const g = createGate({
      store: await connect(), now: () => t, clock: () => Promise.resolve(),
      notify: [req => { told.push([...req.approvers]); }],
    });
    runs = 0;
    const guarded = g.guard(refund, {
      when: () => true, approvers: ['alice'], escalateTo: ['the-boss'],
      escalateAfter: '30m', expires: '4h', wait: false, name: 'escalating',
    });
    const { request } = await guarded.ask({ amount: 900000 }, { requester: 'agent' });
    ok(request.approvers.join() === 'alice', 'starts with alice alone');
    ok(told.length === 1, 'alice was told once');

    t += 20 * 60 * 1000;                                   // twenty minutes: too early
    await g.sweep();
    ok((await g.get(request.id)).approvers.join() === 'alice', 'nobody else is dragged in early');

    t += 11 * 60 * 1000;                                   // past the half hour
    const swept = await g.sweep();
    const after = await g.get(request.id);
    ok(swept.escalated === 1 && after.approvers.includes('the-boss'), 'the boss is brought in');
    ok(told.length === 2 && told[1].includes('the-boss'), 'and is actually told');
    ok((await g.sweep()).escalated === 0, 'and only brought in once');

    const out = await g.decide({ id: request.id, by: 'the-boss', decision: 'approve' });
    ok(out.ok && out.status === 'approved', 'the boss can approve');
    ok((await guarded({ amount: 900000 }, { requester: 'agent' })).refunded === 900000 && runs === 1,
      `the work then runs once (runs=${runs})`);
  });

  await T('an approver hands their say to someone else', async ok => {
    const g = await fresh();
    const guarded = g.guard(refund, { when: () => true, approvers: ['alice'], wait: false, name: 'delegated' });
    const { request } = await guarded.ask({ amount: 90000 }, { requester: 'agent' });
    ok(!(await g.decide({ id: request.id, by: 'carol', decision: 'approve' })).ok, 'carol starts with no say');
    ok(!(await g.delegate({ id: request.id, from: 'carol', to: 'dave' })).ok, 'and cannot hand on what she lacks');
    ok(!(await g.delegate({ id: request.id, from: 'alice', to: 'agent' })).ok, 'nor can alice hand it to the requester');
    const d = await g.delegate({ id: request.id, from: 'alice', to: 'carol', reason: 'on holiday' });
    ok(d.ok, 'alice hands it to carol');
    const out = await g.decide({ id: request.id, by: 'carol', decision: 'approve' });
    ok(out.ok && out.status === 'approved', 'and carol can now approve');
    const g2 = createGate({ store: await connect() });
    const guarded2 = g2.guard(refund, { when: () => true, approvers: ['alice'], name: 'delegated' });
    await guarded2({ amount: 90000 }, { requester: 'agent' });
    ok(runs === 1, `the work then runs once (runs=${runs})`);
  });
}

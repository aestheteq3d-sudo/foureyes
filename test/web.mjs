import { createGate } from '../src/index.mjs';
import { memoryStore } from '../src/store-memory.mjs';
import { createLinks } from '../src/links.mjs';
import { approvalServer } from '../src/server.mjs';
import { consoleNotifier, webhookNotifier, slackNotifier, emailNotifier, fanout } from '../src/notify.mjs';
import { createHmac } from 'node:crypto';

export async function runWeb(report) {
  const T = (t, fn) => report.test(`web: ${t}`, fn);

  const setup = async ({ identify, slackSigningSecret, now = Date.now } = {}) => {
    const links = createLinks({ secret: 'test-secret', baseUrl: 'http://localhost', ttl: 3600_000 });
    const gate = createGate({ store: memoryStore(), link: (r, w, d) => links.linkFor(r, w, d), now });
    const srv = approvalServer({ gate, links, identify, slackSigningSecret, now }).listen(0);
    await new Promise(r => srv.once('listening', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    let ran = 0;
    const guarded = gate.guard(async () => { ran++; return 'done'; },
      { when: () => true, approvers: ['alice', 'bob'], wait: false, name: 'wipeDatabase' });
    const { request } = await guarded.ask({ table: 'customers' }, { requester: 'agent' });
    return { links, gate, srv, base, request, guarded, ran: () => ran, stop: () => new Promise(r => srv.close(r)) };
  };

  await T('a link that is merely fetched changes nothing', async ok => {
    const s = await setup();
    const token = s.links.token(s.request, 'alice', 'approve');
    const r = await fetch(`${s.base}/r/${token}`);                 // what a mail client or Slack unfurler does
    const html = await r.text();
    ok(r.status === 200 && /Approve this\?/.test(html), 'it shows the request');
    ok((await s.gate.get(s.request.id)).status === 'pending', 'and the request is untouched');
    ok(/wipeDatabase/.test(html) && /customers/.test(html), 'the page says what would happen');
    await s.stop();
  });

  await T('posting the same link approves it, once', async ok => {
    const s = await setup();
    const token = s.links.token(s.request, 'alice', 'approve');
    const first = await fetch(`${s.base}/r/${token}`, { method: 'POST' });
    ok(first.status === 200 && /approved/i.test(await first.text()), 'first post approves');
    const second = await fetch(`${s.base}/r/${token}`, { method: 'POST' });
    ok(second.status === 409, 'second post is refused');
    ok(/already approved/i.test(await second.text()), 'and says why');
    await s.stop();
  });

  await T('forged and stale links are turned away', async ok => {
    const s = await setup();
    const good = s.links.token(s.request, 'alice', 'approve');
    const forged = await fetch(`${s.base}/r/${good.slice(0, -3)}aaa`, { method: 'POST' });
    ok(forged.status === 400 && /signature/i.test(await forged.text()), 'a tampered link is rejected');
    const other = createLinks({ secret: 'not-the-secret', baseUrl: 'http://localhost' });
    const theirs = await fetch(`${s.base}/r/${other.token(s.request, 'alice', 'approve')}`, { method: 'POST' });
    ok(theirs.status === 400, 'a link signed with another key is rejected');
    const stale = createLinks({ secret: 'test-secret', ttl: -1 });
    const old = await fetch(`${s.base}/r/${stale.token(s.request, 'alice', 'approve')}`, { method: 'POST' });
    ok(old.status === 400 && /expired/i.test(await old.text()), 'an expired link is rejected');
    ok((await s.gate.get(s.request.id)).status === 'pending', 'none of them touched the request');
    await s.stop();
  });

  await T('the waiting list shows buttons only to someone it can name', async ok => {
    const anon = await setup();
    const a = await (await fetch(`${anon.base}/`)).text();
    ok(/wipeDatabase/.test(a), 'the request is listed');
    ok(!/<button/.test(a) && /your own approval link/.test(a), 'but a stranger gets no buttons');
    await anon.stop();

    const known = await setup({ identify: () => 'alice' });
    const b = await (await fetch(`${known.base}/`)).text();
    ok(/<button class="yes"/.test(b) && /method="POST"/.test(b), 'alice gets buttons that post');
    await known.stop();

    const other = await setup({ identify: () => 'carol' });
    const c = await (await fetch(`${other.base}/`)).text();
    ok(/Not yours to decide/.test(c), 'carol is told it is not hers');
    await other.stop();
  });

  await T('slack buttons work, and only with slack behind them', async ok => {
    const secret = 'slack-signing-secret';
    const s = await setup({ slackSigningSecret: secret });
    const token = s.links.token(s.request, 'bob', 'approve');
    const body = new URLSearchParams({ payload: JSON.stringify({ actions: [{ action_id: `approve:${token}` }] }) }).toString();
    const post = (hdrs) => fetch(`${s.base}/slack`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...hdrs }, body });

    const unsigned = await post({});
    ok(unsigned.status === 401, 'an unsigned post is refused');
    const ts = Math.floor(Date.now() / 1000);
    const bad = await post({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': 'v0=' + 'f'.repeat(64) });
    ok(bad.status === 401, 'a wrongly signed post is refused');
    const oldTs = Math.floor(Date.now() / 1000) - 3600;
    const stale = await post({ 'x-slack-request-timestamp': String(oldTs),
      'x-slack-signature': 'v0=' + createHmac('sha256', secret).update(`v0:${oldTs}:${body}`).digest('hex') });
    ok(stale.status === 401, 'a replayed old post is refused');
    ok((await s.gate.get(s.request.id)).status === 'pending', 'still pending after all that');

    const sig = 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex');
    const good = await post({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sig });
    const json = await good.json();
    ok(good.status === 200 && /bob chose to approve/i.test(json.text), 'a properly signed button is honoured');
    ok((await s.gate.get(s.request.id)).status === 'approved', 'and the request is approved');
    await s.stop();
  });

  await T('notifiers send what they should', async ok => {
    const links = createLinks({ secret: 'k', baseUrl: 'https://approvals.example' });
    const req = { id: 'r1', tool: 'wireMoney', args: { amount: 50000 }, requester: 'agent', quorum: 2, approvers: ['alice', 'bob'] };
    const ctx = { eligible: ['alice', 'bob'], link: (w, d) => links.linkFor(req, w, d) };

    let sent;
    await webhookNotifier({ url: 'https://hook', fetch: async (u, o) => (sent = JSON.parse(o.body), { ok: true }) })(req, ctx);
    ok(sent.tool === 'wireMoney' && sent.approvers.length === 2, 'the webhook carries the request');
    ok(sent.approvers[0].approve.startsWith('https://approvals.example/r/'), 'with a link each');

    let slack;
    await slackNotifier({ webhookUrl: 'https://slack', links, fetch: async (u, o) => (slack = JSON.parse(o.body), { ok: true }) })(req, ctx);
    const actions = slack.blocks.filter(b => b.type === 'actions');
    ok(actions.length === 2, 'slack gets a button row per approver');
    const first = actions[0].elements[0].action_id;
    const claim = links.verify(first.split(':').slice(1).join(':'));
    ok(claim.ok && claim.who === 'alice' && claim.decision === 'approve', 'and the button carries a valid signed token');
    ok(JSON.stringify(slack).includes('50000'), 'and shows the amount');

    const mails = [];
    await emailNotifier({ send: async m => mails.push(m), from: 'bot@x', addressOf: w => `${w}@x` })(req, ctx);
    ok(mails.length === 2 && mails[0].to === 'alice@x', 'one email per approver');
    ok(/Approve: https/.test(mails[0].text) && /Deny:/.test(mails[0].text), 'with both links');
    ok(/Nothing happens until you confirm/.test(mails[0].text), 'and a warning that the link is safe to open');

    const logged = [];
    await consoleNotifier({ log: l => logged.push(l) })(req, ctx);
    ok(logged.length === 3, 'the console notifier prints a line per approver');

    let hit = 0;
    const flaky = async () => { throw new Error('down'); };
    await fanout(flaky, async () => { hit++; })(req, ctx);
    ok(hit === 1, 'fanout keeps going when one channel fails');
    let threw = false;
    try { await fanout(flaky, flaky)(req, ctx); } catch { threw = true; }
    ok(threw, 'and complains when they all fail');
  });
}

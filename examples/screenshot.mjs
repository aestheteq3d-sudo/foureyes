import { createGate } from '../src/index.mjs';
import { memoryStore } from '../src/store-memory.mjs';
import { createLinks } from '../src/links.mjs';
import { approvalServer } from '../src/server.mjs';
// Playwright lives outside this project, so resolve it by path rather than by name.
const pw = await import(process.env.PLAYWRIGHT ?? '/opt/node-tools/node_modules/playwright/index.js');
const { chromium } = pw.default ?? pw;

const links = createLinks({ secret: 'shot', baseUrl: '' });
const gate = createGate({ store: memoryStore(), link: (r, w, d) => links.linkFor(r, w, d) });
const srv = approvalServer({ gate, links, title: 'Approvals', identify: () => 'alice' }).listen(0);
await new Promise(r => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const ask = async (name, args, opts) => {
  const g = gate.guard(async () => 'done', { when: () => true, wait: false, name, ...opts });
  return (await g.ask(args, { requester: 'support-agent' })).request;
};
const wire = await ask('wireMoney', { to: 'ACME Supplies Ltd', amount: 48000, currency: 'GBP', invoice: 'INV-20418' },
  { approvers: ['alice', 'bob'], quorum: 2 });
await ask('deleteCustomer', { id: 'cus_91Kf2', reason: 'requested erasure' }, { approvers: ['alice'] });
await ask('publishPost', { channel: '@company', text: 'Our Q4 results are out early.' }, { approvers: ['comms-lead'] });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 760, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(`${base}/`); await page.waitForLoadState('networkidle');
await page.screenshot({ path: 'docs/pending.png', fullPage: true });
await page.goto(`${base}/r/${links.token(wire, 'alice', 'approve')}`);
await page.setViewportSize({ width: 760, height: 560 });
await page.screenshot({ path: 'docs/confirm.png', fullPage: true });
await page.emulateMedia({ colorScheme: 'dark' });
await page.screenshot({ path: 'docs/confirm-dark.png', fullPage: true });
await browser.close(); srv.close();
console.log('wrote docs/pending.png, docs/confirm.png, docs/confirm-dark.png');

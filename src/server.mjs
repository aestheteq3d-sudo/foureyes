import http from 'node:http';
export { createLinks } from './links.mjs';   // so `foureyes/server` gives you both halves
import { createHmac, timingSafeEqual } from 'node:crypto';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const read = req => new Promise((res, rej) => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => res(b)); req.on('error', rej); });
const send = (res, code, body, type = 'text/html; charset=utf-8') =>
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(body);

const page = (title, body) => `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--line:#8883;--dim:#8889}
body{font:16px/1.55 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:46rem;margin:3rem auto;padding:0 1.25rem}
h1{font-size:1.3rem;margin:0 0 1.5rem} h2{font-size:1rem;margin:0 0 .4rem}
.card{border:1px solid var(--line);border-radius:10px;padding:1rem 1.15rem;margin:0 0 1rem}
dl{display:grid;grid-template-columns:auto 1fr;gap:.2rem .9rem;margin:.6rem 0 0;font-size:.9rem}
dt{color:var(--dim)} dd{margin:0} pre{background:#8881;padding:.6rem .7rem;border-radius:6px;overflow:auto;font-size:.82rem;margin:.5rem 0 0}
button{font:inherit;padding:.5rem 1.1rem;border-radius:8px;border:1px solid var(--line);background:#8881;cursor:pointer}
button.yes{border-color:#2a7;color:#2a7} button.no{border-color:#d55;color:#d55}
form{display:inline} .row{display:flex;gap:.6rem;margin-top:1rem} .dim{color:var(--dim);font-size:.85rem}
</style>${body}`;

const card = r => `<div class="card"><h2>${esc(r.tool)}</h2>
<dl><dt>asked by</dt><dd>${esc(r.requester ?? 'unknown')}</dd>
<dt>may decide</dt><dd>${esc(r.approvers.join(', ') || 'anyone')}${r.quorum > 1 ? ` (${r.quorum} needed)` : ''}</dd>
<dt>request</dt><dd><code>${esc(r.id.slice(0, 8))}</code></dd></dl>
<pre>${esc(JSON.stringify(r.args, null, 2))}</pre></div>`;

export function approvalServer({ gate, links, identify, slackSigningSecret, title = 'Approvals', now = Date.now }) {
  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, '{"ok":true}', 'application/json');

      // The pending list. Read-only unless the host app can tell us who is looking.
      if (url.pathname === '/' && req.method === 'GET') {
        const who = await identify?.(req);
        const list = await gate.pending();
        const body = list.length ? (await Promise.all(list.map(async r => {
          const eligible = await gate.eligible(r);
          const mine = who && eligible.includes(who);
          return card(r) + (mine
            ? `<div class="row" style="margin:-.6rem 0 1.4rem">
                 <form method="POST" action="/r/${links.token(r, who, 'approve', { now: now() })}"><button class="yes">Approve</button></form>
                 <form method="POST" action="/r/${links.token(r, who, 'deny', { now: now() })}"><button class="no">Deny</button></form></div>`
            : `<p class="dim" style="margin:-.6rem 0 1.4rem">${who ? 'Not yours to decide.' : 'Open your own approval link to decide.'}</p>`);
        }))).join('') : '<p class="dim">Nothing is waiting.</p>';
        return send(res, 200, page(title, `<h1>${esc(title)}</h1>${body}`));
      }

      if (url.pathname.startsWith('/r/')) {
        const token = url.pathname.slice(3);
        const claim = links.verify(token, { now: now() });
        if (!claim.ok) return send(res, 400, page(title, `<h1>That link does not work</h1><p class="dim">${esc(claim.why)}.</p>`));
        const request = await gate.get(claim.id);
        if (!request) return send(res, 404, page(title, '<h1>No such request</h1>'));

        // GET never changes anything: mail clients and chat apps fetch links on their own.
        if (req.method === 'GET') {
          if (request.status !== 'pending')
            return send(res, 200, page(title, `<h1>Already ${esc(request.status)}</h1>${card(request)}`));
          return send(res, 200, page(title, `<h1>${claim.decision === 'approve' ? 'Approve this?' : 'Refuse this?'}</h1>
            ${card(request)}<form method="POST" action="/r/${esc(token)}">
            <button class="${claim.decision === 'approve' ? 'yes' : 'no'}">Yes, ${esc(claim.decision)} it</button></form>
            <p class="dim">Signing as ${esc(claim.who)}.</p>`));
        }
        if (req.method === 'POST') {
          const out = await gate.decide({ id: claim.id, by: claim.who, decision: claim.decision });
          const after = out.request ?? await gate.get(claim.id);
          return send(res, out.ok ? 200 : 409, page(title,
            `<h1>${out.ok ? `Recorded: ${esc(after.status === 'pending' ? 'your vote, waiting for others' : after.status)}`
                          : `Not recorded: ${esc(out.why)}`}</h1>${card(after)}`));
        }
        return send(res, 405, 'method not allowed', 'text/plain');
      }

      // Slack buttons post here. The action id carries the same signed token.
      if (url.pathname === '/slack' && req.method === 'POST') {
        const raw = await read(req);
        if (slackSigningSecret) {
          const ts = req.headers['x-slack-request-timestamp'];
          if (!ts || Math.abs(now() / 1000 - Number(ts)) > 300) return send(res, 401, 'stale', 'text/plain');
          const mine = 'v0=' + createHmac('sha256', slackSigningSecret).update(`v0:${ts}:${raw}`).digest('hex');
          const theirs = String(req.headers['x-slack-signature'] ?? '');
          if (mine.length !== theirs.length || !timingSafeEqual(Buffer.from(mine), Buffer.from(theirs)))
            return send(res, 401, 'bad signature', 'text/plain');
        }
        const payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}');
        const action = payload.actions?.[0]?.action_id ?? '';
        const claim = links.verify(action.split(':').slice(1).join(':'), { now: now() });
        if (!claim.ok) return send(res, 200, JSON.stringify({ text: `That button no longer works: ${claim.why}.` }), 'application/json');
        const out = await gate.decide({ id: claim.id, by: claim.who, decision: claim.decision });
        const after = out.request ?? await gate.get(claim.id);
        return send(res, 200, JSON.stringify({
          replace_original: true,
          text: out.ok ? `${claim.who} chose to ${claim.decision}. Now ${after.status}.` : `Nothing changed: ${out.why}.`,
        }), 'application/json');
      }
      return send(res, 404, page(title, '<h1>Not here</h1>'));
    } catch (e) {
      return send(res, 500, page(title, `<h1>Something broke</h1><p class="dim">${esc(e.message)}</p>`));
    }
  };
  return { handler, listen: (...a) => http.createServer(handler).listen(...a) };
}

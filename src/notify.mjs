// Notifiers are plain functions: (request, { eligible, link }) => void | Promise.
// Write your own in five lines; these four cover most cases.

export function consoleNotifier({ log = console.log } = {}) {
  return (req, { eligible, link }) => {
    log(`[approval] ${req.tool} asked by ${req.requester ?? 'unknown'} — ${JSON.stringify(req.args)}`);
    for (const who of eligible) log(`  ${who}: approve ${link(who, 'approve') ?? '(no link configured)'}`);
  };
}

export function webhookNotifier({ url, headers = {}, fetch: f = fetch }) {
  return async (req, { eligible, link }) => {
    const r = await f(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        id: req.id, tool: req.tool, args: req.args, requester: req.requester,
        quorum: req.quorum, expires_at: req.expires_at,
        approvers: eligible.map(who => ({ who, approve: link(who, 'approve'), deny: link(who, 'deny') })),
      }),
    });
    if (!r.ok) throw new Error(`webhook ${url} answered ${r.status}`);
  };
}

// Buttons, not links: the action id carries the same signed token the web links use,
// so Slack's own POST is enough and the approver never leaves the channel.
export function slackNotifier({ webhookUrl, links, fetch: f = fetch, text }) {
  return async (req, { eligible }) => {
    const summary = text?.(req) ?? `*${req.tool}* — approval needed`;
    const body = {
      text: `${req.tool}: approval needed`,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: summary } },
        { type: 'section', fields: [
          { type: 'mrkdwn', text: `*Asked by*\n${req.requester ?? 'unknown'}` },
          { type: 'mrkdwn', text: `*Needs*\n${req.quorum > 1 ? `${req.quorum} approvals` : 'one approval'}` },
        ] },
        { type: 'section', text: { type: 'mrkdwn', text: '```' + JSON.stringify(req.args, null, 2).slice(0, 2800) + '```' } },
        ...eligible.map(who => ({
          type: 'actions', block_id: `foureyes:${req.id}:${who}`,
          elements: [
            { type: 'button', style: 'primary', text: { type: 'plain_text', text: `Approve as ${who}` },
              action_id: `approve:${links.token(req, who, 'approve')}` },
            { type: 'button', style: 'danger', text: { type: 'plain_text', text: 'Deny' },
              action_id: `deny:${links.token(req, who, 'deny')}` },
          ],
        })),
      ],
    };
    const r = await f(webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`slack answered ${r.status}`);
  };
}

// `send` is whatever you already use: nodemailer, Resend, SES. We only format.
export function emailNotifier({ send, from, addressOf = w => w, subject }) {
  return async (req, { eligible, link }) => {
    for (const who of eligible) {
      const to = addressOf(who);
      if (!to) continue;
      const approve = link(who, 'approve'), deny = link(who, 'deny');
      await send({
        from, to,
        subject: subject?.(req) ?? `Approval needed: ${req.tool}`,
        text: [`${req.requester ?? 'An agent'} wants to run ${req.tool}.`, '',
          JSON.stringify(req.args, null, 2), '',
          `Approve: ${approve}`, `Deny:    ${deny}`, '',
          'Opening a link only shows you the request. Nothing happens until you confirm.'].join('\n'),
      });
    }
  };
}

export const fanout = (...notifiers) => async (req, ctx) => {
  const errs = [];
  for (const n of notifiers) { try { await n(req, ctx); } catch (e) { errs.push(e.message); } }
  if (errs.length === notifiers.length) throw new Error(`every notifier failed: ${errs.join('; ')}`);
};

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/banner-dark.png">
    <img src="https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/banner-light.png" width="720"
         alt="foureyes - approvals for agents. A human says yes before it runs.">
  </picture>
</p>

<p align="center">
  <strong>Approvals for agents.</strong> Wrap a dangerous function; a human says yes before it runs.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/foureyes"><img alt="npm version" src="https://img.shields.io/npm/v/foureyes.svg"></a>
  <a href="https://github.com/aestheteq3d-sudo/foureyes/actions/workflows/ci.yml"><img alt="ci status" src="https://github.com/aestheteq3d-sudo/foureyes/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

Named after the four-eyes principle: nothing consequential happens on one pair of eyes alone.

```js
const refund = gate.guard(stripeRefund, {
  when: args => args.amount > 10000,   // small ones just go through
  approvers: ['billing'],
  expires: '2h',
});

await refund({ amount: 90000 }, { requester: 'support-agent' });
```

That call pauses until someone decides. Nothing else in your code changes.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/flow-dark.png">
    <img src="https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/flow-light.png" width="900"
         alt="Four steps. One, the agent calls and the call pauses before anything runs. Two, the request gets an identity derived from the tool, the arguments and the requester, so a restart finds the same request. Three, a human decides, over Slack, email or the CLI, through a signed link that only acts on POST. Four, the call resumes under one atomic claim, so it never runs twice. Approved means the wrapped function runs exactly once; denied or expired means the call throws.">
  </picture>
</p>

## Why this exists

Every agent framework has invented its own pause-and-resume, and none of it is portable:

| Framework | Its own mechanism |
| --- | --- |
| LangGraph / LangChain | `interrupt()` plus a checkpointer |
| OpenAI Agents SDK | serialize the run, resume with `RunState.fromString` |
| AgentScope | emits `RequireUserConfirmEvent` |
| Restate | durable promises |
| Everyone else | a Slack message with two buttons and a database poll |

Each has its own state format and its own resume call, so approval logic cannot move between
them, and the awkward parts — double clicks, crashes, timeouts, who may say yes — get rewritten
badly every time. This is that, written once, for any framework or none.

![Three requests waiting: two with Approve and Deny buttons, and a third marked "Not yours to decide"](https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/pending.png)

## Install

```
npm install foureyes
```

Node 20+. No required dependencies. `pg` only if you use the Postgres store. The SQLite
store needs Node 22.5+, where `node:sqlite` arrived; the core, the memory store and the
Postgres store do not, and nothing imports SQLite unless you ask for it.

## Start

```js
import { createGate } from 'foureyes';
import { sqliteStore } from 'foureyes/store/sqlite';
import { createLinks, approvalServer } from 'foureyes/server';
import { slackNotifier } from 'foureyes/notify';

const links = createLinks({ secret: process.env.FOUREYES_SECRET, baseUrl: 'https://approvals.example' });

const gate = createGate({
  store: sqliteStore('approvals.db'),
  notify: [slackNotifier({ webhookUrl: process.env.SLACK_WEBHOOK, links })],
  link: (req, who, decision) => links.linkFor(req, who, decision),
});

approvalServer({ gate, links, slackSigningSecret: process.env.SLACK_SIGNING_SECRET }).listen(8787);
setInterval(() => gate.sweep(), 30_000);   // escalate what is overdue, expire what is out of time
```

Prefer not to block the agent? `wait: false` makes the call throw `StillPending` with the request
on it, and calling the same function again later picks the job up.

```js
const asked = await refund.ask({ amount: 90000 }, { requester: 'support-agent' });
if (!asked.done) return `Waiting on approval ${asked.request.id}`;
```

## What it handles for you

- **Runs exactly once.** Two clicks, two servers, or a retry after a crash still move the money once.
- **Survives death.** Nothing lives in memory. A new process resumes from the arguments alone, with
  no serialized graph state to carry around.
- **Knows who may say yes.** Strangers are refused, nobody approves their own request, quorums are
  counted, and one refusal beats any number of approvals.
- **Widens the circle.** `escalateTo` brings in a second group when nobody answers.
- **Fails closed.** No answer by the deadline means denied, never assumed.
- **Keeps the record.** Every request, vote, voter and reason is stored, which is the audit trail
  you would otherwise build separately.

## API

### `createGate({ store, notify, link, now, clock })`

| Option | Meaning |
| --- | --- |
| `store` | Where requests live. `memoryStore()`, `sqliteStore(path)`, `postgresStore({ pool })`, or your own. |
| `notify` | Functions called once per new request: `(request, { eligible, link }) => …` |
| `link` | `(request, who, decision) => url`, usually `links.linkFor`. |
| `now`, `clock` | Injected time, for tests. |

### `gate.guard(fn, options)`

| Option | Default | Meaning |
| --- | --- | --- |
| `when(args, ctx)` | always ask | Return false to run without asking. |
| `approvers` | anyone | Who may decide. |
| `quorum` | `1` | How many approvals are needed. |
| `escalateTo` / `escalateAfter` | none | Who else to bring in, and when. |
| `expires` | never | After this, denied rather than left hanging. |
| `wait` | `true` | `false` throws `StillPending` instead of waiting. |
| `name` | the function's name | What appears in requests and notifications. |
| `key(args, ctx)` | hash of name, arguments and requester | What counts as the same request. |

Durations are milliseconds or strings: `'30m'`, `'2h'`, `'7d'`.

### The rest

```js
await gate.decide({ id, by, decision: 'approve' | 'deny', reason });
await gate.delegate({ id, from, to, reason });   // hand your say to someone else
await gate.pending();        await gate.get(id);       await gate.votes(id);
await gate.eligible(request);                          await gate.sweep();
```

`decide` returns `{ ok, why, status, request }` rather than throwing, because a second click is
normal life. Errors: `NotApproved` (with `.code` of `denied` or `expired`) and `StillPending`.

## Stores

`memoryStore()` for tests, `sqliteStore(path)` for one machine, `postgresStore({ pool })` for
several. Your own needs fifteen methods; `src/store-memory.mjs` is the readable reference, and the
same test suite runs against all three.

## Notifiers

`slackNotifier` (buttons, so the approver never leaves the channel), `emailNotifier` (hand it your
own `send`), `webhookNotifier`, `consoleNotifier`, and `fanout(...)` which keeps going when one
channel is down. A notifier is just a function; writing your own takes five lines.

## The approval page

![The confirm page for one request, showing who asked, who may decide, the arguments, and a single "Yes, approve it" button](https://raw.githubusercontent.com/aestheteq3d-sudo/foureyes/main/docs/confirm.png)

`approvalServer({ gate, links, identify, slackSigningSecret })` serves four things: the waiting
list at `/`, the confirm page at `/r/:token`, the Slack interaction endpoint at `/slack`, and
`/health`. `identify(req)` tells the page who is looking — return a name from your own session or
SSO, and that person gets buttons for the requests that are theirs.

**Security, plainly stated.** A link is a bearer credential: whoever holds it can cast that one
person's vote, for one decision, until it expires. Send each link only to the person named inside
it, keep `ttl` short, and set `FOUREYES_SECRET` so links survive a restart. Slack posts are rejected
unless they carry a valid signature less than five minutes old.

## Framework adapters

```js
import { guardTool, guardLangchainTool, guardMcpHandler, guardAll } from 'foureyes/adapters';

const tools = guardAll(gate, myTools, name =>
  name === 'wireMoney' ? { approvers: ['cfo'], onPending: 'message' } : null);
```

`guardTool` for the OpenAI Agents SDK and the Vercel AI SDK, `guardLangchainTool` for
LangChain and LangGraph, `guardMcpHandler` for MCP servers, `guardFn` for a plain function. The
wrapped object keeps its class, schema and every other property. None of those packages is
imported, so none is required.

`onPending: 'message'` returns a sentence telling the model to stop and wait, rather than throwing
a stack trace it will try to work around.

## Command line

```
foureyes pending                      what is waiting
foureyes show <id>                    one request, with its votes
foureyes approve <id> --as alice      cast a vote
foureyes deny <id> --as alice --reason "customer kept the goods"
foureyes delegate <id> --from alice --to carol
foureyes link <id> --as alice         print that person's links
foureyes sweep                        escalate the overdue, expire the timed out
foureyes serve --port 8787            run the approval page
```

Ids may be given in full or by their first few characters.

## Decisions worth knowing about

- **A GET never changes anything.** Mail clients and chat apps fetch links on their own, so opening
  one only shows the request. The decision needs a POST.
- **Timeouts always deny.** There is no approve-on-timeout, deliberately.
- **Nobody approves their own request.** This will annoy exactly the people it should.
- **Identity comes from the arguments.** The same call is the same request, which is why resuming
  after a crash needs nothing carried over.

## Testing

```
npm test                    # everything
node --no-warnings test/run.mjs
```

The suite covers each store against one shared contract, then Postgres under real contention
(ten approvers clicking at once, twenty callers racing to run the same approved job), the links,
the server, the notifiers, the adapters and the CLI. Postgres is skipped if no server is reachable;
set `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` to point it somewhere.

```
npm run demo                # a support agent stopped mid-refund, start to finish
```

## Not built yet

A hosted version, mobile push, approval policies expressed as data rather than code, a Postgres
`LISTEN`-based wake instead of polling, and a published npm release. `foureyes` is a working name.

MIT.

## Releasing

```
./scripts/release.sh check                  tests, types, what would be published, clean tree
./scripts/release.sh push <git-remote-url>  add the remote and push
./scripts/release.sh publish                publish to npm, after confirming
./scripts/release.sh all <git-remote-url>   all three
```

Every path runs the checks first, refuses an unclean tree, refuses a version already on npm, and
asks you to type the package name before anything permanent happens.

That is the path for the first publish. After it, releases run from CI instead:

```
git tag v0.1.1 && git push --tags
```

`.github/workflows/release.yml` runs the suite on Linux against a real Postgres and again on
Windows, then publishes with `--provenance`. npm records a signed attestation tying the tarball
to this repository, this commit and that workflow run, so anyone installing the package can
check it was built from the source they can read.

It needs one setting, once: on npmjs.com, under the package's settings, add a trusted publisher
for this repository and the `release.yml` workflow. After that no npm token is stored here and
no one-time password is asked for at release time.

Set `FOUREYES_SECRET` in whatever runs the server, or links stop working at every restart.

# Changelog

## 0.1.0 — unreleased

First version.

- `guard(fn, options)`: pause a function until a human decides, then run it exactly once.
- Policy: `quorum`, `escalateTo` / `escalateAfter`, `expires`, and delegation. One refusal denies.
- Stores: memory, SQLite and Postgres against one contract, with the same test suite for each.
- Resumption needs no serialized state: a request is identified by the call itself, so a new
  process picks up where a dead one stopped.
- Approval page and signed single-use links. A GET never decides anything, because mail clients
  and chat apps fetch links on their own.
- Notifiers: Slack buttons, email, webhook, console, and `fanout`.
- Adapters: OpenAI Agents SDK, LangChain / LangGraph, MCP, and plain functions.
- `foureyes` command line: pending, show, approve, deny, delegate, link, sweep, serve.
- TypeScript declarations, checked under `--strict`.

### Found by running on Windows

- `close()` is now part of every store, not just SQLite. Windows will not delete a file that is
  still open, so a test that removed its database directory failed there until the handles were
  closed first. The memory and Postgres stores answer `close()` too, so a host can call it on any
  store; Postgres leaves the pool alone, because the host supplied it.
- The expiry test drove its fake clock 50 ms at a time across a two-hour deadline: 144,000 polls,
  each one a full sweep. It now steps a minute at a time.
- The `bin` path lost its leading `./`. npm rewrites that prefix away before publishing, and the
  two platforms disagree about what to do next: on Linux the entry is cleaned and kept, on Windows
  it is judged invalid and dropped. Publishing from Windows would have shipped a package with no
  `foureyes` command and only a warning in the middle of the upload to say so.

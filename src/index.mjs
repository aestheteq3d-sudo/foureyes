import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

export class NotApproved extends Error {
  constructor(req) {
    super(`not approved: ${req.status}${req.reason ? ` (${req.reason})` : ''}`);
    this.name = 'NotApproved'; this.request = req; this.code = req.status;
  }
}
export class StillPending extends Error {
  constructor(req) { super(`waiting for approval: ${req.id}`); this.name = 'StillPending'; this.request = req; this.code = 'pending'; }
}

const stable = v => Array.isArray(v) ? v.map(stable)
  : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => (o[k] = stable(v[k]), o), {}) : v;
export const ms = v => typeof v === 'number' ? v
  : { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[v.slice(-1)] * parseFloat(v);

export function createGate({ store, notify = [], link, now = Date.now, clock = d => new Promise(r => setTimeout(r, d)) }) {
  const bus = new EventEmitter().setMaxListeners(0);

  async function tell(req) {
    const who = await eligible(req);
    // Each notifier gets the request, who may decide, and a way to build that person's own link.
    for (const n of notify) await n(req, { eligible: who, link: (w, d) => link?.(req, w, d) });
  }

  // Who may decide this right now: the named approvers plus anyone they handed it to,
  // and never the person who asked.
  async function eligible(req) {
    const set = new Set(req.approvers);
    for (const d of await store.delegatesOf(req.id)) if (set.has(d.from)) set.add(d.to);
    set.delete(req.requester);
    return [...set];
  }

  async function runOnce(req, fn, args, ctx) {
    if (!(await store.claim(req.id, now()))) {        // another caller got there first
      for (let i = 0; i < 200; i++) {                 // wait for their result rather than repeat the work
        const cur = await store.get(req.id);
        if (cur.run_status === 'done') return cur.result;
        if (cur.run_status === 'failed') throw new Error(cur.error);
        await clock(10);
      }
      throw new Error(`still running elsewhere: ${req.id}`);
    }
    try { const out = await fn(args, ctx); await store.finish(req.id, out); return out; }
    catch (e) { await store.fail(req.id, e?.message ?? e); throw e; }
  }

  const gate = {
    guard(fn, o = {}) {
      const tool = o.name ?? fn.name ?? 'anonymous';
      const guarded = async (args, ctx = {}) => {
        if (o.when && !o.when(args, ctx)) return fn(args, ctx);     // under the line: just run it
        const key = o.key?.(args, ctx) ?? createHash('sha256')
          .update(JSON.stringify([tool, stable(args), ctx.requester ?? null])).digest('hex').slice(0, 32);
        let req = await store.byKey(key), fresh = false;
        if (!req) ({ request: req, created: fresh } = await store.create({
          id: randomUUID(), key, tool, args, requester: ctx.requester,
          approvers: o.approvers ?? [], quorum: o.quorum ?? 1,
          escalation: o.escalateTo ?? [], escalate_at: o.escalateAfter ? now() + ms(o.escalateAfter) : null,
          created_at: now(), expires_at: o.expires ? now() + ms(o.expires) : null,
        }));
        if (req.run_status === 'done') return req.result;            // asked before, already done
        if (fresh) await tell(req);                                  // tell the humans, exactly once
        if (req.status === 'pending') {
          if (o.wait === false || ctx.wait === false) throw new StillPending(req);
          req = await gate.settle(req.id, o.expires ? ms(o.expires) : 0);
        }
        if (req.status !== 'approved') throw new NotApproved(req);
        return runOnce(req, fn, args, ctx);
      };
      guarded.ask = async (args, ctx = {}) => {
        try { return { done: true, result: await guarded(args, { ...ctx, wait: false }) }; }
        catch (e) { if (e instanceof StillPending) return { done: false, request: e.request }; throw e; }
      };
      guarded.tool = tool;
      return guarded;
    },

    // Wait for a human. Wakes the instant someone decides, and sweeps on the way out.
    async settle(id, timeout = 0) {
      const deadline = timeout ? now() + timeout : Infinity;
      for (;;) {
        const req = await store.get(id);
        if (req.status !== 'pending') return req;
        if (now() >= deadline) { await gate.sweep(); return store.get(id); }
        await Promise.race([
          new Promise(r => bus.once(id, r)),
          clock(Math.min(50, Math.max(1, deadline - now()))),
        ]);
        await gate.sweep();                                          // escalate while we wait
      }
    },

    // A decision. Returns ok:false instead of throwing, because a second click is normal life.
    async decide({ id, by, decision, reason }) {
      const req = await store.get(id);
      if (!req) return { ok: false, why: 'no such request' };
      if (req.status !== 'pending') return { ok: false, why: `already ${req.status}`, request: req };
      if (by && by === req.requester) return { ok: false, why: 'cannot approve your own request', request: req };
      const who = await eligible(req);
      if (who.length && !who.includes(by)) return { ok: false, why: 'not an approver', request: req };
      const out = await store.vote({ id, by, decision: decision === 'approve' ? 'approve' : 'deny', reason, at: now() });
      if (!out.counted) return { ok: false, why: out.why, request: out.request };
      if (out.request.status !== 'pending') bus.emit(id);
      return { ok: true, request: out.request, status: out.request.status };
    },

    // Hand your say to someone else, for this one request.
    async delegate({ id, from, to, reason }) {
      const req = await store.get(id);
      if (!req) return { ok: false, why: 'no such request' };
      if (req.status !== 'pending') return { ok: false, why: `already ${req.status}` };
      if (to === req.requester) return { ok: false, why: 'cannot delegate to the requester' };
      const who = await eligible(req);
      if (!who.includes(from)) return { ok: false, why: 'not an approver' };
      if (!(await store.delegate({ id, from, to, at: now() }))) return { ok: false, why: 'already delegated' };
      return { ok: true, request: await store.get(id), to, reason };
    },

    eligible,
    votes: id => store.votesOf(id),
    get: id => store.get(id),
    pending: () => store.pending(),

    // Housekeeping: widen the circle when nobody answers, then give up when time is out.
    async sweep() {
      let escalated = 0, expired = 0;
      for (const r of await store.dueForEscalation(now()))
        if (r.escalation?.length && await store.addApprovers(r.id, r.escalation)) {
          escalated++; await tell(await store.get(r.id));
        } else await store.addApprovers(r.id, []);
      for (const r of await store.overdue(now()))
        if (await store.expire(r.id, now())) { expired++; bus.emit(r.id); }
      return { escalated, expired };
    },
  };
  return gate;
}

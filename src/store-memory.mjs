// The store contract, in its simplest form. Read this one to understand the other two.
//
//   create({...})            -> { request, created }   created:false if another caller won the race
//   get(id) / byKey(key)     -> request | undefined
//   vote({id,by,decision,reason,at})
//                            -> { counted, why?, request }  ATOMIC: records one vote per person and,
//                               if the quorum is met, flips the request to approved. A single deny
//                               denies outright. Only a pending request can be voted on.
//   claim(id, at)            -> boolean   ATOMIC: exactly one caller ever wins this
//   finish(id, result) / fail(id, error)
//   delegate({id,from,to,at}) -> boolean  |  delegatesOf(id) | votesOf(id)
//   addApprovers(id, extra)  -> boolean   (escalation)   |   expire(id, at) -> boolean
//   pending() | overdue(now) | dueForEscalation(now)
//   close()                  releases whatever the store holds open. Always call it before
//                            deleting the database file: Windows will not unlink an open file.
export function memoryStore() {
  const reqs = new Map(), byKey = new Map(), votes = new Map(), dels = new Map();
  const copy = r => r && { ...r, approvers: [...r.approvers], escalation: [...(r.escalation ?? [])] };
  const resolve = (r, at) => {
    const v = votes.get(r.id) ?? [];
    if (v.some(x => x.decision === 'deny')) { r.status = 'denied'; r.decided_at = at;
      r.reason = v.find(x => x.decision === 'deny').reason ?? null; r.decided_by = v.find(x => x.decision === 'deny').by; }
    else if (v.filter(x => x.decision === 'approve').length >= (r.quorum ?? 1)) {
      r.status = 'approved'; r.decided_at = at; r.decided_by = v.filter(x => x.decision === 'approve').map(x => x.by).join(','); }
  };
  return {
    create(r) {
      if (byKey.has(r.key)) return { request: copy(byKey.get(r.key)), created: false };
      const rec = { ...r, status: 'pending', run_status: null, quorum: r.quorum ?? 1 };
      reqs.set(r.id, rec); byKey.set(r.key, rec); votes.set(r.id, []); dels.set(r.id, []);
      return { request: copy(rec), created: true };
    },
    get: id => copy(reqs.get(id)),
    byKey: key => copy(byKey.get(key)),
    vote({ id, by, decision, reason, at }) {
      const r = reqs.get(id);
      if (!r) return { counted: false, why: 'no such request' };
      if (r.status !== 'pending') return { counted: false, why: `already ${r.status}`, request: copy(r) };
      const v = votes.get(id);
      if (v.some(x => x.by === by)) return { counted: false, why: 'already voted', request: copy(r) };
      v.push({ by, decision, reason: reason ?? null, at });
      resolve(r, at);
      return { counted: true, request: copy(r) };
    },
    claim(id, at) {
      const r = reqs.get(id);
      if (!r || r.status !== 'approved' || r.run_status) return false;
      r.run_status = 'running'; r.claimed_at = at; return true;
    },
    finish(id, result) { const r = reqs.get(id); if (r) { r.run_status = 'done'; r.result = result; } return !!r; },
    fail(id, error) { const r = reqs.get(id); if (r) { r.run_status = 'failed'; r.error = String(error); } return !!r; },
    delegate({ id, from, to, at }) {
      const d = dels.get(id); if (!d || d.some(x => x.from === from)) return false;
      d.push({ from, to, at }); return true;
    },
    delegatesOf: id => [...(dels.get(id) ?? [])],
    votesOf: id => [...(votes.get(id) ?? [])],
    addApprovers(id, extra) {
      const r = reqs.get(id); if (!r || r.status !== 'pending') return false;
      for (const a of extra) if (!r.approvers.includes(a)) r.approvers.push(a);
      r.escalate_at = null; return true;
    },
    expire(id, at) {
      const r = reqs.get(id); if (!r || r.status !== 'pending') return false;
      r.status = 'expired'; r.reason = 'timed out'; r.decided_at = at; return true;
    },
    pending: () => [...reqs.values()].filter(r => r.status === 'pending').map(copy),
    overdue: now => [...reqs.values()].filter(r => r.status === 'pending' && r.expires_at && r.expires_at <= now).map(copy),
    dueForEscalation: now => [...reqs.values()].filter(r => r.status === 'pending' && r.escalate_at && r.escalate_at <= now).map(copy),
    close: () => {},
  };
}

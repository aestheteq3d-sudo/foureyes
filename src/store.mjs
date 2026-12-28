import { DatabaseSync } from 'node:sqlite';
export const SCHEMA_SQLITE = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, tool TEXT NOT NULL, args TEXT,
  requester TEXT, approvers TEXT NOT NULL, quorum INTEGER NOT NULL DEFAULT 1,
  escalation TEXT, escalate_at INTEGER, status TEXT NOT NULL,
  decided_by TEXT, decided_at INTEGER, reason TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER,
  run_status TEXT, claimed_at INTEGER, result TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS votes (
  request_id TEXT NOT NULL, voter TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT, at INTEGER,
  PRIMARY KEY (request_id, voter));
CREATE TABLE IF NOT EXISTS delegations (
  request_id TEXT NOT NULL, from_who TEXT NOT NULL, to_who TEXT NOT NULL, at INTEGER,
  PRIMARY KEY (request_id, from_who));
CREATE INDEX IF NOT EXISTS requests_pending ON requests (status);`;

const hydrate = r => r ? { ...r, args: JSON.parse(r.args), approvers: JSON.parse(r.approvers),
  escalation: r.escalation ? JSON.parse(r.escalation) : [],
  result: r.result == null ? undefined : JSON.parse(r.result) } : undefined;

export function sqliteStore(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA_SQLITE);
  const q = s => db.prepare(s);
  const get = id => hydrate(q(`SELECT * FROM requests WHERE id=?`).get(id));
  const votesOf = id => q(`SELECT voter AS by, decision, reason, at FROM votes WHERE request_id=? ORDER BY at`).all(id);
  return {
    create(r) {
      try {
        q(`INSERT INTO requests (id,key,tool,args,requester,approvers,quorum,escalation,escalate_at,status,created_at,expires_at)
           VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(r.id, r.key, r.tool,
          JSON.stringify(r.args ?? null), r.requester ?? null, JSON.stringify(r.approvers ?? []),
          r.quorum ?? 1, JSON.stringify(r.escalation ?? []), r.escalate_at ?? null, r.created_at, r.expires_at ?? null);
        return { request: hydrate(q(`SELECT * FROM requests WHERE key=?`).get(r.key)), created: true };
      } catch (e) { if (!/UNIQUE/.test(e.message)) throw e; }
      return { request: hydrate(q(`SELECT * FROM requests WHERE key=?`).get(r.key)), created: false };
    },
    get,
    byKey: key => hydrate(q(`SELECT * FROM requests WHERE key=?`).get(key)),
    vote({ id, by, decision, reason, at }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const r = get(id);
        if (!r) { db.exec('ROLLBACK'); return { counted: false, why: 'no such request' }; }
        if (r.status !== 'pending') { db.exec('ROLLBACK'); return { counted: false, why: `already ${r.status}`, request: r }; }
        try { q(`INSERT INTO votes VALUES (?,?,?,?,?)`).run(id, by, decision, reason ?? null, at); }
        catch (e) {
          db.exec('ROLLBACK');
          if (/UNIQUE|PRIMARY/.test(e.message)) return { counted: false, why: 'already voted', request: r };
          throw e;
        }
        const v = votesOf(id), deny = v.find(x => x.decision === 'deny');
        const yes = v.filter(x => x.decision === 'approve');
        if (deny) q(`UPDATE requests SET status='denied',decided_by=?,reason=?,decided_at=? WHERE id=? AND status='pending'`)
          .run(deny.by, deny.reason, at, id);
        else if (yes.length >= r.quorum) q(`UPDATE requests SET status='approved',decided_by=?,decided_at=? WHERE id=? AND status='pending'`)
          .run(yes.map(x => x.by).join(','), at, id);
        db.exec('COMMIT');
        return { counted: true, request: get(id) };
      } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    },
    claim: (id, at) => q(`UPDATE requests SET run_status='running',claimed_at=? WHERE id=? AND status='approved' AND run_status IS NULL`)
      .run(at, id).changes === 1,
    finish: (id, result) => q(`UPDATE requests SET run_status='done',result=? WHERE id=?`).run(JSON.stringify(result ?? null), id).changes === 1,
    fail: (id, error) => q(`UPDATE requests SET run_status='failed',error=? WHERE id=?`).run(String(error), id).changes === 1,
    delegate({ id, from, to, at }) {
      try { return q(`INSERT INTO delegations VALUES (?,?,?,?)`).run(id, from, to, at).changes === 1; }
      catch (e) { if (/UNIQUE|PRIMARY/.test(e.message)) return false; throw e; }
    },
    delegatesOf: id => q(`SELECT from_who AS "from", to_who AS "to", at FROM delegations WHERE request_id=?`).all(id),
    votesOf,
    addApprovers(id, extra) {
      const r = get(id); if (!r || r.status !== 'pending') return false;
      const merged = [...new Set([...r.approvers, ...extra])];
      return q(`UPDATE requests SET approvers=?,escalate_at=NULL WHERE id=? AND status='pending'`)
        .run(JSON.stringify(merged), id).changes === 1;
    },
    expire: (id, at) => q(`UPDATE requests SET status='expired',reason='timed out',decided_at=? WHERE id=? AND status='pending'`)
      .run(at, id).changes === 1,
    pending: () => q(`SELECT * FROM requests WHERE status='pending' ORDER BY created_at`).all().map(hydrate),
    overdue: now => q(`SELECT * FROM requests WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=?`).all(now).map(hydrate),
    dueForEscalation: now => q(`SELECT * FROM requests WHERE status='pending' AND escalate_at IS NOT NULL AND escalate_at<=?`).all(now).map(hydrate),
    close: () => db.close(),
  };
}

// Same contract, but every method is async and the vote takes a real row lock,
// so two approvers clicking at the same instant on different servers still count once each.
export const SCHEMA_POSTGRES = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, tool TEXT NOT NULL, args JSONB,
  requester TEXT, approvers JSONB NOT NULL, quorum INTEGER NOT NULL DEFAULT 1,
  escalation JSONB, escalate_at BIGINT, status TEXT NOT NULL,
  decided_by TEXT, decided_at BIGINT, reason TEXT,
  created_at BIGINT NOT NULL, expires_at BIGINT,
  run_status TEXT, claimed_at BIGINT, result JSONB, error TEXT);
CREATE TABLE IF NOT EXISTS votes (
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  voter TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT, at BIGINT,
  PRIMARY KEY (request_id, voter));
CREATE TABLE IF NOT EXISTS delegations (
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  from_who TEXT NOT NULL, to_who TEXT NOT NULL, at BIGINT,
  PRIMARY KEY (request_id, from_who));
CREATE INDEX IF NOT EXISTS requests_status ON requests (status);`;

const num = v => v == null ? null : Number(v);
const hydrate = r => r ? { ...r, approvers: r.approvers ?? [], escalation: r.escalation ?? [],
  quorum: Number(r.quorum), created_at: num(r.created_at), expires_at: num(r.expires_at),
  escalate_at: num(r.escalate_at), decided_at: num(r.decided_at), claimed_at: num(r.claimed_at),
  result: r.result === null ? undefined : r.result } : undefined;

export async function postgresStore({ pool, schema = true }) {
  if (schema) await pool.query(SCHEMA_POSTGRES);
  const one = async (sql, p = []) => hydrate((await pool.query(sql, p)).rows[0]);
  const votesOf = async id =>
    (await pool.query(`SELECT voter AS by, decision, reason, at FROM votes WHERE request_id=$1 ORDER BY at`, [id]))
      .rows.map(v => ({ ...v, at: num(v.at) }));
  return {
    async create(r) {
      const { rows } = await pool.query(
        `INSERT INTO requests (id,key,tool,args,requester,approvers,quorum,escalation,escalate_at,status,created_at,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11) ON CONFLICT (key) DO NOTHING RETURNING *`,
        [r.id, r.key, r.tool, JSON.stringify(r.args ?? null), r.requester ?? null,
         JSON.stringify(r.approvers ?? []), r.quorum ?? 1, JSON.stringify(r.escalation ?? []),
         r.escalate_at ?? null, r.created_at, r.expires_at ?? null]);
      if (rows[0]) return { request: hydrate(rows[0]), created: true };
      return { request: await one(`SELECT * FROM requests WHERE key=$1`, [r.key]), created: false };
    },
    get: id => one(`SELECT * FROM requests WHERE id=$1`, [id]),
    byKey: key => one(`SELECT * FROM requests WHERE key=$1`, [key]),
    async vote({ id, by, decision, reason, at }) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = hydrate((await c.query(`SELECT * FROM requests WHERE id=$1 FOR UPDATE`, [id])).rows[0]);
        if (!r) { await c.query('ROLLBACK'); return { counted: false, why: 'no such request' }; }
        if (r.status !== 'pending') { await c.query('ROLLBACK'); return { counted: false, why: `already ${r.status}`, request: r }; }
        const ins = await c.query(`INSERT INTO votes VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING voter`,
          [id, by, decision, reason ?? null, at]);
        if (!ins.rows[0]) { await c.query('ROLLBACK'); return { counted: false, why: 'already voted', request: r }; }
        const v = (await c.query(`SELECT voter AS by, decision, reason FROM votes WHERE request_id=$1 ORDER BY at`, [id])).rows;
        const deny = v.find(x => x.decision === 'deny'), yes = v.filter(x => x.decision === 'approve');
        if (deny) await c.query(`UPDATE requests SET status='denied',decided_by=$1,reason=$2,decided_at=$3 WHERE id=$4 AND status='pending'`,
          [deny.by, deny.reason, at, id]);
        else if (yes.length >= r.quorum) await c.query(
          `UPDATE requests SET status='approved',decided_by=$1,decided_at=$2 WHERE id=$3 AND status='pending'`,
          [yes.map(x => x.by).join(','), at, id]);
        const out = hydrate((await c.query(`SELECT * FROM requests WHERE id=$1`, [id])).rows[0]);
        await c.query('COMMIT');
        return { counted: true, request: out };
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
    claim: async (id, at) => (await pool.query(
      `UPDATE requests SET run_status='running',claimed_at=$1 WHERE id=$2 AND status='approved' AND run_status IS NULL`,
      [at, id])).rowCount === 1,
    finish: async (id, result) => (await pool.query(`UPDATE requests SET run_status='done',result=$1 WHERE id=$2`,
      [JSON.stringify(result ?? null), id])).rowCount === 1,
    fail: async (id, error) => (await pool.query(`UPDATE requests SET run_status='failed',error=$1 WHERE id=$2`,
      [String(error), id])).rowCount === 1,
    delegate: async ({ id, from, to, at }) => (await pool.query(
      `INSERT INTO delegations VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [id, from, to, at])).rowCount === 1,
    delegatesOf: async id => (await pool.query(`SELECT from_who AS "from", to_who AS "to", at FROM delegations WHERE request_id=$1`, [id])).rows,
    votesOf,
    async addApprovers(id, extra) {
      const r = await this.get(id); if (!r || r.status !== 'pending') return false;
      const merged = [...new Set([...r.approvers, ...extra])];
      return (await pool.query(`UPDATE requests SET approvers=$1,escalate_at=NULL WHERE id=$2 AND status='pending'`,
        [JSON.stringify(merged), id])).rowCount === 1;
    },
    expire: async (id, at) => (await pool.query(
      `UPDATE requests SET status='expired',reason='timed out',decided_at=$1 WHERE id=$2 AND status='pending'`, [at, id])).rowCount === 1,
    pending: async () => (await pool.query(`SELECT * FROM requests WHERE status='pending' ORDER BY created_at`)).rows.map(hydrate),
    overdue: async now => (await pool.query(
      `SELECT * FROM requests WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=$1`, [now])).rows.map(hydrate),
    dueForEscalation: async now => (await pool.query(
      `SELECT * FROM requests WHERE status='pending' AND escalate_at IS NOT NULL AND escalate_at<=$1`, [now])).rows.map(hydrate),
    // The pool came from the host, so the host ends it. Here close() only completes the contract.
    close: () => {},
  };
}

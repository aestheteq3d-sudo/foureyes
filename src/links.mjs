import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
const b64 = b => Buffer.from(b).toString('base64url');

// A link is a bearer credential: whoever holds it can cast that one person's vote.
// Keep them short-lived, and send them only to the person named inside.
export function createLinks({ secret = randomBytes(32), baseUrl = '', ttl = 24 * 3600_000 } = {}) {
  const sign = p => b64(createHmac('sha256', secret).update(p).digest());
  return {
    token(req, who, decision, { now = Date.now() } = {}) {
      const body = b64(JSON.stringify({ id: req.id ?? req, who, decision, exp: now + ttl }));
      return `${body}.${sign(body)}`;
    },
    linkFor(req, who, decision, opts) { return `${baseUrl}/r/${this.token(req, who, decision, opts)}`; },
    verify(token, { now = Date.now() } = {}) {
      const [body, mac] = String(token).split('.');
      if (!body || !mac) return { ok: false, why: 'malformed link' };
      const expect = Buffer.from(sign(body)), got = Buffer.from(mac);
      if (expect.length !== got.length || !timingSafeEqual(expect, got)) return { ok: false, why: 'bad signature' };
      let claim; try { claim = JSON.parse(Buffer.from(body, 'base64url').toString()); }
      catch { return { ok: false, why: 'malformed link' }; }
      if (claim.exp <= now) return { ok: false, why: 'link expired' };
      return { ok: true, ...claim };
    },
  };
}

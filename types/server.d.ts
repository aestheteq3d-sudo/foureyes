import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import type { ApprovalRequest, Decision, Gate } from './index.js';
export interface Links {
  token(request: ApprovalRequest | string, who: string, decision: Decision, opts?: { now?: number }): string;
  linkFor(request: ApprovalRequest | string, who: string, decision: Decision, opts?: { now?: number }): string;
  verify(token: string, opts?: { now?: number }):
    { ok: true; id: string; who: string; decision: Decision; exp: number } | { ok: false; why: string };
}
export declare function createLinks(opts?: { secret?: string | Buffer; baseUrl?: string; ttl?: number }): Links;
export declare function approvalServer(opts: {
  gate: Gate; links: Links;
  /** Tell the page who is looking, so it can offer them buttons. */
  identify?(req: IncomingMessage): string | undefined | Promise<string | undefined>;
  slackSigningSecret?: string; title?: string; now?(): number;
}): { handler(req: IncomingMessage, res: ServerResponse): Promise<void>; listen(...args: any[]): Server };

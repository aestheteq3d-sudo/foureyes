export type Status = 'pending' | 'approved' | 'denied' | 'expired';
export type Decision = 'approve' | 'deny';
export type RunStatus = 'running' | 'done' | 'failed' | null;
/** A duration: milliseconds, or a string like '30m', '2h', '7d'. */
export type Duration = number | string;

export interface ApprovalRequest<A = any, R = any> {
  id: string; key: string; tool: string; args: A;
  requester?: string | null;
  approvers: string[]; quorum: number;
  escalation: string[]; escalate_at?: number | null;
  status: Status;
  decided_by?: string | null; decided_at?: number | null; reason?: string | null;
  created_at: number; expires_at?: number | null;
  run_status?: RunStatus; claimed_at?: number | null; result?: R; error?: string | null;
}
export interface Vote { by: string; decision: Decision; reason?: string | null; at: number }
export interface Delegation { from: string; to: string; at: number }

/** Implement these to put approvals wherever you keep your data. See src/store-memory.mjs. */
export interface Store {
  create(r: Partial<ApprovalRequest> & { id: string; key: string; tool: string; created_at: number }):
    Promise<{ request: ApprovalRequest; created: boolean }> | { request: ApprovalRequest; created: boolean };
  get(id: string): Promise<ApprovalRequest | undefined> | ApprovalRequest | undefined;
  byKey(key: string): Promise<ApprovalRequest | undefined> | ApprovalRequest | undefined;
  vote(v: { id: string; by: string; decision: Decision; reason?: string | null; at: number }):
    Promise<{ counted: boolean; why?: string; request?: ApprovalRequest }> | { counted: boolean; why?: string; request?: ApprovalRequest };
  claim(id: string, at: number): Promise<boolean> | boolean;
  finish(id: string, result: unknown): Promise<boolean> | boolean;
  fail(id: string, error: unknown): Promise<boolean> | boolean;
  delegate(d: { id: string; from: string; to: string; at: number }): Promise<boolean> | boolean;
  delegatesOf(id: string): Promise<Delegation[]> | Delegation[];
  votesOf(id: string): Promise<Vote[]> | Vote[];
  addApprovers(id: string, extra: string[]): Promise<boolean> | boolean;
  expire(id: string, at: number): Promise<boolean> | boolean;
  pending(): Promise<ApprovalRequest[]> | ApprovalRequest[];
  overdue(now: number): Promise<ApprovalRequest[]> | ApprovalRequest[];
  dueForEscalation(now: number): Promise<ApprovalRequest[]> | ApprovalRequest[];
  close?(): void;
}

export interface NotifyContext {
  /** Who may decide right now, after delegation and escalation. */
  eligible: string[];
  /** That person's own signed link, if the gate was given a `link` function. */
  link(who: string, decision: Decision): string | undefined;
}
export type Notifier = (request: ApprovalRequest, ctx: NotifyContext) => void | Promise<void>;

export interface GuardOptions<A = any> {
  /** Return false to run without asking. Omit to always ask. */
  when?(args: A, ctx?: CallContext): boolean;
  approvers?: string[];
  /** How many approvals are needed. Default 1. One refusal always denies. */
  quorum?: number;
  /** Brought in if nobody answers in time. */
  escalateTo?: string[];
  escalateAfter?: Duration;
  /** After this, the request is denied rather than left hanging. */
  expires?: Duration;
  /** false: throw StillPending immediately instead of waiting. */
  wait?: boolean;
  /** Overrides the function name in requests and notifications. */
  name?: string;
  /** Decides which calls are the same request. Defaults to a hash of name, arguments and requester. */
  key?(args: A, ctx?: CallContext): string;
}
export interface CallContext { requester?: string; wait?: boolean; [k: string]: unknown }

export interface Guarded<A, R> {
  (args: A, ctx?: CallContext): Promise<R>;
  /** Ask without waiting. */
  ask(args: A, ctx?: CallContext): Promise<{ done: true; result: R } | { done: false; request: ApprovalRequest<A, R> }>;
  tool: string;
}

export interface Gate {
  guard<A, R>(fn: (args: A, ctx?: CallContext) => R | Promise<R>, options?: GuardOptions<A>): Guarded<A, R>;
  decide(d: { id: string; by: string; decision: Decision; reason?: string }):
    Promise<{ ok: boolean; why?: string; status?: Status; request?: ApprovalRequest }>;
  delegate(d: { id: string; from: string; to: string; reason?: string }):
    Promise<{ ok: boolean; why?: string; request?: ApprovalRequest; to?: string }>;
  settle(id: string, timeout?: number): Promise<ApprovalRequest>;
  eligible(request: ApprovalRequest): Promise<string[]>;
  votes(id: string): Promise<Vote[]>;
  get(id: string): Promise<ApprovalRequest | undefined>;
  pending(): Promise<ApprovalRequest[]>;
  /** Escalate what is overdue and expire what is out of time. Call it on a timer. */
  sweep(): Promise<{ escalated: number; expired: number }>;
}

export interface GateOptions {
  store: Store;
  notify?: Notifier[];
  /** Builds one person's signed link for one decision. Usually createLinks().linkFor. */
  link?(request: ApprovalRequest, who: string, decision: Decision): string;
  now?(): number;
  clock?(delay: number): Promise<void>;
}

export declare function createGate(options: GateOptions): Gate;
export declare class NotApproved extends Error { request: ApprovalRequest; code: Status }
export declare class StillPending extends Error { request: ApprovalRequest; code: 'pending' }
export declare function ms(d: Duration): number;

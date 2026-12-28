import type { ApprovalRequest, Gate, GuardOptions, CallContext } from './index.js';
export interface AdapterOptions<A = any> extends GuardOptions<A> {
  /** What a waiting approval looks like to the caller. Default 'throw'. */
  onPending?: 'throw' | 'message' | 'request';
}
export declare function pendingMessage(request: ApprovalRequest): string;
export declare function guardFn<A, R>(gate: Gate, fn: (args: A, ctx?: CallContext) => R | Promise<R>, options?: AdapterOptions<A>):
  (args: A, ctx?: CallContext) => Promise<R | string | ApprovalRequest>;
export declare function guardTool<T extends object>(gate: Gate, tool: T, options?: AdapterOptions): T;
export declare function guardLangchainTool<T extends object>(gate: Gate, tool: T, options?: AdapterOptions): T;
export declare function guardMcpHandler(gate: Gate, name: string, handler: (args: any, extra?: any) => any, options?: AdapterOptions):
  (args: any, extra?: any) => Promise<any>;
export declare function guardAll<T extends Record<string, any>>(
  gate: Gate, tools: T, policyFor: (name: string, tool: any) => AdapterOptions | null | undefined | false,
  adapt?: (gate: Gate, tool: any, options: AdapterOptions) => any): T;

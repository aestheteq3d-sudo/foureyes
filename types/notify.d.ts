import type { Notifier, ApprovalRequest } from './index.js';
import type { Links } from './server.js';
export declare function consoleNotifier(opts?: { log?: (line: string) => void }): Notifier;
export declare function webhookNotifier(opts: { url: string; headers?: Record<string, string>; fetch?: typeof fetch }): Notifier;
export declare function slackNotifier(opts: { webhookUrl: string; links: Links; fetch?: typeof fetch; text?(r: ApprovalRequest): string }): Notifier;
export declare function emailNotifier(opts: {
  send(mail: { from?: string; to: string; subject: string; text: string }): unknown | Promise<unknown>;
  from?: string; addressOf?(who: string): string | undefined; subject?(r: ApprovalRequest): string;
}): Notifier;
export declare function fanout(...notifiers: Notifier[]): Notifier;

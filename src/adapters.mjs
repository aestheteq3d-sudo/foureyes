import { StillPending } from './index.mjs';

// Keep the object's class and every other property; swap one method.
const cloneWith = (obj, overrides) =>
  Object.defineProperties(Object.create(Object.getPrototypeOf(obj)),
    { ...Object.getOwnPropertyDescriptors(obj),
      ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, { value: v, writable: true, enumerable: true, configurable: true }])) });

// What the model is told while a human is deciding. Agents cope better with a sentence than a stack trace.
export const pendingMessage = req =>
  `Waiting for a person to approve ${req.tool} (request ${req.id}). Do not try again or find another way round it. Tell the user it is waiting, and stop.`;

// The one piece every adapter shares: wrap a function, and choose what a pending approval looks like.
export function guardFn(gate, fn, { onPending = 'throw', ...opts } = {}) {
  const guarded = gate.guard(fn, opts);
  if (onPending === 'throw') return guarded;
  return async (args, ctx) => {
    try { return await guarded(args, { ...ctx, wait: false }); }
    catch (e) { if (e instanceof StillPending) return onPending === 'message' ? pendingMessage(e.request) : e.request; throw e; }
  };
}

// OpenAI Agents SDK and the Vercel AI SDK: tools are objects with an execute().
export function guardTool(gate, tool, opts = {}) {
  const execute = tool.execute ?? tool.invoke ?? tool.call;
  if (typeof execute !== 'function') throw new TypeError('that tool has no execute/invoke/call to guard');
  const wrapped = guardFn(gate, (args, ctx) => execute.call(tool, args, ctx), { name: tool.name ?? opts.name, ...opts });
  return cloneWith(tool, { execute: wrapped });
}

// LangChain / LangGraph: StructuredTool instances are invoked, and may hold a func.
export function guardLangchainTool(gate, tool, opts = {}) {
  const name = tool.name ?? opts.name;
  const inner = tool.func ? (args, ctx) => tool.func(args, ctx) : (args, ctx) => tool.invoke(args, ctx);
  const wrapped = guardFn(gate, inner, { name, ...opts });
  return cloneWith(tool, { invoke: (args, config) => wrapped(args, { requester: config?.configurable?.requester, ...config }),
    ...(tool.func ? { func: wrapped } : {}) });
}

// MCP servers: wrap the handler you pass to setRequestHandler / registerTool.
export function guardMcpHandler(gate, name, handler, opts = {}) {
  const wrapped = guardFn(gate, (args, extra) => handler(args, extra), { name, onPending: 'message', ...opts });
  return async (args, extra) => {
    const out = await wrapped(args, { requester: extra?.sessionId ?? extra?.requester, ...extra });
    return typeof out === 'string' && out.startsWith('Waiting for a person')
      ? { content: [{ type: 'text', text: out }], isError: false }
      : out;
  };
}

// Wrap a whole toolbox at once. policyFor(name, tool) returns options, or null to leave it alone.
export function guardAll(gate, tools, policyFor, adapt = guardTool) {
  const out = Array.isArray(tools) ? [] : {};
  for (const [key, tool] of Object.entries(tools)) {
    const policy = policyFor(tool?.name ?? key, tool);
    out[key] = policy ? adapt(gate, tool, policy) : tool;
  }
  return out;
}

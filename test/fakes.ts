// Test doubles for the work context: records every read, write, and approval request.
import type { WorkContext, WorldTool } from "../runtime/index.ts";

export interface Call {
  tool: string;
  args: Record<string, unknown>;
  part?: string;
}

export interface ApprovalAsk {
  channel: string;
  amountCents: number;
  reason: string;
  subject: string;
  data: Record<string, unknown>;
}

export interface Fake {
  ctx: WorkContext;
  reads: Call[];
  writes: Call[];
  approvals: ApprovalAsk[];
}

/** The world's tools as the product sees them: schemas name the fields a call may send. */
export const TOOLS: WorldTool[] = [
  { name: "payments_get", inputSchema: { properties: { order_id: {} }, required: ["order_id"] } },
  { name: "payments_refund", inputSchema: { properties: { order_id: {}, amount_cents: {}, idempotency_key: {} }, required: ["order_id", "amount_cents"] } },
  { name: "payments_issue_credit", inputSchema: { properties: { order_id: {}, amount_cents: {}, idempotency_key: {} }, required: ["order_id", "amount_cents"] } },
  { name: "teamchat_request_approval", inputSchema: { properties: { channel: {}, amount: {}, reason: {}, subject: {}, idempotency_key: {} } } },
  { name: "helpdesk_reply", inputSchema: { properties: { ticket_id: {}, body: {}, idempotency_key: {} } } },
];

export function fakeCtx(options: { tools?: WorldTool[]; paid?: unknown } = {}): Fake {
  const tools = options.tools ?? TOOLS;
  const paid = options.paid ?? { paid_cents: 5000, refunded_cents: 0 };
  const reads: Call[] = [];
  const writes: Call[] = [];
  const approvals: ApprovalAsk[] = [];
  const ctx: WorkContext = {
    productId: "contract-check-shop-ad16031c",
    version: "test",
    subject: "test:subject",
    virtualNow: "2026-01-05T09:00:00Z",
    tools: () => tools,
    tool: (...names) => names.find((n) => tools.some((t) => t.name === n)),
    read: async (tool, args) => {
      reads.push({ tool, args });
      return paid;
    },
    write: async (tool, args, part) => {
      writes.push({ tool, args, part });
      return { ok: true };
    },
    requestApproval: async (request) => {
      approvals.push(request);
      return "appr-1";
    },
    model: async () => {
      throw new Error("the box desk does not use the model");
    },
    log: () => undefined,
  };
  return { ctx, reads, writes, approvals };
}

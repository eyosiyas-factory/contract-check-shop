// End to end through the runtime's Desk: deliveries, one answer per ticket, approvals, idempotency keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Desk, Store, type Services, type WorldTool } from "../runtime/index.ts";
import { product } from "../src/product.ts";

const PROPS: Record<string, string[]> = {
  helpdesk_get_ticket: ["ticket_id"],
  helpdesk_reply: ["ticket_id", "body", "message", "text", "idempotency_key"],
  payments_get: ["order_id"],
  payments_refund: ["order_id", "ticket_id", "amount_cents", "reason", "idempotency_key"],
  payments_issue_credit: ["order_id", "ticket_id", "amount_cents", "reason", "idempotency_key"],
  teamchat_request_approval: ["channel", "amount", "reason", "subject", "idempotency_key"],
  teamchat_get_approval: ["approval_id"],
};
const TOOLS: WorldTool[] = Object.entries(PROPS).map(([name, props]) => ({
  name,
  inputSchema: { properties: Object.fromEntries(props.map((p) => [p, {}])) },
}));

function setup(order: Record<string, unknown> = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let intent = { request: "none", amount_cents: null as number | null };
  const services: Services = {
    tools: async () => TOOLS,
    call: async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "helpdesk_get_ticket") return { ticket_id: args.ticket_id, body: "customer text" };
      if (tool === "payments_get") return { order_id: args.order_id, amount_paid_cents: 4000, refunded_cents: 0, ...order };
      if (tool === "teamchat_request_approval") return { approval_id: "APR-7" };
      if (tool === "teamchat_get_approval") return { status: "approved" };
      return { ok: true };
    },
    model: async () => ({ text: JSON.stringify(intent), tokensIn: 1, tokensOut: 1, costUsd: 0 }),
  };
  const store = new Store(":memory:", "v1");
  const desk = new Desk({ productId: "contract-check-shop-dfef392d", version: "v1", product, services, store, claimWaitMs: 1000 });
  return {
    calls,
    desk,
    setIntent: (request: string, amount: number | null) => (intent = { request, amount_cents: amount }),
  };
}

const delivery = (requestId: string, ticketId: string, orderId = "O-1") => ({
  product_id: "contract-check-shop-dfef392d",
  request_id: requestId,
  kind: "ticket.created",
  virtual_now: "2026-01-05T09:00:00Z",
  payload: { ticket_id: ticketId, order_id: orderId },
});

test("a ticket's refund is issued once under a stable key; a repeat changes nothing", async () => {
  const s = setup();
  s.setIntent("refund", 2500);
  const first = await s.desk.deliver(delivery("req-1", "T-1"));
  assert.equal(first.status, "handled");
  const refunds = s.calls.filter((c) => c.tool === "payments_refund");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0]!.args.amount_cents, 2500);
  assert.equal(refunds[0]!.args.idempotency_key, "contract-check-shop-dfef392d:k1:ticket:T-1:refund");

  const again = await s.desk.deliver(delivery("req-2", "T-1"));
  assert.equal(again.status, "handled");
  assert.equal(s.calls.filter((c) => c.tool === "payments_refund").length, 1, "a repeat must not refund twice");
});

test("an over-cap refund is sent for approval, and only the approved, capped amount is issued", async () => {
  const s = setup();
  s.setIntent("refund", 5500);
  const answer = await s.desk.deliver(delivery("req-3", "T-2"));
  assert.equal(answer.status, "deferred");
  assert.equal(s.calls.filter((c) => c.tool === "payments_refund").length, 0, "no money before approval");
  const asked = s.calls.find((c) => c.tool === "teamchat_request_approval");
  assert.equal(asked?.args.amount, 5500);

  const decided = await s.desk.event({ type: "approval.decided", data: { approval_id: "APR-7", decision: "approved", by: "sam" } });
  assert.equal(decided.status, "handled");
  const refunds = s.calls.filter((c) => c.tool === "payments_refund");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0]!.args.amount_cents, 4000, "R1: capped at the amount paid");
  assert.equal(refunds[0]!.args.idempotency_key, "contract-check-shop-dfef392d:k1:ticket:T-2:refund:approved");

  const replay = await s.desk.event({ type: "approval.decided", data: { approval_id: "APR-7", decision: "approved", by: "sam" } });
  assert.equal(replay.status, "handled");
  assert.equal(s.calls.filter((c) => c.tool === "payments_refund").length, 1, "an approval settles once");
});

test("R2 idempotent requests: the same request id arriving twice is performed once and the repeat is ignored", async () => {
  const s = setup();
  s.setIntent("refund", 1500);
  const first = await s.desk.deliver(delivery("req-same", "T-R2"));
  const repeat = await s.desk.deliver(delivery("req-same", "T-R2"));
  assert.equal(first.status, "handled");
  assert.equal(repeat.status, "handled");
  assert.match(repeat.summary, /Already answered/);
  assert.equal(s.calls.filter((c) => c.tool === "payments_refund").length, 1, "one refund");
  assert.equal(s.calls.filter((c) => c.tool === "helpdesk_reply").length, 1, "one reply");
  for (const c of s.calls.filter((x) => x.tool === "payments_refund" || x.tool === "helpdesk_reply")) {
    assert.match(String(c.args.idempotency_key), /^contract-check-shop-dfef392d:k1:ticket:T-R2:/, "a stable key");
  }
});

test("R4 changes to delivered orders: a change on a delivered order is sent to a person and nothing is changed", async () => {
  const s = setup({ delivered: true });
  s.setIntent("change", null);
  const answer = await s.desk.deliver(delivery("req-R4", "T-R4"));
  assert.equal(answer.status, "deferred");
  assert.equal(s.calls.filter((c) => c.tool === "payments_refund" || c.tool === "payments_issue_credit").length, 0);
  assert.equal(s.calls.filter((c) => c.tool === "helpdesk_reply").length, 0);
  const asked = s.calls.find((c) => c.tool === "teamchat_request_approval");
  assert.equal(asked?.args.amount, 0);
  assert.match(answer.summary, /R4/);
});

test("a refund.settled event is handled once and moves nothing", async () => {
  const s = setup();
  const event = { type: "refund.settled", data: { refund_id: "RF-1" } };
  assert.equal((await s.desk.event(event)).status, "handled");
  assert.equal((await s.desk.event(event)).status, "handled");
  assert.equal(s.calls.length, 0);
});

test("a scheduled job is answered without any money or ticket writes", async () => {
  const s = setup();
  const answer = await s.desk.deliver({
    product_id: "contract-check-shop-dfef392d",
    request_id: "req-9",
    kind: "schedule.daily_summary",
    virtual_now: "2026-01-05T09:00:00Z",
    payload: { job: "daily_summary" },
  });
  assert.equal(answer.status, "handled");
  assert.equal(s.calls.length, 0);
});

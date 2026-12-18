// The product run through the runtime's desk: an approval asked for, then decided, moves the refund once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Desk, Store, type Services } from "../runtime/index.ts";
import { product } from "../src/product.ts";
import { TOOLS } from "./fakes.ts";

function services(calls: { tool: string; args: Record<string, unknown> }[]): Services {
  const responses: Record<string, unknown> = {
    payments_get: { paid_cents: 5000, refunded_cents: 0 },
    teamchat_request_approval: { approval_id: "appr-1" },
    payments_refund: { ok: true },
  };
  return {
    tools: async () => TOOLS,
    call: async (tool, args) => {
      calls.push({ tool, args });
      return responses[tool];
    },
    model: async () => {
      throw new Error("the box desk does not use the model");
    },
  };
}

test("a refund asks for approval in the desk, and pays once when the approval is decided", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const store = new Store(":memory:", "test");
  const desk = new Desk({ productId: "contract-check-shop-ad16031c", version: "test", product, services: services(calls), store });
  try {
    const answer = await desk.deliver({
      product_id: "contract-check-shop-ad16031c",
      request_id: "req-1",
      kind: "deliver",
      virtual_now: "2026-01-05T09:00:00Z",
      payload: { order_id: "O-1", refund_cents: 1250 },
    });
    assert.equal(answer.status, "deferred");
    assert.ok(calls.some((c) => c.tool === "teamchat_request_approval" && c.args.amount === 1250));
    assert.ok(!calls.some((c) => c.tool === "payments_refund"), "no refund before approval");

    const decided = { type: "approval.decided", data: { approval_id: "appr-1", decision: "approved", by: "sam", subject: "deliver:req-1" } };
    const first = await desk.event(decided);
    assert.equal(first.status, "handled");
    const refunds = calls.filter((c) => c.tool === "payments_refund");
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0]!.args.amount_cents, 1250);
    assert.match(String(refunds[0]!.args.idempotency_key), /:refund$/);

    await desk.event(decided);
    assert.equal(calls.filter((c) => c.tool === "payments_refund").length, 1, "a repeated decision moves nothing twice");
  } finally {
    store.close();
  }
});

test("a repeated delivery gets the stored answer and asks for no second approval", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const store = new Store(":memory:", "test");
  const desk = new Desk({ productId: "contract-check-shop-ad16031c", version: "test", product, services: services(calls), store });
  try {
    const d = { product_id: "contract-check-shop-ad16031c", request_id: "req-2", kind: "deliver", virtual_now: "2026-01-05T09:00:00Z", payload: { order_id: "O-2", refund_cents: 300 } };
    await desk.deliver(d);
    await desk.deliver({ ...d, request_id: "req-2-again" });
    assert.equal(calls.filter((c) => c.tool === "teamchat_request_approval").length, 1);
  } finally {
    store.close();
  }
});

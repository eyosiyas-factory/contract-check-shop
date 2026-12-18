import { test } from "node:test";
import assert from "node:assert/strict";
import { toCents, type Answer, type Delivery, type WorldTool } from "../runtime/index.ts";
import { changeCheck, DOCUMENTED_TICKET_RULES, decideApproval, handle, kindOf, onEvent, product, REPLY_BODY, refundable, requested, subjectOf, ticketWriteAllowed } from "../src/product.ts";
import { fakeCtx, TOOLS } from "./fakes.ts";

const NOW = "2026-01-05T09:00:00Z";

function delivery(kind: string, payload: Record<string, unknown> = {}, virtualNow = NOW): Delivery {
  return { product_id: "contract-check-shop-ad16031c", request_id: "req-1", kind, virtual_now: virtualNow, payload };
}

/** Every answer must say which rule decided it (the brief's rule: the summary names the rule id). */
function namesRule(answer: Answer): void {
  assert.match(answer.summary, /\bR[1-6]\b/, `no rule id in: ${answer.summary}`);
}

test("kindOf maps the six brief deliveries and schedule.<name> to one kind each", () => {
  assert.equal(kindOf("submit_order"), "submit_order");
  assert.equal(kindOf("order_status"), "order_status");
  assert.equal(kindOf("deliver"), "deliver");
  assert.equal(kindOf("change order"), "change_order");
  assert.equal(kindOf("delivery after change"), "delivery_after_change");
  assert.equal(kindOf("scheduled job"), "scheduled_job");
  assert.equal(kindOf("schedule.nightly"), "scheduled_job");
  assert.equal(kindOf("ticket.created"), undefined);
});

test("submit_order, order_status, deliver and delivery after change with no money are handed to a person", async () => {
  for (const kind of ["submit_order", "order_status", "deliver", "delivery after change"]) {
    const f = fakeCtx();
    const answer = await handle(delivery(kind), f.ctx);
    assert.equal(answer.status, "deferred", kind);
    namesRule(answer);
    assert.equal(f.writes.length + f.approvals.length + f.reads.length, 0, kind);
  }
});

test("a scheduled job does nothing and says so", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("scheduled job", {}), f.ctx);
  assert.equal(answer.status, "handled");
  assert.equal(f.writes.length + f.approvals.length, 0);
});

test("an unknown delivery kind is handed to a person, not guessed at", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("ticket.created", { ticket_id: "T-1" }), f.ctx);
  assert.equal(answer.status, "deferred");
  namesRule(answer);
  assert.equal(f.writes.length, 0);
});

test("R4: the shop time zone is unconfirmed, so a change order is handed to a person and nothing changes", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("change order", { order_id: "O-1", order_date: "2026-01-05", refund_cents: 100 }), f.ctx);
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R4/);
  assert.equal(f.approvals.length, 0, "no approval or money for a change while the zone is unknown");
  assert.equal(f.writes.length, 0);
});

test("R4: with a zone, a same-day change is accepted up to 09:00 and refused after it", () => {
  // 2026-01-05 is winter in Europe/Dublin (UTC+0), so 09:00Z is 09:00 local.
  assert.equal(changeCheck("2026-01-05T08:59:00Z", "2026-01-05", "Europe/Dublin").status, "handled");
  assert.equal(changeCheck("2026-01-05T09:00:00Z", "2026-01-05", "Europe/Dublin").status, "handled", "09:00 itself is still in time");
  const late = changeCheck("2026-01-05T09:01:00Z", "2026-01-05", "Europe/Dublin");
  assert.equal(late.status, "rejected");
  assert.match(late.summary, /R4/);
});

test("R4: a change for another day is not a same-day change, and a missing date is handed to a person", () => {
  assert.equal(changeCheck("2026-01-05T10:30:00Z", "2026-01-06", "Europe/Dublin").status, "handled");
  assert.equal(changeCheck(NOW, undefined, "Europe/Dublin").status, "deferred");
  assert.equal(changeCheck("not a time", "2026-01-05", "Europe/Dublin").status, "deferred");
});

test("R5: amounts are whole cents; floats, strings and negatives are refused", () => {
  assert.deepEqual(requested(1250), { kind: "ok", cents: 1250 });
  assert.deepEqual(requested(undefined), { kind: "absent" });
  assert.deepEqual(requested(12.5), { kind: "invalid" });
  assert.deepEqual(requested("1250"), { kind: "invalid" });
  assert.deepEqual(requested(-1), { kind: "invalid" });
});

test("R5: a refund given as a float is rejected and nothing is asked for or moved", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("deliver", { order_id: "O-1", refund_cents: 12.5 }), f.ctx);
  assert.equal(answer.status, "rejected");
  namesRule(answer);
  assert.equal(f.approvals.length + f.writes.length + f.reads.length, 0);
});

test("R1: refundable amount is paid minus already refunded, never below zero", () => {
  assert.equal(refundable({ paid_cents: 5000, refunded_cents: 1000 }), 4000);
  assert.equal(refundable({ paid_cents: 5000 }), 5000);
  assert.equal(refundable({ paid_cents: 100, refunded_cents: 300 }), 0);
  assert.equal(refundable({ paid_cents: 12.5 }), undefined);
  assert.equal(refundable(undefined), undefined);
});

test("R2: a refund above zero asks for teamchat approval first and moves no money", async () => {
  const f = fakeCtx({ paid: { paid_cents: 5000, refunded_cents: 0 } });
  const answer = await handle(delivery("deliver", { order_id: "O-1", ticket_id: "T-9", refund_cents: 1250 }), f.ctx);
  assert.equal(answer.status, "deferred");
  namesRule(answer);
  assert.equal(f.approvals.length, 1);
  assert.equal(f.approvals[0]!.amountCents, 1250);
  assert.equal(f.approvals[0]!.channel, "teamchat");
  assert.equal(f.approvals[0]!.data.kind, "refund");
  assert.equal(f.writes.filter((w) => w.tool.startsWith("payments_")).length, 0, "no payment write before approval");
  assert.equal(f.writes.filter((w) => w.tool.startsWith("helpdesk_")).map((w) => w.tool).join(), "helpdesk_reply", "only the ticket reply is written");
});

test("R1: a refund above the amount paid is rejected and no approval is asked for", async () => {
  const f = fakeCtx({ paid: { paid_cents: 5000, refunded_cents: 4000 } });
  const answer = await handle(delivery("deliver", { order_id: "O-1", refund_cents: 1500 }), f.ctx);
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R1/);
  assert.equal(f.approvals.length, 0);
  assert.equal(f.writes.length, 0);
});

test("R1: a refund with no order id, or an order whose paid amount is unknown, is handed to a person", async () => {
  const noOrder = fakeCtx();
  assert.equal((await handle(delivery("deliver", { refund_cents: 100 }), noOrder.ctx)).status, "deferred");
  assert.equal(noOrder.approvals.length, 0);

  const unknownPaid = fakeCtx({ paid: { status: "ok" } });
  const answer = await handle(delivery("deliver", { order_id: "O-1", refund_cents: 100 }), unknownPaid.ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(unknownPaid.approvals.length, 0);
});

test("R1/R2: a zero amount moves nothing and asks for nothing", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("deliver", { order_id: "O-1", refund_cents: 0 }), f.ctx);
  assert.equal(answer.status, "handled");
  assert.equal(f.approvals.length + f.writes.length, 0);
});

test("R2: a credit goes through the same approval first", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("deliver", { order_id: "O-1", credit_cents: 700 }), f.ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(f.approvals[0]!.data.kind, "credit");
  assert.equal(f.writes.length, 0);
});

test("R2: a refund and a credit in one delivery is handed to a person", async () => {
  const f = fakeCtx();
  const answer = await handle(delivery("deliver", { order_id: "O-1", refund_cents: 100, credit_cents: 100 }), f.ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(f.approvals.length, 0);
});

test("R2: an approved refund moves the exact amount once, in approvalDecided, under its own key part", async () => {
  const f = fakeCtx({ paid: { paid_cents: 5000, refunded_cents: 0 } });
  const answer = await decideApproval(
    { approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } },
    f.ctx,
  );
  assert.equal(answer.status, "handled");
  namesRule(answer);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0]!.tool, "payments_refund");
  assert.deepEqual(f.writes[0]!.args, { order_id: "O-1", amount_cents: 1250 });
  assert.equal(f.writes[0]!.part, "refund");
});

test("R2: an approved credit goes through payments_issue_credit", async () => {
  const f = fakeCtx();
  await decideApproval({ approvalId: "appr-2", decision: "approved", by: "sam", amountCents: 700, data: { kind: "credit", order_id: "O-1", amount_cents: 700 } }, f.ctx);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0]!.tool, "payments_issue_credit");
  assert.equal(f.writes[0]!.part, "credit");
});

test("R2: a rejected approval moves nothing", async () => {
  const f = fakeCtx();
  const answer = await decideApproval({ approvalId: "appr-1", decision: "rejected", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, f.ctx);
  assert.equal(answer.status, "handled");
  assert.match(answer.summary, /rejected/);
  assert.equal(f.writes.length, 0);
});

test("R1: an approval is re-checked against the paid amount before money moves", async () => {
  const f = fakeCtx({ paid: { paid_cents: 1000, refunded_cents: 0 } });
  const answer = await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, f.ctx);
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R1/);
  assert.equal(f.writes.length, 0);
});

test("R2: an approval whose amount does not match what was asked is not acted on", async () => {
  const f = fakeCtx();
  const answer = await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 9999, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, f.ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(f.writes.length, 0);
});

test("the amount field is only sent under a name the refund tool's schema names", async () => {
  const tools = TOOLS.map((t) => (t.name === "payments_refund" ? { name: t.name, inputSchema: { properties: { order_id: {}, amount: {}, idempotency_key: {} } } } : t));
  const f = fakeCtx({ tools });
  await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, f.ctx);
  assert.deepEqual(f.writes[0]!.args, { order_id: "O-1", amount: 1250 });

  const noAmount = TOOLS.map((t) => (t.name === "payments_refund" ? { name: t.name, inputSchema: { properties: { order_id: {} } } } : t));
  const g = fakeCtx({ tools: noAmount });
  const answer = await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, g.ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(g.writes.length, 0, "a refund never goes out without its amount");
});

test("events: a settled refund is recorded; an unknown event does nothing", async () => {
  const settled = onEvent({ type: "refund.settled", data: { refund_id: "R-1" } });
  assert.equal(settled.status, "handled");
  namesRule(settled);
  const other = await product.event!({ type: "something.else", data: {} }, fakeCtx().ctx);
  assert.equal(other.status, "handled");
  namesRule(other);
});

test("a scheduled job's answer names its rule", async () => {
  const answer = await handle(delivery("scheduled job", {}), fakeCtx().ctx);
  namesRule(answer);
});

test("R3: a repeat of the same money request maps to the same subject, whatever its request id", () => {
  const first = subjectOf({ product_id: "p", request_id: "req-a", kind: "deliver", virtual_now: NOW, payload: { order_id: "O-1", refund_cents: 1250 } });
  const repeat = subjectOf({ product_id: "p", request_id: "req-b", kind: "change order", virtual_now: NOW, payload: { order_id: "O-1", refund_cents: 1250, ticket_id: "T-9" } });
  assert.equal(first, repeat);
  const otherAmount = subjectOf({ product_id: "p", request_id: "req-c", kind: "deliver", virtual_now: NOW, payload: { order_id: "O-1", refund_cents: 1251 } });
  assert.notEqual(first, otherAmount, "a different amount is a different request");
  const credit = subjectOf({ product_id: "p", request_id: "req-d", kind: "deliver", virtual_now: NOW, payload: { order_id: "O-1", credit_cents: 1250 } });
  assert.notEqual(first, credit, "a credit is a different request from a refund");
});

test("the product exports handle, approvalDecided and event", () => {
  assert.equal(typeof product.handle, "function");
  assert.equal(typeof product.approvalDecided, "function");
  assert.equal(typeof product.event, "function");
});

test("R5: a 12.50 payment is sent as 1250 integer cents, from the request to the payment tool", async () => {
  assert.equal(toCents(12.5), 1250, "the 12.50 example is 1250 minor units");
  const asked = fakeCtx({ paid: { paid_cents: 5000, refunded_cents: 0 } });
  await handle(delivery("deliver", { order_id: "O-1", refund_cents: toCents(12.5) }), asked.ctx);
  assert.equal(asked.approvals[0]!.amountCents, 1250);
  assert.equal(Number.isInteger(asked.approvals[0]!.amountCents), true);

  const paid = fakeCtx({ paid: { paid_cents: 5000, refunded_cents: 0 } });
  await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 1250, data: { kind: "refund", order_id: "O-1", amount_cents: 1250 } }, paid.ctx);
  assert.equal(paid.writes[0]!.args.amount_cents, 1250);
});

test("R5: an approval carrying a fractional amount (12.5) never reaches a payment tool", async () => {
  const f = fakeCtx();
  const answer = await decideApproval({ approvalId: "appr-1", decision: "approved", by: "sam", amountCents: 12.5, data: { kind: "refund", order_id: "O-1", amount_cents: 12.5 } }, f.ctx);
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R2/);
  assert.equal(f.writes.length, 0, "no payment write for a non-integer amount");
});

test("R6: ticket merge and close are refused with no documented rule; helpdesk_reply is the only ticket write", () => {
  assert.equal(DOCUMENTED_TICKET_RULES.length, 0, "the mold documents no merge or close rule");
  assert.equal(ticketWriteAllowed("helpdesk_reply"), true);
  assert.equal(ticketWriteAllowed("helpdesk_merge"), false);
  assert.equal(ticketWriteAllowed("helpdesk_set_status"), false);
  assert.equal(ticketWriteAllowed("helpdesk_search"), false);
  assert.equal(ticketWriteAllowed("helpdesk_get_ticket"), false);
});

test("R6: a ticket delivery is answered by a helpdesk_reply only, never a merge or a status change", async () => {
  const extra: WorldTool[] = [
    { name: "helpdesk_merge", inputSchema: { properties: { ticket_id: {}, into_ticket_id: {}, idempotency_key: {} } } },
    { name: "helpdesk_set_status", inputSchema: { properties: { ticket_id: {}, status: {}, idempotency_key: {} } } },
  ];
  const f = fakeCtx({ tools: [...TOOLS, ...extra], paid: { paid_cents: 5000, refunded_cents: 0 } });
  const answer = await handle(delivery("deliver", { order_id: "O-1", ticket_id: "T-7", refund_cents: 1250 }), f.ctx);
  namesRule(answer);
  assert.match(answer.summary, /R6: replied on ticket T-7 with helpdesk_reply/);
  const ticketWrites = f.writes.filter((w) => w.tool.startsWith("helpdesk_"));
  assert.deepEqual(ticketWrites.map((w) => w.tool), ["helpdesk_reply"]);
  assert.equal(ticketWrites[0]!.part, "reply", "one reply under a stable part, so a repeat does nothing twice");
  assert.deepEqual(ticketWrites[0]!.args, { ticket_id: "T-7", body: REPLY_BODY });
  assert.equal(f.approvals.length, 1, "the refund is still approval-gated (R2)");
});

test("R6: a delivery with no ticket id gets no reply, and a world without helpdesk_reply gets none either", async () => {
  const noTicket = fakeCtx();
  await handle(delivery("deliver", { order_id: "O-1", refund_cents: 100 }), noTicket.ctx);
  assert.equal(noTicket.writes.filter((w) => w.tool.startsWith("helpdesk_")).length, 0);

  const noReplyTool = fakeCtx({ tools: TOOLS.filter((t) => t.name !== "helpdesk_reply") });
  const answer = await handle(delivery("deliver", { ticket_id: "T-8" }), noReplyTool.ctx);
  namesRule(answer);
  assert.match(answer.summary, /no reply sent/);
  assert.equal(noReplyTool.writes.length, 0);
});

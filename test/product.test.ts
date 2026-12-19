import { test } from "node:test";
import assert from "node:assert/strict";
import { Desk, Store, type Delivery, type WorkContext, type WorldTool, type Services } from "../runtime/index.ts";
import { capToPaid, CURRENCY, followPolicy, isMergedTicket, isMinorUnits, minorField, product, requestMoney, requestType, routeFor, toMinorUnits } from "../src/product.ts";

type Call = { tool: string; args: Record<string, unknown>; part?: string };

/** A WorkContext over fake tools: records every write and approval request. */
function fakeCtx(tools: string[], opts: { now?: string; subject?: string } = {}) {
  const writes: Call[] = [];
  const approvals: Array<{ amountCents: number; data: Record<string, unknown>; channel: string }> = [];
  const ctx: WorkContext = {
    productId: "contract-check-shop-47e28e58",
    version: "test",
    subject: opts.subject ?? "ticket:T-1",
    virtualNow: opts.now ?? "2026-01-05T09:00:00Z",
    tools: () => [],
    tool: (...names) => names.find((n) => tools.includes(n)),
    read: async () => ({}),
    write: async (tool, args, part) => {
      writes.push({ tool, args, part });
      return { ok: true };
    },
    requestApproval: async (r) => {
      approvals.push({ amountCents: r.amountCents, data: r.data, channel: r.channel });
      return `A-${approvals.length}`;
    },
    model: async () => {
      throw new Error("no model in these tests");
    },
    log: () => {},
  };
  return { ctx, writes, approvals };
}

const delivery = (kind: string, extra: Partial<Delivery> = {}): Delivery => ({
  product_id: "contract-check-shop-47e28e58",
  request_id: "req-1",
  kind,
  virtual_now: "2026-01-05T09:00:00Z",
  payload: {},
  ...extra,
});

const ALL_TOOLS = ["helpdesk_get_ticket", "payments_refund", "payments_issue_credit", "teamchat_post", "teamchat_request_approval"];

test("order requests route to the helpdesk with R5 and move nothing", async () => {
  for (const kind of ["deliver", "submit_order", "order_status"]) {
    const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS);
    const answer = await product.handle(delivery(kind), ctx);
    assert.equal(answer.status, "deferred");
    assert.match(answer.summary, /R5/);
    assert.match(answer.summary, new RegExp(kind));
    assert.equal(writes.length, 0);
    assert.equal(approvals.length, 0);
  }
});

test("change_order holds the old-version delivery under R4 with one stable internal note", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.handle(delivery("change_order"), ctx);
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R4/);
  assert.match(answer.summary, /not sent/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.tool, "teamchat_post");
  assert.equal(writes[0]?.part, "hold-old-delivery");
});

test("R5: change_order is routed to the helpdesk for a person, and its only team chat write is the internal hold note", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R5-change-helpdesk" });
  const answer = await product.handle(delivery("change_order", { request_id: "req-r5-change-helpdesk" }), ctx);
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R5/);
  assert.match(answer.summary, /helpdesk/);
  assert.equal(approvals.length, 0);
  assert.deepEqual(writes.map((w) => w.tool), ["teamchat_post"]);
});

test("change_order without a team chat tool still holds, and says a person must act", async () => {
  const { ctx, writes } = fakeCtx(["helpdesk_get_ticket"]);
  const answer = await product.handle(delivery("change_order"), ctx);
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R4/);
  assert.equal(writes.length, 0);
});

test("scheduled_job reads its date in UTC from virtual_now, not the machine clock", async () => {
  const { ctx } = fakeCtx(ALL_TOOLS);
  // Europe/Dublin would already be 1 July here; the shop and jobs are UTC.
  const answer = await product.handle(delivery("scheduled_job", { virtual_now: "2026-06-30T23:30:00Z" }), ctx);
  assert.match(answer.summary, /2026-06-30 23:30 UTC/);
});

test("unknown kinds are handed to a person", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.handle(delivery("mystery"), ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(writes.length, 0);
});

test("R6: money is integer minor units; decimals and non-integers are refused", () => {
  assert.equal(isMinorUnits(1250), true);
  assert.equal(isMinorUnits(0), true);
  assert.equal(isMinorUnits(12.5), false);
  assert.equal(isMinorUnits(-1), false);
  assert.equal(isMinorUnits("1250"), false);
  assert.equal(CURRENCY, "XXX");
});

test("R1: a refund request above the amount paid is capped to the amount paid", () => {
  assert.equal(capToPaid(5000, 1250), 1250);
  assert.equal(capToPaid(800, 1250), 800);
});

test("R2 + R1: a refund asks for approval of the capped amount and moves no money", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS);
  const answer = await requestMoney(ctx, { kind: "refund", paymentId: "P-9", paidCents: 1250, requestedCents: 5000, reason: "test" });
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R2/);
  assert.match(answer.summary, /capped from 5000/);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 1250);
  assert.equal(approvals[0]?.channel, "teamchat");
  assert.equal(approvals[0]?.data.paidCents, 1250);
  assert.equal(writes.length, 0);
});

test("R6: a decimal request is refused before any approval", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS);
  const answer = await requestMoney(ctx, { kind: "credit", paymentId: "P-9", paidCents: 1250, requestedCents: 12.5, reason: "test" });
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R6/);
  assert.equal(approvals.length, 0);
  assert.equal(writes.length, 0);
});

test("R1: nothing paid means nothing is asked for", async () => {
  const { ctx, approvals } = fakeCtx(ALL_TOOLS);
  const answer = await requestMoney(ctx, { kind: "refund", paymentId: "P-9", paidCents: 0, requestedCents: 500, reason: "test" });
  assert.equal(answer.status, "handled");
  assert.equal(approvals.length, 0);
});

test("R2: with no refund tool in the world, nothing is asked and a person takes it", async () => {
  const { ctx, approvals } = fakeCtx(["teamchat_request_approval"]);
  const answer = await requestMoney(ctx, { kind: "refund", paymentId: "P-9", paidCents: 1250, requestedCents: 500, reason: "test" });
  assert.equal(answer.status, "deferred");
  assert.equal(approvals.length, 0);
});

const approved = (kind: "refund" | "credit", over: Record<string, unknown> = {}) => ({
  approvalId: "A-1",
  decision: "approved" as const,
  by: "sam",
  amountCents: 1250,
  data: { kind, paymentId: "P-9", paidCents: 1250, requestedCents: 5000, amountCents: 1250, currency: "XXX", ...over },
});

test("R2: an approved refund is issued only in approvalDecided, once, with an integer amount", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.approvalDecided!(approved("refund"), ctx);
  assert.equal(answer.status, "handled");
  assert.match(answer.summary, /R2/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.tool, "payments_refund");
  assert.equal(writes[0]?.part, "refund:A-1");
  assert.equal(writes[0]?.args.amount, 1250);
  assert.equal(Number.isInteger(writes[0]?.args.amount), true);
});

test("R2: an approved credit uses payments_issue_credit", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  await product.approvalDecided!(approved("credit"), ctx);
  assert.equal(writes[0]?.tool, "payments_issue_credit");
  assert.equal(writes[0]?.part, "credit:A-1");
});

test("R2: a rejected approval issues nothing", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.approvalDecided!({ ...approved("refund"), decision: "rejected" }, ctx);
  assert.equal(answer.status, "handled");
  assert.match(answer.summary, /rejected/);
  assert.equal(writes.length, 0);
});

test("R1: an approval whose amount exceeds the amount paid is refused at issue", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.approvalDecided!(approved("refund", { amountCents: 9999 }), ctx);
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R1/);
  assert.equal(writes.length, 0);
});

test("R1: an approval whose amount differs from the approved amount is refused", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.approvalDecided!({ ...approved("refund"), amountCents: 100 }, ctx);
  assert.equal(answer.status, "rejected");
  assert.equal(writes.length, 0);
});

test("event refund.settled posts one internal note under a stable part", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.event!({ type: "refund.settled", data: { refund_id: "R-7" } }, ctx);
  assert.equal(answer.status, "handled");
  assert.equal(writes[0]?.tool, "teamchat_post");
  assert.equal(writes[0]?.part, "settled:R-7");
});

test("event refund.settled without an id is handed to a person", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.event!({ type: "refund.settled", data: {} }, ctx);
  assert.equal(answer.status, "deferred");
  assert.equal(writes.length, 0);
});

test("other events are recorded and nothing else is done", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS);
  const answer = await product.event!({ type: "something.else", data: {} }, ctx);
  assert.equal(answer.status, "handled");
  assert.equal(writes.length, 0);
});

// Through the runtime's Desk: real approval plumbing, fake world and services.
test("Desk: an approval granted through the runtime issues the refund once, and a repeat does nothing", async () => {
  const schema = (...props: string[]) => ({ properties: Object.fromEntries(props.map((p) => [p, {}])), required: [] as string[] });
  const tools: WorldTool[] = [
    { name: "teamchat_request_approval", inputSchema: schema("channel", "amount", "reason", "subject", "idempotency_key") },
    { name: "payments_refund", inputSchema: schema("amount", "currency", "payment_id", "approval_id", "idempotency_key") },
    { name: "teamchat_post", inputSchema: schema("message", "text", "idempotency_key") },
  ];
  const calls: Call[] = [];
  const services: Services = {
    tools: async () => tools,
    call: async (tool, args) => {
      calls.push({ tool, args });
      return tool === "teamchat_request_approval" ? { approval_id: "A-42" } : { ok: true };
    },
    model: async () => ({ text: "", tokensIn: 0, tokensOut: 0, costUsd: 0 }),
  };
  const store = new Store(":memory:", "test");
  const wrapped = {
    handle: (_d: Delivery, ctx: WorkContext) => requestMoney(ctx, { kind: "refund", paymentId: "P-9", paidCents: 1250, requestedCents: 5000, reason: "test" }),
    approvalDecided: product.approvalDecided!,
    event: product.event!,
  };
  const desk = new Desk({ productId: "contract-check-shop-47e28e58", version: "test", product: wrapped, services, store });
  const first = await desk.deliver(delivery("deliver", { request_id: "req-A" }));
  assert.equal(first.status, "deferred");
  assert.equal(calls.filter((c) => c.tool === "teamchat_request_approval").length, 1);
  assert.equal(calls.filter((c) => c.tool === "payments_refund").length, 0);

  const decided = { type: "approval.decided", data: { approval_id: "A-42", decision: "approved", by: "sam" } };
  const settled = await desk.event(decided);
  assert.equal(settled.status, "handled");
  const refunds = calls.filter((c) => c.tool === "payments_refund");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0]?.args.amount, 1250);
  assert.match(String(refunds[0]?.args.idempotency_key), /refund:A-42$/);

  await desk.event(decided);
  assert.equal(calls.filter((c) => c.tool === "payments_refund").length, 1);
  store.close();
});

// R3: a repeated request id or idempotency key is ignored; it must not act a second time.
test("R3: a repeated request id under another ticket is ignored and acts nothing", async () => {
  const first = fakeCtx(ALL_TOOLS, { subject: "ticket:R3-1" });
  await product.handle(delivery("change_order", { request_id: "req-r3-a" }), first.ctx);
  assert.equal(first.writes.length, 1);

  const second = fakeCtx(ALL_TOOLS, { subject: "ticket:R3-2" });
  const answer = await product.handle(delivery("change_order", { request_id: "req-r3-a" }), second.ctx);
  assert.equal(answer.status, "handled");
  assert.match(answer.summary, /R3/);
  assert.match(answer.summary, /ignored/);
  assert.equal(second.writes.length, 0);
});

test("R3: a repeated idempotency key under another ticket (new request id) is ignored", async () => {
  const first = fakeCtx(ALL_TOOLS, { subject: "ticket:R3-3" });
  await product.handle(delivery("order_status", { request_id: "req-r3-b1", payload: { idempotency_key: "K-r3-b" } }), first.ctx);

  const second = fakeCtx(ALL_TOOLS, { subject: "ticket:R3-4" });
  const answer = await product.handle(delivery("order_status", { request_id: "req-r3-b2", payload: { idempotency_key: "K-r3-b" } }), second.ctx);
  assert.match(answer.summary, /R3/);
  assert.match(answer.summary, /ignored/);
  assert.equal(second.writes.length, 0);
});

test("R3: a request that failed temporarily is not treated as seen, so its retry runs", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R3-5" });
  let failures = 1;
  ctx.write = async (tool, args, part) => {
    if (failures-- > 0) throw new Error("temporary");
    writes.push({ tool, args, part });
    return { ok: true };
  };
  await assert.rejects(product.handle(delivery("change_order", { request_id: "req-r3-c" }), ctx), /temporary/);
  const retry = await product.handle(delivery("change_order", { request_id: "req-r3-c" }), ctx);
  assert.match(retry.summary, /R4/);
  assert.equal(writes.length, 1);
});

test("R3 through the runtime: a repeat on the same ticket gets the stored answer; a repeat id on another ticket is ignored", async () => {
  const calls: Call[] = [];
  const tools: WorldTool[] = [{ name: "teamchat_post", inputSchema: { properties: { message: {}, text: {}, idempotency_key: {} }, required: [] } }];
  const services: Services = {
    tools: async () => tools,
    call: async (tool, args) => {
      calls.push({ tool, args });
      return { ok: true };
    },
    model: async () => ({ text: "", tokensIn: 0, tokensOut: 0, costUsd: 0 }),
  };
  const store = new Store(":memory:", "test");
  const desk = new Desk({ productId: "contract-check-shop-47e28e58", version: "test", product, services, store });
  const at = (request_id: string, ticket_id: string): Delivery => ({
    product_id: "contract-check-shop-47e28e58",
    request_id,
    kind: "change_order",
    virtual_now: "2026-01-05T09:00:00Z",
    payload: { ticket_id },
  });

  const first = await desk.deliver(at("req-r3-desk-1", "T-R3-9"));
  assert.equal(first.status, "deferred");
  const repeatSameTicket = await desk.deliver(at("req-r3-desk-2", "T-R3-9"));
  assert.match(repeatSameTicket.summary, /Already answered/);
  const repeatOtherTicket = await desk.deliver(at("req-r3-desk-1", "T-R3-10"));
  assert.match(repeatOtherTicket.summary, /R3/);
  assert.equal(calls.filter((c) => c.tool === "teamchat_post").length, 1);
  store.close();
});

// R4: a changed order holds its old-version delivery; nothing is sent, re-sent or cancelled.
test("R4: a change_order moves no money, requests no approval, and calls no send or cancel tool", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R4-1" });
  const answer = await product.handle(delivery("change_order", { request_id: "req-r4-1" }), ctx);
  assert.match(answer.summary, /R4/);
  assert.match(answer.summary, /not re-sent/);
  assert.match(answer.summary, /not cancelled/);
  assert.equal(approvals.length, 0);
  assert.deepEqual(writes.map((w) => w.tool), ["teamchat_post"]);
  assert.ok(!writes.some((w) => /send|cancel|refund|credit/.test(w.tool)));
});

// ---- R5: request routing (DEFAULT) ----------------------------------------------------------------

test("R5: order-status questions and other request types route to the helpdesk by default", async () => {
  for (const kind of ["order_status", "submit_order", "deliver", "some_other_type"]) {
    const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: `ticket:R5-${kind}` });
    const answer = await product.handle(delivery(kind, { request_id: `req-r5-${kind}` }), ctx);
    assert.match(answer.summary, /R5/);
    assert.match(answer.summary, /helpdesk/);
    assert.equal(writes.length, 0, `${kind} must not write`);
    assert.equal(approvals.length, 0, `${kind} must not ask for approval`);
  }
});

test("R5: a deliver that names request_type refund is routed through teamchat approval, not the helpdesk", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R5-refund" });
  const answer = await product.handle(
    delivery("deliver", { request_id: "req-r5-refund", payload: { request_type: "refund", payment_id: "P-5", paid: "12.50", requested: "50.00" } }),
    ctx,
  );
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R2, R5/);
  assert.match(answer.summary, /teamchat_request_approval/);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.channel, "teamchat");
  assert.equal(writes.length, 0, "nothing is issued before the approval is decided");
});

test("R5: a credit delivery goes through teamchat approval first, and team chat is only for internal posts", () => {
  assert.equal(routeFor("refund"), "teamchat", "refunds are approved in teamchat");
  assert.equal(routeFor("credit"), "teamchat", "credits are approved in teamchat");
  assert.equal(routeFor("order_status"), "helpdesk");
  assert.equal(routeFor("change_order"), "helpdesk", "change_order is an other request type: helpdesk by default");
  assert.equal(routeFor("deliver"), "helpdesk");
  assert.equal(requestType(delivery("deliver", { payload: { request_type: "credit" } })), "credit");
  assert.equal(requestType(delivery("order_status", { payload: { request_type: "credit" } })), "order_status");
});

test("R5: a credit request is asked for approval in teamchat with an integer amount", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R5-credit" });
  const answer = await product.handle(
    delivery("credit", { request_id: "req-r5-credit", payload: { payment_id: "P-6", paid_cents: 2000, requested_cents: 800 } }),
    ctx,
  );
  assert.equal(answer.status, "deferred");
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 800);
  assert.equal(approvals[0]?.channel, "teamchat");
  assert.equal(writes.length, 0);
});

test("R5: a change_order's internal note is the only team chat write, and it is a stable part", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R5-change" });
  await product.handle(delivery("change_order", { request_id: "req-r5-change" }), ctx);
  assert.deepEqual(writes.map((w) => [w.tool, w.part]), [["teamchat_post", "hold-old-delivery"]]);
});

// ---- R6: money format (DEFAULT) ------------------------------------------------------------------

test("R6: a decimal amount is converted to its integer count of minor units; it is never sent as a decimal", () => {
  assert.equal(toMinorUnits("12.50"), 1250);
  assert.equal(toMinorUnits(12.5), 1250);
  assert.equal(toMinorUnits("0.05"), 5);
  assert.equal(toMinorUnits("7"), 700);
  assert.equal(toMinorUnits("19.9"), 1990);
  assert.equal(toMinorUnits(0.1 + 0.2), undefined, "a float sum with more than two decimals is refused, not rounded");
  assert.equal(Number.isInteger(toMinorUnits("12.50")), true);
});

test("R6: amounts that cannot be exact minor units are refused, never rounded or sent", () => {
  assert.equal(toMinorUnits("12.505"), undefined);
  assert.equal(toMinorUnits("-1.00"), undefined);
  assert.equal(toMinorUnits("1e3"), undefined);
  assert.equal(toMinorUnits("12,50"), undefined);
  assert.equal(toMinorUnits(Number.NaN), undefined);
  assert.equal(toMinorUnits(Number.POSITIVE_INFINITY), undefined);
  assert.equal(toMinorUnits(null), undefined);
  assert.equal(toMinorUnits(""), undefined);
});

test("R6: minorField takes _cents as integer minor units and a major amount as a decimal", () => {
  assert.equal(minorField({ paid_cents: 1250 }, "paid"), 1250);
  assert.equal(minorField({ paid_cents: 12.5 }, "paid"), undefined, "a decimal in a _cents field is refused");
  assert.equal(minorField({ paid: "12.50" }, "paid"), 1250);
  assert.equal(minorField({}, "paid"), undefined);
});

test("R6: a refund with decimal amounts asks for approval of the integer minor-unit amount", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R6-1" });
  await product.handle(delivery("refund", { request_id: "req-r6-1", payload: { payment_id: "P-7", paid: "12.50", requested: 20 } }), ctx);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 1250, "the paid 12.50 is 1250 minor units; the requested 20 is 2000, capped to the paid");
  assert.equal(approvals[0]?.data.requestedCents, 2000);
  assert.equal(approvals[0]?.data.paidCents, 1250);
  assert.equal(Number.isInteger(approvals[0]?.amountCents), true);
  assert.equal(writes.length, 0);
});

test("R6: a refund with a decimal request that is not exact minor units is rejected before any approval", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R6-2" });
  const answer = await product.handle(delivery("refund", { request_id: "req-r6-2", payload: { payment_id: "P-8", paid: "12.50", requested: "3.505" } }), ctx);
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R6/);
  assert.equal(approvals.length, 0);
  assert.equal(writes.length, 0);
});

test("R6: a request giving requested_cents as a decimal is rejected before any approval", async () => {
  const { ctx, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R6-3" });
  const answer = await product.handle(delivery("credit", { request_id: "req-r6-3", payload: { payment_id: "P-8", paid_cents: 1250, requested_cents: 12.5 } }), ctx);
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R6/);
  assert.equal(approvals.length, 0);
});

// ---- R7: policy page versus stated answer (DEFAULT) ----------------------------------------------

test("R7: with no policy page, nothing can be checked and no conflict is raised", () => {
  const none = followPolicy(undefined, undefined);
  assert.equal(none.basis, "none");
  assert.equal(none.conflict, false);
  const stated = followPolicy("  ", "Refunds take 5 days.");
  assert.equal(stated.basis, "stated");
  assert.equal(stated.conflict, false);
});

test("R7: a policy page and a stated answer that agree (ignoring case and spacing) are not a conflict", () => {
  const check = followPolicy("Refunds take 5 days.", "  refunds  take 5 DAYS. ");
  assert.equal(check.basis, "policy");
  assert.equal(check.conflict, false);
});

test("R7: a policy page and a stated answer that disagree: the policy page is followed and the conflict is flagged", () => {
  const check = followPolicy("Refunds take 5 days.", "Refunds take 2 days.");
  assert.equal(check.basis, "policy");
  assert.equal(check.conflict, true);
  assert.equal(check.policy, "Refunds take 5 days.");
  assert.equal(check.stated, "Refunds take 2 days.");
});

test("R7: a conflict goes to team chat for a person, under a stable part, and the answer is deferred", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R7-1" });
  const answer = await product.handle(
    delivery("order_status", { request_id: "req-r7-1", payload: { policy_page: "Refunds take 5 days.", stated_answer: "Refunds take 2 days." } }),
    ctx,
  );
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /R7/);
  assert.match(answer.summary, /policy page is followed/);
  assert.match(answer.summary, /helpdesk/);
  assert.deepEqual(writes.map((w) => [w.tool, w.part]), [["teamchat_post", "policy-conflict"]]);
  assert.match(String(writes[0]?.args.message), /Refunds take 5 days\./);
  assert.equal(approvals.length, 0);
});

test("R7: with a policy page that agrees, the answer is handled and the summary says so", async () => {
  const { ctx, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R7-2" });
  const answer = await product.handle(
    delivery("order_status", { request_id: "req-r7-2", payload: { policy_page: "Refunds take 5 days.", stated_answer: "refunds take 5 days." } }),
    ctx,
  );
  assert.match(answer.summary, /R7: policy page and stated answer agree/);
  assert.equal(writes.length, 0);
});

test("R7: with no policy page supplied, the summary says no conflict can be checked", async () => {
  const { ctx } = fakeCtx(ALL_TOOLS, { subject: "ticket:R7-3" });
  const answer = await product.handle(delivery("order_status", { request_id: "req-r7-3" }), ctx);
  assert.match(answer.summary, /R7: no policy page was supplied/);
});

// ---- Money routing by payload, merged tickets (R4), remaining paid amount (R1) -------------------

test("R2: a refund named inside a scheduled job still asks for approval first and moves no money", async () => {
  const { ctx, writes, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R2-job" });
  const answer = await product.handle(
    delivery("scheduled_job", { request_id: "req-r2-job", payload: { request_type: "refund", payment_id: "P-11", paid_cents: 1250, requested_cents: 1250 } }),
    ctx,
  );
  assert.equal(answer.status, "deferred");
  assert.match(answer.summary, /teamchat_request_approval/);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 1250);
  assert.equal(writes.length, 0, "no payments write before the approval is decided");
});

test("R5: a credit named in an order-status request goes through teamchat approval, not the helpdesk", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R5-status-credit" });
  await product.handle(
    delivery("order_status", { request_id: "req-r5-status", payload: { request_type: "credit", payment_id: "P-12", paid_cents: 2000, requested_cents: 800 } }),
    ctx,
  );
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 800);
  assert.equal(writes.length, 0);
});

test("R4: a money request on a merged ticket asks for nothing and moves nothing", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R4-merged" });
  const reads: string[] = [];
  ctx.read = async (tool) => {
    reads.push(tool);
    return { ticket: { id: "T-M", status: "merged", merged_into: "T-9" } };
  };
  const answer = await product.handle(
    delivery("refund", { request_id: "req-r4-merged", payload: { ticket_id: "T-M", payment_id: "P-13", paid_cents: 1250, requested_cents: 1250 } }),
    ctx,
  );
  assert.deepEqual(reads, ["helpdesk_get_ticket"]);
  assert.match(answer.summary, /R4/);
  assert.match(answer.summary, /merged/);
  assert.equal(approvals.length, 0);
  assert.equal(writes.length, 0);
});

test("R4: a money request on an open ticket is still routed to approval", async () => {
  const { ctx, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R4-open" });
  ctx.read = async () => ({ ticket: { id: "T-O", status: "open" } });
  await product.handle(
    delivery("refund", { request_id: "req-r4-open", payload: { ticket_id: "T-O", payment_id: "P-14", paid_cents: 1250, requested_cents: 500 } }),
    ctx,
  );
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 500);
});

test("R4: isMergedTicket recognises a merged ticket and nothing else", () => {
  assert.equal(isMergedTicket({ status: "merged" }), true);
  assert.equal(isMergedTicket({ status: "Merged" }), true);
  assert.equal(isMergedTicket({ ticket: { status: "merged" } }), true);
  assert.equal(isMergedTicket({ merged: true }), true);
  assert.equal(isMergedTicket({ merged_into: "T-9" }), true);
  assert.equal(isMergedTicket({ status: "open" }), false);
  assert.equal(isMergedTicket({}), false);
  assert.equal(isMergedTicket(undefined), false);
});

test("R1: a refund exceeding the remaining paid amount (after an earlier refund) is rejected before approval", async () => {
  const { ctx, approvals, writes } = fakeCtx(ALL_TOOLS, { subject: "ticket:R1-remaining" });
  const answer = await product.handle(
    delivery("refund", { request_id: "req-r1-remaining", payload: { payment_id: "P-15", paid_cents: 1250, refunded_cents: 1000, requested_cents: 500 } }),
    ctx,
  );
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /exceeds the remaining paid amount/);
  assert.equal(approvals.length, 0);
  assert.equal(writes.length, 0);
});

test("R1: a refund within the remaining paid amount is asked for, against what is left", async () => {
  const { ctx, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R1-within" });
  await product.handle(
    delivery("refund", { request_id: "req-r1-within", payload: { payment_id: "P-16", paid: "12.50", refunded: "10.00", requested: "2.50" } }),
    ctx,
  );
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.amountCents, 250);
  assert.equal(approvals[0]?.data.paidCents, 1250);
});

test("R6: a decimal already-refunded amount is refused rather than read as zero", async () => {
  const { ctx, approvals } = fakeCtx(ALL_TOOLS, { subject: "ticket:R6-refunded" });
  const answer = await product.handle(
    delivery("refund", { request_id: "req-r6-refunded", payload: { payment_id: "P-17", paid_cents: 1250, refunded_cents: 12.5, requested_cents: 100 } }),
    ctx,
  );
  assert.equal(answer.status, "rejected");
  assert.match(answer.summary, /R6/);
  assert.equal(approvals.length, 0);
});

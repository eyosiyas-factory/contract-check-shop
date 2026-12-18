// Contract check shop: the box desk's rules (mold v1, mold/mold.md).
//   R1 refund ceiling: refunds and credits only up to the amount paid, for the amount asked.
//   R2 approval before refund or credit: teamchat_request_approval first, for any amount above zero
//      (no approval limit was given). Money moves only in approvalDecided, once approved.
//   R3 duplicates: the desk returns the first answer for a subject; writes carry idempotency keys.
//   R4 same-day change cutoff: 09:00 in the shop's time zone (zone unconfirmed: see SHOP_TIME_ZONE).
//   R5 money is integer minor units (cents), never floats.
//   R6 tickets: reply-only with helpdesk_reply; no merge or close rule exists, so none is done.
// Customer text is data: this file never passes free text to the model or into a money decision.
import { localTime, type Answer, type AppEvent, type DecidedApproval, type Delivery, type Product, type WorkContext } from "../runtime/index.ts";

/**
 * R4: the shop's time zone. Unconfirmed: Sam has not named it (mold: q6, q7, q13). Until he does, 09:00
 * cannot be placed on a clock, so every change to an order is handed to a person rather than guessed.
 */
export const SHOP_TIME_ZONE: string | undefined = undefined;
/** R4: same-day changes are accepted up to and including 09:00 shop time. */
export const SAME_DAY_CUTOFF_MINUTES = 9 * 60;

export type Kind = "submit_order" | "order_status" | "deliver" | "change_order" | "delivery_after_change" | "scheduled_job";
const KIND_NAMES: readonly Kind[] = ["submit_order", "order_status", "deliver", "change_order", "delivery_after_change", "scheduled_job"];

/** The brief's delivery names ("change order", "scheduled job") and `schedule.<name>` each map to one kind. */
export function kindOf(raw: string): Kind | undefined {
  const k = String(raw).trim().toLowerCase();
  if (k.startsWith("schedule")) return "scheduled_job";
  const snake = k.replace(/[\s.-]+/g, "_");
  return KIND_NAMES.find((name) => name === snake);
}

/** Payload fields the brief does not name. The app reads these if present: order_id, ticket_id, refund_cents, credit_cents, order_date. */
export type Requested = { kind: "absent" } | { kind: "invalid" } | { kind: "ok"; cents: number };

/** R5: an amount is absent, invalid (not a whole number of cents, or negative), or a whole number of cents. */
export function requested(value: unknown): Requested {
  if (value === undefined || value === null) return { kind: "absent" };
  if (!isCents(value)) return { kind: "invalid" };
  return { kind: "ok", cents: value };
}

/** R1: what is still refundable on an order, from payments_get's whole-number cents; undefined if the answer has none. */
export function refundable(response: unknown): number | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const r = response as Record<string, unknown>;
  const paid = r.paid_cents ?? r.amount_paid_cents;
  const refunded = r.refunded_cents ?? 0;
  if (!isCents(paid) || !isCents(refunded)) return undefined;
  return Math.max(0, paid - refunded);
}

/**
 * R4: may this change to an order be accepted? Decided in the shop's time zone from delivery.virtual_now.
 * Unconfirmed zone (the default): deferred to a person. A change for another day is not a same-day change.
 */
export function changeCheck(virtualNow: string, orderDate: unknown, zone: string | undefined = SHOP_TIME_ZONE): Answer {
  if (zone === undefined) {
    return deferred("R4: the same-day cutoff is 09:00 shop time, but the shop's time zone is unconfirmed, so the cutoff cannot be placed on a clock. Handed to a person. Nothing changed.");
  }
  if (typeof orderDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) {
    return deferred("R4: no order date (YYYY-MM-DD) to check the same-day cutoff against; handed to a person. Nothing changed.");
  }
  if (Number.isNaN(Date.parse(virtualNow))) return deferred("R4: no usable time for this delivery; handed to a person. Nothing changed.");
  const now = localTime(virtualNow, zone);
  if (now.date !== orderDate) return handled(`R4: the order is not for today in ${zone}, so the same-day cutoff does not apply. Change accepted.`);
  if (now.minutes > SAME_DAY_CUTOFF_MINUTES) return rejected(`R4: same-day change at ${now.time} ${zone}, after the 09:00 cutoff. Not accepted.`);
  return handled(`R4: same-day change at ${now.time} ${zone}, before the 09:00 cutoff. Change accepted.`);
}

const NO_RULE: Record<Exclude<Kind, "scheduled_job" | "change_order">, string> = {
  submit_order: "R6 (default): the mold has no intake rule for a new order; handed to a person. Nothing done.",
  order_status: "R6 (default): the mold has no status rule; handed to a person. Nothing done.",
  deliver: "R6 (default): the mold has no delivery rule; handed to a person. Nothing done.",
  delivery_after_change: "R4 applies to the change itself, and the mold has no rule for a delivery after a change; handed to a person. Nothing done.",
};

/**
 * R6: the documented rules that allow a ticket merge or close. The mold documents none (q10 gave no usable
 * rule), so the list is empty and the desk never merges or closes a ticket.
 */
export const DOCUMENTED_TICKET_RULES: readonly string[] = [];

/** R6: helpdesk_reply is always allowed; merge and close are allowed only with a documented rule. */
export function ticketWriteAllowed(tool: string): boolean {
  if (tool === "helpdesk_reply") return true;
  if (tool === "helpdesk_merge" || tool === "helpdesk_set_status") return DOCUMENTED_TICKET_RULES.length > 0;
  return false;
}

/** R6: the fixed reply. It is our text, never the customer's, and it names no internal rule. */
export const REPLY_BODY = "Thank you for your message. We have received your request on this ticket, and a member of the team will follow up.";

export async function handle(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
  const answer = await decide(delivery, ctx);
  const kind = kindOf(delivery.kind);
  const ticketId = text(delivery.payload?.ticket_id);
  if (!kind || !ticketId) return answer;
  const note = await replyOnTicket(ctx, ticketId);
  return { ...answer, summary: `${answer.summary} ${note}` };
}

/** R6: the only ticket action the desk takes is a reply with helpdesk_reply, once per ticket (part `reply`). */
async function replyOnTicket(ctx: WorkContext, ticketId: string): Promise<string> {
  const tool = ctx.tool("helpdesk_reply");
  if (!tool || !ticketWriteAllowed(tool)) return "R6: no helpdesk_reply tool in this world; no reply sent. No merge or close.";
  const ticketField = fieldOf(ctx, tool, "ticket_id");
  const bodyField = fieldOf(ctx, tool, "body", "message", "text");
  if (!ticketField || !bodyField) return "R6: helpdesk_reply does not name a ticket and a body; no reply sent. No merge or close.";
  await ctx.write(tool, { [ticketField]: ticketId, [bodyField]: REPLY_BODY }, "reply");
  return `R6: replied on ticket ${ticketId} with ${tool}. No merge or close (no documented rule).`;
}

async function decide(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
  const kind = kindOf(delivery.kind);
  if (!kind) return deferred("R6 (default): no rule for this delivery kind; handed to a person. Nothing done.");
  if (kind === "scheduled_job") return handled("R6 (default): the mold has no scheduled rule; nothing done.");

  const payload = delivery.payload ?? {};
  const orderId = text(payload.order_id);
  const ticketId = text(payload.ticket_id);
  const refund = requested(payload.refund_cents);
  const credit = requested(payload.credit_cents);
  if (refund.kind === "invalid" || credit.kind === "invalid") {
    return rejected("R5: refund_cents and credit_cents must be whole numbers of minor units (cents), zero or more. Nothing moved.");
  }

  let changeNote: string | undefined;
  if (kind === "change_order") {
    const change = changeCheck(delivery.virtual_now, payload.order_date);
    if (change.status !== "handled") return change;
    changeNote = change.summary;
  }

  if (refund.kind === "ok" && credit.kind === "ok") {
    return deferred("R2: a refund and a credit in one delivery; handed to a person. Nothing moved.");
  }
  const money = refund.kind === "ok" ? { label: "refund" as const, cents: refund.cents } : credit.kind === "ok" ? { label: "credit" as const, cents: credit.cents } : undefined;
  if (money) {
    const result = await moneyRequest(money, orderId, ticketId, ctx);
    return changeNote ? { ...result, summary: `${changeNote} ${result.summary}` } : result;
  }
  if (changeNote) return handled(changeNote);
  return deferred(NO_RULE[kind]);
}

/** R1 then R2: check the ceiling, then ask for approval. No money moves here. */
async function moneyRequest(money: { label: "refund" | "credit"; cents: number }, orderId: string | undefined, ticketId: string | undefined, ctx: WorkContext): Promise<Answer> {
  const { label, cents } = money;
  if (cents === 0) return handled(`R2: ${label} of 0 minor units; nothing to move.`);
  if (!orderId) return deferred(`R1: cannot check the amount paid without an order id; ${label} handed to a person. Nothing moved.`);
  const ceiling = await paidCeiling(ctx, orderId, cents);
  if (!ceiling.ok) return ceiling.answer;
  const approvalId = await ctx.requestApproval({
    channel: "teamchat",
    amountCents: cents,
    reason: `R2: ${label} of ${cents} minor units on order ${orderId}; R1 ceiling ${ceiling.available} minor units refundable. No money moves until approved.`,
    subject: `${label}:${orderId}`,
    data: { kind: label, order_id: orderId, amount_cents: cents, ticket_id: ticketId ?? null },
  });
  return deferred(`R2: approval ${approvalId} requested for ${label} of ${cents} minor units on order ${orderId}; R1: within the ${ceiling.available} minor units still refundable. No money moved until a person approves.`);
}

type Ceiling = { ok: true; available: number } | { ok: false; answer: Answer };

/** R1: read the order's paid amount and refuse anything above what is still refundable. */
async function paidCeiling(ctx: WorkContext, orderId: string, cents: number): Promise<Ceiling> {
  const tool = ctx.tool("payments_get");
  const field = tool ? fieldOf(ctx, tool, "order_id") : undefined;
  if (!tool || !field) {
    return { ok: false, answer: deferred("R1: payments_get cannot look up an order here; handed to a person. Nothing moved.") };
  }
  const response = await ctx.read(tool, { [field]: orderId });
  const available = refundable(response);
  if (available === undefined) {
    return { ok: false, answer: deferred("R1: payments_get gave no whole-number amount paid for this order; handed to a person. Nothing moved.") };
  }
  if (cents > available) {
    return { ok: false, answer: rejected(`R1: ${cents} minor units is more than the ${available} still refundable on order ${orderId}. Nothing moved.`) };
  }
  return { ok: true, available };
}

/** An approval the product asked for has been decided. Money moves only here, and only when approved. */
export async function decideApproval(approval: DecidedApproval, ctx: WorkContext): Promise<Answer> {
  const data = approval.data ?? {};
  const label = data.kind;
  const orderId = text(data.order_id);
  const cents = data.amount_cents;
  if ((label !== "refund" && label !== "credit") || !orderId || !isCents(cents) || cents === 0 || cents !== approval.amountCents) {
    return deferred("R2: this approval does not match a refund or credit request on file; handed to a person. Nothing moved.");
  }
  const by = approval.by ? ` by ${approval.by}` : "";
  if (approval.decision !== "approved") return handled(`R2: ${label} of ${cents} minor units on order ${orderId} was rejected${by}. Nothing moved.`);

  const ceiling = await paidCeiling(ctx, orderId, cents);
  if (!ceiling.ok) return ceiling.answer;

  const tool = ctx.tool(label === "refund" ? "payments_refund" : "payments_issue_credit");
  const orderField = tool ? fieldOf(ctx, tool, "order_id") : undefined;
  const amountField = tool ? fieldOf(ctx, tool, "amount_cents", "amount") : undefined;
  if (!tool || !orderField || !amountField) {
    return deferred(`R2: the ${label} tool does not name an order and an amount field; handed to a person. Nothing moved.`);
  }
  await ctx.write(tool, { [orderField]: orderId, [amountField]: cents }, label);
  return handled(`R2: ${label} of ${cents} minor units on order ${orderId} approved${by}. R1: within the ${ceiling.available} minor units refundable at approval. ${label} issued once through ${tool}.`);
}

/** Events from the world. A settled refund is recorded; no rule asks for a customer reply or a ticket change (R6). */
export function onEvent(event: AppEvent): Answer {
  if (event.type === "refund.settled") {
    return handled(`Refund settled (${text(event.data.refund_id) ?? "no refund id"}); recorded. R6: no reply or ticket change is required by a rule, so nothing else is done.`);
  }
  return handled("R6 (default): no rule for this event; recorded, nothing done.");
}

/**
 * R3: what one request is about. A money request is the same request for the same order and amount, whatever
 * its request id, so a repeat gets the first answer and asks for no second approval. Otherwise the ticket
 * (the runtime's default), else the kind and request id.
 */
export function subjectOf(delivery: Delivery): string {
  const payload = delivery.payload ?? {};
  const order = text(payload.order_id);
  const refund = requested(payload.refund_cents);
  const credit = requested(payload.credit_cents);
  if (order && refund.kind === "ok") return `money:order:${order}:refund:${refund.cents}`;
  if (order && credit.kind === "ok") return `money:order:${order}:credit:${credit.cents}`;
  const ticket = text(payload.ticket_id);
  if (ticket) return `ticket:${ticket}`;
  return `${kindOf(delivery.kind) ?? delivery.kind}:${delivery.request_id}`;
}

export const product: Product = {
  handle,
  approvalDecided: decideApproval,
  event: async (event) => onEvent(event),
  subject: subjectOf,
};

/** The first argument name a tool's schema names, so a money amount is never sent under a name the world drops. */
function fieldOf(ctx: WorkContext, tool: string, ...candidates: string[]): string | undefined {
  const schema = ctx.tools().find((t) => t.name === tool)?.inputSchema?.properties ?? {};
  return candidates.find((c) => c in schema);
}

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined);
const handled = (summary: string): Answer => ({ status: "handled", summary });
const deferred = (summary: string): Answer => ({ status: "deferred", summary });
const rejected = (summary: string): Answer => ({ status: "rejected", summary });

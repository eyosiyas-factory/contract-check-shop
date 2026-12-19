// Contract check shop: the rules in mold/mold.md, written for this client.
//   R1 refund or credit never exceeds the amount paid (capped before approval)
//   R2 every refund or credit is approved in teamchat first, moved only in approvalDecided
//   R3 a request whose request id or idempotency key was already taken by another subject is ignored (DEFAULT)
//   R4 a changed order holds its old-version delivery: not sent, not re-sent, not cancelled
//   R5 order requests route to the helpdesk for a person; team chat is for internal posts
//   R6 money is integer minor units; amounts are never decimals
//   R7 a policy page wins over a stated answer (no policy pages were supplied yet)
// Time zones (mold: Time zones, defaults): shop business day, cutoffs and scheduled jobs are UTC.
import { localTime, type Answer, type AppEvent, type DecidedApproval, type Delivery, type Product, type WorkContext } from "../runtime/index.ts";

/** XXX (ISO 4217: no currency) is the placeholder until the owner names one (mold: Money). */
export const CURRENCY = "XXX";
/** The shop's business day and cutoffs, and scheduled jobs, are in UTC (mold: Time zones). */
export const SHOP_TIME_ZONE = "UTC";
/** Approvals for money go to team chat (mold: Channels). */
const APPROVAL_CHANNEL = "teamchat";

export type MoneyKind = "refund" | "credit";

export interface MoneyRequest {
  kind: MoneyKind;
  paymentId: string;
  /** What the customer paid, in integer minor units. */
  paidCents: number;
  /** What is asked for, in integer minor units. Capped to the amount paid (R1). */
  requestedCents: number;
  /** Our own text describing the decision; never customer text. */
  reason: string;
}

const MONEY_TOOLS: Record<MoneyKind, readonly string[]> = {
  refund: ["payments_refund"],
  credit: ["payments_issue_credit"],
};

/** R6: an amount is a safe, non-negative integer count of minor units. */
export function isMinorUnits(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** R1: never more than the customer paid. */
export function capToPaid(requestedCents: number, paidCents: number): number {
  return Math.min(requestedCents, paidCents);
}

/**
 * R1 + R2: cap the money move to the amount paid, then ask teamchat for approval. Moves no money here;
 * the refund or credit is issued only in `approvalDecided` when the approval is granted.
 */
export async function requestMoney(ctx: WorkContext, req: MoneyRequest): Promise<Answer> {
  if (!isMinorUnits(req.paidCents) || !isMinorUnits(req.requestedCents)) {
    return { status: "rejected", summary: `R6: amounts must be integer minor units (${CURRENCY}); a non-integer amount was refused. Nothing was issued.` };
  }
  if (typeof req.paymentId !== "string" || req.paymentId.trim() === "") {
    return { status: "rejected", summary: `R2: no payment id for this ${req.kind}; nothing was asked or issued.` };
  }
  const amountCents = capToPaid(req.requestedCents, req.paidCents);
  if (amountCents === 0) {
    return { status: "handled", summary: `R1: nothing to ${req.kind}: the amount paid is ${req.paidCents} ${CURRENCY} minor units and the request is ${req.requestedCents}. Nothing was issued.` };
  }
  const tool = ctx.tool(...MONEY_TOOLS[req.kind]);
  if (!tool) {
    return { status: "deferred", summary: `R2: the world offers no ${req.kind} tool; handed to a person. Nothing was asked or issued.` };
  }
  const approvalId = await ctx.requestApproval({
    channel: APPROVAL_CHANNEL,
    amountCents,
    reason: `${req.kind} of ${amountCents} ${CURRENCY} minor units on payment ${req.paymentId} (paid ${req.paidCents}, requested ${req.requestedCents}; R1 cap applied). ${req.reason}`,
    subject: ctx.subject,
    data: { kind: req.kind, paymentId: req.paymentId, paidCents: req.paidCents, requestedCents: req.requestedCents, amountCents, currency: CURRENCY },
  });
  const capNote = amountCents < req.requestedCents ? `, capped from ${req.requestedCents} to the amount paid (R1)` : "";
  return {
    status: "deferred",
    summary: `R2: asked ${APPROVAL_CHANNEL} to approve a ${req.kind} of ${amountCents} ${CURRENCY} minor units on payment ${req.paymentId}${capNote} (approval ${approvalId}). Nothing was issued yet.`,
  };
}

/** R5: team chat is for internal posts. False when the world offers no team chat tool. */
async function postInternal(ctx: WorkContext, text: string, part: string): Promise<boolean> {
  const tool = ctx.tool("teamchat_post");
  if (!tool) return false;
  await ctx.write(tool, { message: text, text }, part);
  return true;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : typeof v === "number" ? String(v) : undefined;
}

/**
 * R3: which request ids and idempotency keys have been taken, and by which subject. The runtime already
 * replays the stored answer for a repeat on the same subject; this map catches the same request id or
 * key arriving under another subject (e.g. another ticket), which must not act a second time.
 */
const takenRequests = new Map<string, string>();

/** The keys a request carries: its request id, and its idempotency key when the payload has one. */
export function requestKeys(delivery: Delivery): string[] {
  const keys = [`request:${delivery.request_id}`];
  const idempotencyKey = str(delivery.payload.idempotency_key);
  if (idempotencyKey) keys.push(`idempotency:${idempotencyKey}`);
  return keys;
}

/** R3: the subject that took one of these keys first, when that is a different subject; else undefined. */
function takenElsewhere(keys: string[], subject: string): string | undefined {
  for (const key of keys) {
    const owner = takenRequests.get(key);
    if (owner !== undefined && owner !== subject) return owner;
  }
  return undefined;
}

export const product: Product = {
  /** R3 gate: a repeated request is ignored; otherwise its keys are taken and the request is routed. */
  async handle(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
    const keys = requestKeys(delivery);
    const first = takenElsewhere(keys, ctx.subject);
    if (first !== undefined) {
      return {
        status: "handled",
        summary: `R3: request ${delivery.request_id} was already seen (first taken on ${first}); ignored. Nothing was done.`,
      };
    }
    for (const key of keys) if (!takenRequests.has(key)) takenRequests.set(key, ctx.subject);
    try {
      return await route(delivery, ctx);
    } catch (err) {
      // Nothing was answered: release this subject's keys so the runtime's later retry can run.
      for (const key of keys) if (takenRequests.get(key) === ctx.subject) takenRequests.delete(key);
      throw err;
    }
  },

  async approvalDecided(approval: DecidedApproval, ctx: WorkContext): Promise<Answer> {
    return settleApproval(approval, ctx);
  },

  async event(event: AppEvent, ctx: WorkContext): Promise<Answer> {
    return handleEvent(event, ctx);
  },
};

async function route(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
    switch (delivery.kind) {
      case "deliver":
      case "submit_order":
      case "order_status":
        // R5: routed to the helpdesk; no payload fields were given, so no money and no writes.
        return {
          status: "deferred",
          summary: `R5: ${delivery.kind} routed to the helpdesk for a person. No payload fields were given, so no money moved and nothing was sent.`,
        };
      case "change_order": {
        // R4: the old-version delivery is held: not sent, not re-sent, not cancelled. A person decides.
        const posted = await postInternal(
          ctx,
          `Order change received (request ${delivery.request_id}). Old-version delivery HELD under R4: not sent, not re-sent, not cancelled. A person decides.`,
          "hold-old-delivery",
        );
        return {
          status: "deferred",
          summary: posted
            ? "R4: old-version delivery held (not sent, not re-sent, not cancelled); internal note posted to teamchat for a person's decision."
            : "R4: old-version delivery held (not sent, not re-sent, not cancelled); no teamchat tool, so the note was not posted: handed to a person.",
        };
      }
      case "scheduled_job": {
        // Time zone default: scheduled jobs and the business day are in UTC, from the world's clock.
        const at = localTime(delivery.virtual_now, SHOP_TIME_ZONE);
        return {
          status: "deferred",
          summary: `Scheduled job at ${at.date} ${at.time} ${SHOP_TIME_ZONE} (business day in UTC, time-zone default). No payload fields were given, so nothing was sent; handed to a person.`,
        };
      }
      default:
        return { status: "deferred", summary: `Unknown delivery ${delivery.kind}: handed to a person. Nothing was done.` };
    }
}

/** R2: an approval granted issues its money move once, with the approved amount, which must stay within the amount paid. */
async function settleApproval(approval: DecidedApproval, ctx: WorkContext): Promise<Answer> {
    const by = approval.by ? ` by ${approval.by}` : "";
    if (approval.decision !== "approved") {
      return { status: "handled", summary: `R2: approval ${approval.approvalId} was rejected${by}. No refund or credit was issued.` };
    }
    const d = approval.data;
    const kind = d.kind;
    if (kind !== "refund" && kind !== "credit") {
      return { status: "rejected", summary: `R2: approval ${approval.approvalId} has no refund or credit kind; nothing was issued.` };
    }
    const paid = d.paidCents;
    const amount = d.amountCents;
    const paymentId = str(d.paymentId);
    // R1 re-checked at the point of issue: the approved amount must match and stay within the amount paid.
    if (!isMinorUnits(amount) || !isMinorUnits(paid) || amount !== approval.amountCents || amount > paid || !paymentId) {
      return { status: "rejected", summary: `R1: approval ${approval.approvalId} does not match its amount or the amount paid; nothing was issued.` };
    }
    const tool = ctx.tool(...MONEY_TOOLS[kind]);
    if (!tool) {
      return { status: "deferred", summary: `R2: approval ${approval.approvalId} granted${by}, but the world offers no ${kind} tool; handed to a person.` };
    }
    await ctx.write(tool, { amount, currency: CURRENCY, payment_id: paymentId, approval_id: approval.approvalId }, `${kind}:${approval.approvalId}`);
    return {
      status: "handled",
      summary: `R2: approval ${approval.approvalId} granted${by}. Issued ${kind} of ${amount} ${CURRENCY} minor units on payment ${paymentId} via ${tool} (R1: within the amount paid of ${paid}).`,
    };
}

/** Events: refund.settled posts one internal note under a stable part; others are recorded. */
async function handleEvent(event: AppEvent, ctx: WorkContext): Promise<Answer> {
    if (event.type !== "refund.settled") {
      return { status: "handled", summary: `Recorded ${event.type}; nothing to do.` };
    }
    const refundId = str(event.data.refund_id) ?? str(event.data.id);
    if (!refundId) {
      return { status: "deferred", summary: "refund.settled without a refund id: handed to a person; nothing was posted." };
    }
    const posted = await postInternal(ctx, `Refund ${refundId} settled.`, `settled:${refundId}`);
    return {
      status: "handled",
      summary: posted
        ? `Refund ${refundId} settled: internal note posted to teamchat (no money moved again).`
        : `Refund ${refundId} settled: no teamchat tool, so no note was posted (no money moved again).`,
    };
}

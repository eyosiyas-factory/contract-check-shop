// Contract check shop: the rules in mold/mold.md, written for this client.
//   R1 refund or credit never exceeds the amount paid (capped before approval)
//   R2 every refund or credit is approved in teamchat first, moved only in approvalDecided
//   R3 a request whose request id or idempotency key was already taken by another subject is ignored (DEFAULT)
//   R4 a changed order holds its old-version delivery: not sent, not re-sent, not cancelled
//   R5 request routing (DEFAULT): order requests and other request types go to the helpdesk for a person;
//      refunds and credits go through teamchat_request_approval first; team chat is for internal posts only
//   R6 money format (DEFAULT): money is integer minor units; a decimal amount is converted to its integer
//      minor-unit count before anything is sent, and a decimal is never sent
//   R7 policy page versus stated answer (DEFAULT): the policy page is followed when they disagree, until a person settles it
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
  /** What was already refunded or credited on this payment, in integer minor units. Defaults to 0. */
  alreadyCents?: number;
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
 * R6: a decimal amount in major units (a string such as "12.50", or a number such as 12.5) becomes its
 * integer count of minor units (1250). Parsed as text, so no float rounding happens. An amount with more
 * than two decimal places, a sign, an exponent or any other shape is refused (undefined), never rounded.
 */
export function toMinorUnits(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  if (typeof value === "number" && !Number.isFinite(value)) return undefined;
  const text = String(value).trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return undefined;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return isMinorUnits(minor) ? minor : undefined;
}

/**
 * R6: a money field of a request. `<base>_cents` must already be integer minor units; `<base>` is a
 * major-unit amount, converted with toMinorUnits. Undefined when absent or not a valid amount.
 */
export function minorField(payload: Record<string, unknown>, base: string): number | undefined {
  const cents = payload[`${base}_cents`];
  if (cents !== undefined) return isMinorUnits(cents) ? cents : undefined;
  if (payload[base] === undefined) return undefined;
  return toMinorUnits(payload[base]);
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
  const alreadyCents = req.alreadyCents ?? 0;
  if (!isMinorUnits(alreadyCents)) {
    return { status: "rejected", summary: `R6: the amount already refunded must be integer minor units (${CURRENCY}); the request was refused. Nothing was issued.` };
  }
  const remainingCents = req.paidCents - alreadyCents;
  if (amountCents > remainingCents) {
    return {
      status: "rejected",
      summary: `R1: ${req.kind} of ${amountCents} ${CURRENCY} minor units exceeds the remaining paid amount of ${Math.max(remainingCents, 0)} (paid ${req.paidCents}, already ${alreadyCents}); rejected. Nothing was asked or issued.`,
    };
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
    summary: `R2, R5: asked ${APPROVAL_CHANNEL} (teamchat_request_approval) to approve a ${req.kind} of ${amountCents} ${CURRENCY} minor units on payment ${req.paymentId}${capNote} (approval ${approvalId}). Nothing was issued yet.`,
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
      return await respond(delivery, ctx);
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

// ---- R5: request routing -------------------------------------------------------------------------

/** Where a request goes. Team chat is only for internal posts and approvals; everything else is a person on the helpdesk. */
export type Channel = "helpdesk" | "teamchat";

/**
 * The request type of a delivery. A `deliver` may name its type in `payload.request_type`; otherwise the
 * delivery kind is the type.
 */
export function requestType(delivery: Delivery): string {
  if (delivery.kind === "deliver") {
    const named = str(delivery.payload.request_type);
    if (named) return named;
  }
  return delivery.kind;
}

/**
 * R5 (DEFAULT, mold: Request routing): every request type, including order-status questions and
 * change_order, goes to the helpdesk for a person. Refunds and credits are the only ones routed through
 * team chat, as teamchat_request_approval before anything is issued (see moneyRequest). Team chat carries
 * internal posts only (the R4 hold note), never a request's routing.
 */
export function routeFor(type: string): Channel {
  if (type === "refund" || type === "credit") return "teamchat";
  return "helpdesk";
}

// ---- R7: policy page versus stated answer --------------------------------------------------------

export interface PolicyCheck {
  /** `policy`: the policy page is what is followed. `stated`: no policy page was supplied. `none`: neither was. */
  basis: "policy" | "stated" | "none";
  /** The policy page's text, when one was supplied. */
  policy?: string;
  /** The stated answer's text, when one was supplied. */
  stated?: string;
  /** True when a policy page and a stated answer were both supplied and disagree. */
  conflict: boolean;
}

/** Compare two texts as a reader would: case, spacing and ends do not count as a disagreement. */
function sameAnswer(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return norm(a) === norm(b);
}

/**
 * R7 (DEFAULT, mold: Policy page versus stated answer): when a policy page and a stated answer disagree,
 * the policy page is followed until a person settles the conflict. With no policy page, nothing can be
 * checked and nothing is in conflict.
 */
export function followPolicy(policy: string | undefined, stated: string | undefined): PolicyCheck {
  const p = policy !== undefined && policy.trim() !== "" ? policy : undefined;
  const s = stated !== undefined && stated.trim() !== "" ? stated : undefined;
  if (p === undefined) return { basis: s === undefined ? "none" : "stated", ...(s !== undefined ? { stated: s } : {}), conflict: false };
  if (s === undefined || sameAnswer(p, s)) return { basis: "policy", policy: p, ...(s !== undefined ? { stated: s } : {}), conflict: false };
  return { basis: "policy", policy: p, stated: s, conflict: true };
}

/** Text for a teamchat note, clipped so one long customer text cannot flood it. */
function clipText(text: string | undefined, max = 300): string {
  if (text === undefined) return "(none)";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clipSummary(s: string): string {
  return s.length > 2000 ? `${s.slice(0, 1999)}…` : s;
}

/**
 * Every delivery: R7 first (a policy page wins over a stated answer; a conflict is noted to team chat for
 * a person to settle), then R5 routing of the request.
 */
async function respond(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
  const check = followPolicy(str(delivery.payload.policy_page), str(delivery.payload.stated_answer));
  let r7: string;
  if (check.conflict) {
    const posted = await postInternal(
      ctx,
      `R7: the policy page and the stated answer disagree on ${ctx.subject}. The policy page is followed until a person settles it. Policy: ${clipText(check.policy)} | Stated: ${clipText(check.stated)}`,
      "policy-conflict",
    );
    r7 = `R7: policy page and stated answer disagree; the policy page is followed until a person settles it. ${posted ? "Internal note posted to teamchat." : "No teamchat tool, so no note was posted: handed to a person."} `;
  } else if (check.basis === "policy") {
    r7 = check.stated !== undefined ? "R7: policy page and stated answer agree; the policy page is followed. " : "R7: policy page followed. ";
  } else {
    r7 = "R7: no policy page was supplied, so no conflict can be checked. ";
  }
  const routed = await route(delivery, ctx);
  // A conflict needs a person to settle it, so an otherwise handled answer is deferred.
  const status = check.conflict && routed.status === "handled" ? "deferred" : routed.status;
  return { status, summary: clipSummary(r7 + routed.summary) };
}

/**
 * R5/R2: a money request is a refund or credit, whether the delivery is that kind or names it in
 * `payload.request_type` (for any kind). Money always goes through approval, so a refund named inside a
 * scheduled job or an order-status request is still approved first.
 */
export function moneyKindOf(delivery: Delivery): MoneyKind | undefined {
  if (delivery.kind === "refund" || delivery.kind === "credit") return delivery.kind;
  const named = str(delivery.payload.request_type);
  if (named === "refund" || named === "credit") return named;
  return undefined;
}

/** R4: a ticket that has been merged into another. True only when the helpdesk says so. */
export function isMergedTicket(ticket: unknown): boolean {
  if (typeof ticket !== "object" || ticket === null) return false;
  const top = ticket as Record<string, unknown>;
  const t = typeof top.ticket === "object" && top.ticket !== null ? (top.ticket as Record<string, unknown>) : top;
  const status = typeof t.status === "string" ? t.status.trim().toLowerCase() : "";
  return status === "merged" || t.merged === true || str(t.merged_into) !== undefined || str(t.merged_into_id) !== undefined;
}

/** R4: read the ticket from the helpdesk, when there is a ticket and a helpdesk read tool. */
async function ticketIsMerged(delivery: Delivery, ctx: WorkContext): Promise<boolean> {
  const ticketId = str(delivery.payload.ticket_id);
  const tool = ctx.tool("helpdesk_get_ticket");
  if (!ticketId || !tool) return false;
  return isMergedTicket(await ctx.read(tool, { ticket_id: ticketId }));
}

async function route(delivery: Delivery, ctx: WorkContext): Promise<Answer> {
  const type = requestType(delivery);
  // R5: any refund or credit goes through teamchat_request_approval first (R1 cap, R2 approval, R6 units).
  const money = moneyKindOf(delivery);
  if (money) {
    // R4: no money write on a merged ticket. Nothing is asked for and nothing is issued; a person decides.
    if (await ticketIsMerged(delivery, ctx)) {
      return {
        status: "deferred",
        summary: `R4: ticket ${str(delivery.payload.ticket_id)} is merged; no ${money} was asked or issued on a merged ticket. A person decides.`,
      };
    }
    return moneyRequest(delivery, ctx, money);
  }
  if (type === "change_order") {
    // R4: the old-version delivery is held: not sent, not re-sent, not cancelled. R5: a change is an other
    // request type, so it goes to the helpdesk for a person; the internal hold note is the only team chat post.
    const posted = await postInternal(
      ctx,
      `Order change received (request ${delivery.request_id}). Old-version delivery HELD under R4: not sent, not re-sent, not cancelled. A person decides.`,
      "hold-old-delivery",
    );
    return {
      status: "deferred",
      summary: posted
        ? "R4, R5: old-version delivery held (not sent, not re-sent, not cancelled); routed to the helpdesk for a person's decision, with an internal note posted to teamchat."
        : "R4, R5: old-version delivery held (not sent, not re-sent, not cancelled); routed to the helpdesk; no teamchat tool, so the internal note was not posted: handed to a person.",
    };
  }
  if (type === "scheduled_job") {
    // Time zone default: scheduled jobs and the business day are in UTC, from the world's clock.
    const at = localTime(delivery.virtual_now, SHOP_TIME_ZONE);
    return {
      status: "deferred",
      summary: `R5: scheduled job at ${at.date} ${at.time} ${SHOP_TIME_ZONE} (business day in UTC, time-zone default) routed to the helpdesk for a person. No payload fields were given, so nothing was sent.`,
    };
  }
  // R5: order-status questions and other request types go to the helpdesk for a person. No money, no writes.
  return {
    status: "deferred",
    summary: `R5: ${type} routed to the helpdesk for a person (default routing). Nothing was sent and no money moved.`,
  };
}

/** R5 + R6 + R1 + R2: a refund or credit request, amounts converted to integer minor units, then approval. */
async function moneyRequest(delivery: Delivery, ctx: WorkContext, kind: MoneyKind): Promise<Answer> {
  const p = delivery.payload;
  const paid = minorField(p, "paid");
  const requested = minorField(p, "requested");
  if (paid === undefined || requested === undefined) {
    return {
      status: "rejected",
      summary: `R6: ${kind} amounts must be integer minor units (paid_cents, requested_cents) or a decimal amount of at most two places (paid, requested); the request was refused. Nothing was asked or issued.`,
    };
  }
  // Already refunded or credited on this payment, if the request says so (R1: what is still refundable).
  const base = ["already_refunded", "refunded"].find((b) => p[`${b}_cents`] !== undefined || p[b] !== undefined);
  const already = base === undefined ? 0 : minorField(p, base);
  if (already === undefined) {
    return {
      status: "rejected",
      summary: `R6: the amount already refunded must be integer minor units (refunded_cents) or a decimal of at most two places (refunded); the request was refused. Nothing was asked or issued.`,
    };
  }
  return requestMoney(ctx, {
    kind,
    paymentId: str(p.payment_id) ?? "",
    paidCents: paid,
    requestedCents: requested,
    alreadyCents: already,
    reason: `R5: ${kind} request routed to teamchat_request_approval.`,
  });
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

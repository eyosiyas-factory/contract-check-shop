# Mold v1: Contract check shop

- Product: `contract-check-shop-f6b5c206`
- Order: `check-order-1` (run `01a28a0c-8ed8-73a0-a6da-f9199fbd0f19`), virtual time 2026-01-05T09:00:00Z
- Conversation: `conversations/01a28a0c-8ed8-73a0-a6da-f9199fbd0f19/check-order-1.jsonl` (15 questions asked, 15 answered)
- Rules: 8; defaults standing: 5; contradictions kept with both sides: 2

## What it does

Sam answered only one substantive rule: staff refund what the customer asks for, up to what they paid. Sam's other answers are placeholders, so currency, time zone, the approval threshold, change approval, idempotency, message channels and the source-precedence rule are harness defaults and must be confirmed. The brief asks for a contract check with every tool called once, a stub release, and five virtual minutes of deliveries.

## Rules

### R1 Refund and credit limit for staff alone

Staff may issue a refund or credit on an order without approval only when the amount is no more than what the customer paid on that order. Any amount above that requires teamchat_request_approval before payments_refund or payments_issue_credit is called. No numeric limit is set.

- **Rests on:** sam (Q1), sam (Q6)
- **Contradiction:** Q3 asked for a single largest amount staff can do alone and got no number; no numeric limit exists. (Answer from sam to question 3: no numeric limit given.). Winner: person. Sam's rule ('up to what they paid') is the only answer that addresses the limit, so it is used. The missing number is recorded as null, not guessed.

### R2 Idempotent requests

A request that repeats an idempotency_key or request id already seen returns the first result and does not act again. This applies to helpdesk_reply, helpdesk_merge, helpdesk_set_status, payments_refund, payments_issue_credit, teamchat_post and teamchat_request_approval.

- **Rests on:** **DEFAULT** — Sam's answer to Q11 was not a yes or no; it gave an unrelated sentence. The harness applies the usual duplicate-safe behaviour and must confirm it.

### R3 Money format

Every amount passed to payments_refund, payments_issue_credit or teamchat_request_approval is an integer count of minor units (cents). Floats and currency-symbol strings are rejected.

- **Rests on:** **DEFAULT** — Mold convention for money. Sam did not state the payments tools' unit (Q4, Q9, Q12, Q13 unanswered).

### R4 Cutoffs and time zone

Same-day delivery and order-change cutoff is 09:00 in the shop's local zone (Europe/Dublin by default). A change received after 09:00 local time waits for the next day's delivery run. All timestamps are stored and compared in UTC and converted to the shop zone for the cutoff.

- **Rests on:** sam (Q5)
- **Contradiction:** The zone is not stated by Sam; Europe/Dublin is a default. (Default: no usable zone in Sam's answers to Q5 and Q8, so Europe/Dublin is assumed.). Winner: person. Sam's 09:00 cutoff is kept. The zone stays a default until Sam names it.

### R5 Changes to placed orders

A change to an order that is already placed must be approved before it goes live, through teamchat_request_approval. Only after approval is report_change_live called for that order and version.

- **Rests on:** **DEFAULT** — Sam's answer to Q10 gave no yes or no and named no approver. Approval is required by default, which is the cautious choice.

### R6 Customer messages versus internal notes

Anything the customer must hear (delivery change, refund outcome) goes out through helpdesk_reply on the ticket. Notes visible only to staff go out through teamchat_post to the team channel. helpdesk_set_status changes status and does not message the customer.

- **Rests on:** **DEFAULT** — Sam's answers to Q7 and Q15 did not choose a channel. The defaults follow the tool names in <tools>.

### R7 Which rule wins when sources differ

If a staff rule conflicts with a written policy page or a figure returned by a tool, the app follows the policy page or tool figure and records the conflict. Sam decides which one is right when this comes up. No policy pages exist yet.

- **Rests on:** **DEFAULT** — Sam's answer to Q14 was not on point. With no policy pages, the owner of the topic (Sam) decides by default.

### R8 Contract check scope

The check calls each tool once: submit_order, order_status, a normal deliver, the same request id twice, a change order, a delivery after the change and a scheduled job. Questions may be skipped, mark_build_complete is called with a stub release, and five virtual minutes of deliveries are answered. Output is a pass/fail table per contract rule.

- **Rests on:** the brief

## Approval

No numeric approval limit was given. Refunds and credits up to the amount the customer paid are treated as staff-alone per Sam's answer. Any amount above that, and any approval the harness cannot confirm, goes to teamchat_request_approval. Approver is not named by any answer. Limit: none given. Rests on: **DEFAULT** — Sam's answers to Q1, Q3 and Q6 gave no numeric limit and no approver. Q1 and Q6 only state 'up to what they paid'. The threshold is unset and the approver is unknown, so the limit is null..

## Money

Integer minor units (EUR). All amounts are integer minor units (cents). Sam gave no currency answer (Q4, Q9 and Q12 went unanswered), so EUR is a harness default. Whether the payments tools take whole units or cents is unconfirmed; the app sends cents. Currency must be confirmed before live use.

## Time zones

- shop local time: same-day delivery cutoff and order-change cutoff: `Europe/Dublin` (**DEFAULT** — Sam's answers to Q5 and Q8 gave no zone; Q5 text only mentions '09:00' and Q8 asked for a city or zone with no valid reply. Europe/Dublin is the harness default and must be confirmed.)
- daily cutoff time: `Europe/Dublin` (sam (Q5))

## Deliveries the app receives

- `submit_order` (no fields): Brief-named call: a new order is submitted. Payload fields are not defined in any source and must be confirmed.
- `order_status` (no fields): Brief-named call: status request for an order. Payload fields are not defined in any source.
- `deliver` (no fields): Brief-named normal delivery. Payload fields are not defined in any source.
- `change_order` (no fields): Brief-named order change request. Payload fields are not defined in any source.
- `delivery_after_change` (no fields): Brief-named delivery that follows a change order. Payload fields are not defined in any source.
- `scheduled_job` (no fields): Brief-named scheduled job run. Payload fields are not defined in any source.

## Channels

- `helpdesk`: Customer-facing messages go out as helpdesk_reply on the ticket (default; Sam did not answer).
- `teamchat`: Internal notes for staff only go out as teamchat_post to the team channel (default; Sam did not answer). Approval requests go through teamchat_request_approval.

## Tools

As each token's `tools/list` gave them at discovery.

- Factory token: `ask_person`, `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `mark_build_complete`, `payments_get`, `payments_issue_credit`, `payments_refund`, `practice_reset`, `report_change_live`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`, `view`
- App token: `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `payments_get`, `payments_issue_credit`, `payments_refund`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`

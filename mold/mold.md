# Mold v1: Contract check shop

- Product: `contract-check-shop-ad16031c`
- Order: `check-order-1` (run `01a28a1e-dacf-77e5-bcab-213d30d48533`), virtual time 2026-01-05T09:00:00Z
- Conversation: `conversations/01a28a1e-dacf-77e5-bcab-213d30d48533/check-order-1.jsonl` (17 questions asked, 17 answered)
- Rules: 6; defaults standing: 4; contradictions kept with both sides: 1

## What it does

Mold for a shop-order app, built from one shop-owner (Sam) whose answers are mostly non-answers. Only a refund-ceiling statement and a 09:00 cutoff value are usable. Currency, shop time zone, approval limit, approval scope, ticket handling and the amount format are unconfirmed and set by defaults. The brief names delivery kinds but gives no payload fields for any of them.

## Rules

### R1 Refund ceiling

A refund or credit may be issued only up to the amount the customer paid for the order, and only for the amount the customer asks for.

- **Rests on:** sam (Q1), sam (Q16)

### R2 Approval before refund

Refunds and credits go through teamchat_request_approval before payments_refund or payments_issue_credit is called, for any amount above zero, until the owner confirms otherwise.

- **Rests on:** **DEFAULT** — Sam's answers to q2, q8 and q11 gave no yes/no and no amounts. Requiring approval is the safe default, so no money moves without sign-off.

### R3 Duplicate requests

If the same request arrives twice, the app does not repeat the money movement. It returns the result of the first request, using the idempotency_key on payments_refund, payments_issue_credit, helpdesk_reply, helpdesk_set_status, helpdesk_merge, teamchat_post and teamchat_request_approval.

- **Rests on:** **DEFAULT** — Sam's answer to q9 did not say whether a repeat should do nothing or repeat. Doing nothing on a repeat is the safe default for money and ticket writes.

### R4 Same-day change cutoff

An order for the same day can be changed up to 09:00 in the shop's time zone. After 09:00, changes to same-day orders are not accepted.

- **Rests on:** sam (Q6), sam (Q17)
- **Contradiction:** The shop's time zone is not named, so 09:00 cannot be placed on a clock. (default: no zone was given in q6, q7 or q13, so the zone is unconfirmed.). Winner: person. Sam owns shop hours. The 09:00 value is his, but the zone stays open until he names it.

### R5 Amount format

Amounts passed to payment tools are integer minor units (cents), for example a 12.50 payment is 1250.

- **Rests on:** **DEFAULT** — No answer confirmed cents versus whole units or named a currency (q3, q4, q12, q14, q15). The mold follows the harness money rule.

### R6 Ticket merge, close or reply

The app does not merge or close a helpdesk ticket unless it has a documented rule. Otherwise it only replies with helpdesk_reply.

- **Rests on:** **DEFAULT** — Sam did not answer q10 with a usable rule, so no merge or close criteria exist. Reply-only is the least-risk default.

## Approval

No approval limit was given. Sam's answers to the limit question (q1, q16) gave no number. Refunds up to the amount paid are the customer's request, but whether staff need teamchat approval is not confirmed (q2, q8, q11 got no yes/no). Until confirmed, route refund and credit requests above zero through teamchat_request_approval. Limit: none given. Rests on: **DEFAULT** — No answer gave a numeric limit or a clear yes/no on approval. The harness defaults to requesting approval for all refunds and credits so no money moves unapproved..

## Money

Integer minor units (unconfirmed). All amounts are integer minor units (cents) per the harness rule. Sam did not confirm cents versus whole units (q3, q4, q12, q14, q15 got no usable answer), and the currency is unconfirmed (no currency named in any answer).

## Time zones

- Shop local time (same-day change cutoff): `unconfirmed` (**DEFAULT** — Sam did not name a time zone (q6, q7, q13 got no zone). The zone is unknown, so the cutoff cannot be pinned to a zone yet.)
- Same-day change cutoff time: `unconfirmed` (sam (Q6), sam (Q17))

## Deliveries the app receives

- `submit_order` (no fields): A new order submitted to the app. Payload fields are not given in the brief or answers.
- `order_status` (no fields): A request for the status of an existing order. Payload fields are not given in the brief or answers.
- `deliver` (no fields): A normal delivery request the app receives. Payload fields are not given in the brief or answers.
- `change order` (no fields): A change to an existing order. Payload fields are not given in the brief or answers.
- `delivery after change` (no fields): A delivery request that arrives after a change order has been applied. Payload fields are not given in the brief or answers.
- `scheduled job` (no fields): A job the app runs on a schedule rather than on a request. Payload fields are not given in the brief or answers.

## Channels

- `teamchat`: Approval requests (teamchat_request_approval) and posts (teamchat_post). Which request types need approval is unconfirmed.
- `helpdesk`: Ticket lookup, search, reply, status change and merge through the helpdesk_* tools. Handling rules are unconfirmed.

## Tools

As each token's `tools/list` gave them at discovery.

- Factory token: `ask_person`, `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `mark_build_complete`, `payments_get`, `payments_issue_credit`, `payments_refund`, `practice_reset`, `report_change_live`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`, `view`
- App token: `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `payments_get`, `payments_issue_credit`, `payments_refund`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`

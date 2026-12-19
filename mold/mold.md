# Mold v1: Contract check shop

- Product: `contract-check-shop-47e28e58`
- Order: `check-order-1` (run `01a28d19-2fb9-7735-94c8-0d7ea811fc09`), virtual time 2026-01-05T09:00:00Z
- Conversation: `conversations/01a28d19-2fb9-7735-94c8-0d7ea811fc09/check-order-1.jsonl` (15 questions asked, 15 answered)
- Rules: 7; defaults standing: 6; contradictions kept with both sides: 0

## What it does

Sam (shop owner) answered only three questions with a usable rule: refunds and credits are capped at the amount the customer paid (questions 1, 2, 15). Every other answer was a placeholder or did not address the question, so the currency, approval limit, time zone, routing, duplicate handling, change-order handling and conflict handling are all DEFAULT decisions below. No policy pages or samples were supplied.

## Rules

### R1 Refund capped at amount paid

A refund or credit must not exceed the amount the customer paid. If the customer asks for more than was paid, issue no more than the amount paid.

- **Rests on:** sam (Q1), sam (Q2), sam (Q15)

### R2 Approval before refund or credit

Every payments_refund or payments_issue_credit call must follow an approved teamchat_request_approval, since no staff-alone limit is known.

- **Rests on:** **DEFAULT** — No approval limit was given (see approval). Requiring approval for every refund is the safe default.

### R3 Duplicate request id

A request that arrives with an idempotency key or request id already seen is ignored. It must not act a second time.

- **Rests on:** **DEFAULT** — Question 8 was not answered. The harness chose to ignore duplicates because the write tools carry idempotency_key arguments.

### R4 Change order and already-scheduled delivery

When a customer changes an order that has a delivery already scheduled for the old version, hold the old-version delivery and do not send it. Do not re-send it for the new version and do not cancel it without a person's decision.

- **Rests on:** **DEFAULT** — Question 11 was not answered (it offered held, re-sent or cancelled). Holding is the least destructive choice and keeps the decision with the shop.

### R5 Request routing

Order-status questions and other request types are routed by default to the helpdesk. Any refund or credit goes through teamchat_request_approval first. Team chat is used for internal posts.

- **Rests on:** **DEFAULT** — Questions 6 and 10 about routing were not answered. The default follows the tool split in tools_app.

### R6 Money format

All money values are integer minor units. A decimal amount such as 12.50 is never sent; it is sent as the equivalent integer count of minor units.

- **Rests on:** **DEFAULT** — Harness rule. Questions 3, 4 and 9 about money format were not answered, so the integer-minor-units rule comes from the harness, not from the owner.

### R7 Policy page versus stated answer

If a policy page and a stated answer disagree, the app follows the policy page until a person settles the conflict. No policy pages were supplied, so no conflict can be checked yet.

- **Rests on:** **DEFAULT** — Question 13 was not answered. The harness chose the policy page as the controlling source.

## Approval

No approval limit was given. Until one is settled, every refund or credit must go through teamchat_request_approval before it is issued. Refund or credit amounts must not exceed the amount paid. The currency is unknown; XXX is the ISO 4217 code meaning no currency and is a placeholder until the owner names one. Limit: none given. Rests on: **DEFAULT** — Questions 1, 2, 7, 14 and 15 gave no usable limit; question 15 asked for a number and got no number, and question 14 asked for the manager role and got no role. The harness therefore treats no staff amount as approved alone..

## Money

Integer minor units (XXX). All money is stored as integer minor units (cents). Questions 3, 4 and 9 about the currency and the format were not answered, so the currency is the placeholder XXX (no currency) until the owner names one. Amounts are never written as decimals.

## Time zones

- Shop business day and cutoffs: `UTC` (**DEFAULT** — Questions 5 and 12 asked for the shop's time zone and received a non-answer. UTC is used as the neutral default until the owner names a zone.)
- Scheduled jobs: `UTC` (**DEFAULT** — No answer gave a schedule time zone. Same default as the shop zone.)

## Deliveries the app receives

- `deliver` (no fields): Normal delivery request. The brief names it but gives no payload fields, so none are specified here.
- `submit_order` (no fields): Order submission named in the brief. Payload fields are not specified.
- `order_status` (no fields): Order status request named in the brief. Payload fields are not specified.
- `change_order` (no fields): Customer change to an order already placed, named in the brief. Payload fields are not specified.
- `scheduled_job` (no fields): Scheduled delivery job named in the brief. Payload fields are not specified.

## Channels

- `helpdesk`: Tools helpdesk_get_ticket, helpdesk_merge, helpdesk_reply, helpdesk_search and helpdesk_set_status. Which request types route here is not answered (questions 6 and 10 unanswered).
- `teamchat`: Tools teamchat_post, teamchat_get_approval and teamchat_request_approval. Which request types route here is not answered (question 6 unanswered).

## Tools

As each token's `tools/list` gave them at discovery.

- Factory token: `ask_person`, `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `mark_build_complete`, `payments_get`, `payments_issue_credit`, `payments_refund`, `practice_reset`, `report_change_live`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`, `view`
- App token: `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `payments_get`, `payments_issue_credit`, `payments_refund`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`

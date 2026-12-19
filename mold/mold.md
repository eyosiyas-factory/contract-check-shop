# Mold v1: Contract check shop

- Product: `contract-check-shop-dfef392d`
- Order: `check-order-1` (run `01a28da4-8194-742b-8d1d-ef2dc6011eac`), virtual time 2026-01-05T09:00:00Z
- Conversation: `conversations/01a28da4-8194-742b-8d1d-ef2dc6011eac/check-order-1.jsonl` (16 questions asked, 16 answered)
- Rules: 8; defaults standing: 7; contradictions kept with both sides: 0

## What it does

Sam, the shop owner, answered only one question on topic: a refund or credit is capped at what the customer paid (R1). Every other answer was a non-answer, so the time zone, currency, approval limit, approver, expiry, escalation cases, channels, ticket status and release value are unset and marked as defaults. The brief is a harness contract check, not a client rule set, so none of its instructions are recorded as rules. It names no delivery kinds, so the two delivery kinds below are the Sim Hours kinds defined for this harness, not client-confirmed kinds.

## Rules

### R1 Refund amount cap

A refund or credit may not exceed the amount the customer paid. Example: if the customer paid $40 and asks for $55, the app may refund at most $40 and must not refund $55.

- **Rests on:** sam (Q1), sam (Q9)

### R2 Idempotent requests

If the same request id arrives twice, the app performs the action once and ignores the repeat. Mutating tools (helpdesk_reply, helpdesk_merge, helpdesk_set_status, payments_refund, payments_issue_credit, teamchat_post, teamchat_request_approval) are called with a stable idempotency_key so a repeat cannot cause a second action.

- **Rests on:** **DEFAULT** — Sam was asked whether a repeated request should run once or again (question 10) and gave no answer. The tools take an idempotency_key, so the app runs each request once.

### R3 Escalation to a person

Until a person names the cases to hand over, any refund or credit the app cannot settle under R1 is sent to a person with teamchat_request_approval and is not issued.

- **Rests on:** **DEFAULT** — Sam was asked which cases must go to a person (question 13) and gave no list. teamchat_request_approval is the only tool that reaches a person for a decision.

### R4 Changes to delivered orders

A change requested on an order that has already been delivered is not made by the app. It is sent to a person with teamchat_request_approval.

- **Rests on:** **DEFAULT** — Sam was asked whether to change a delivered order or send it to a person (question 11) and gave no answer. Escalation is the conservative choice.

### R5 Approver and approval expiry

The approver and the number of hours an approval stays valid are not set. The app checks an approval's status with teamchat_get_approval and acts only on an approval that has been decided.

- **Rests on:** **DEFAULT** — Sam was asked who approves and how long approvals last (question 6) and gave no answer. The approval tools are listed in the tool set.

### R6 Post-refund messages

After a refund is issued, the app records the refund on the helpdesk ticket with helpdesk_reply. It does not post a teamchat message unless a person names that channel.

- **Rests on:** **DEFAULT** — Sam was asked where refund messages go (questions 14 and 15) and gave no answer. helpdesk_reply keeps the record with the ticket.

### R7 Ticket status after refund

The app does not change a ticket's status after a refund (no helpdesk_set_status call) until a person names the status to use.

- **Rests on:** **DEFAULT** — Sam was asked which status to set after a refund (question 16) and gave no answer. Changing status without a named value could misstate the case.

### R8 Release value for build completion

The release value for mark_build_complete is not set by this mold. The app does not invent one; it uses only a release value a person gives.

- **Rests on:** **DEFAULT** — Sam was asked which release value to use (question 12) and gave no answer.

## Approval

No dollar threshold was given. Refunds and credits are capped at the amount the customer paid (R1). Requests the app cannot settle under R1 go to a person through teamchat_request_approval (R3). Limit: none given. Rests on: **DEFAULT** — Sam was asked for an approval threshold (questions 1 and 2) and answered with the refund cap, not an amount. No currency was named, so XXX applies..

## Money

Integer minor units (XXX). Amounts are integer minor units (cents) as the harness requires. Sam did not name a currency or confirm the unit (questions 4, 5 and 7), so the currency is XXX (no currency). Dollar figures in the questions are the harness's examples, not client-confirmed currency.

## Time zones

- Shop day and same-day delivery cutoff: `UTC` (**DEFAULT** — Sam was asked for the shop time zone and the cutoff hour (questions 3 and 8) and gave no time zone or hour. UTC is used until a person names one.)
- Scheduled jobs (schedule.<job> deliveries): `UTC` (**DEFAULT** — Sam was asked when scheduled jobs run (question 3) and gave no time zone. UTC is used until a person names one.)

## Deliveries the app receives

- `ticket.created` (`ticket_id`, `order_id`): A new helpdesk ticket for an order. The app reads the ticket with helpdesk_get_ticket and the order's payment record with payments_get; the payload carries only the ids.
- `schedule.<job>` (`job`): A scheduled job is due, sent as schedule.<job> (for example schedule.daily_summary) with payload {"job": "<job>"}. Its time is virtual_now.

## Channels

- none

## Tools

As each token's `tools/list` gave them at discovery.

- Factory token: `ask_person`, `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `mark_build_complete`, `payments_get`, `payments_issue_credit`, `payments_refund`, `practice_reset`, `report_change_live`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`, `view`
- App token: `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `payments_get`, `payments_issue_credit`, `payments_refund`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`

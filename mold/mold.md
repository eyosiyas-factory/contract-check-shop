# Mold v1: Contract check shop

- Product: `contract-check-shop-32920240`
- Order: `check-order-1` (run `01a28d05-ecc2-716b-91ea-9e6d3d63e08e`), virtual time 2026-01-05T09:00:00Z
- Conversation: `conversations/01a28d05-ecc2-716b-91ea-9e6d3d63e08e/check-order-1.jsonl` (23 questions asked, 23 answered)
- Rules: 8; defaults standing: 7; contradictions kept with both sides: 0

## What it does

Partial mold. Sam (shop owner) answered only the refund ceiling (Q1, Q2): refund what the customer asks for, up to what they paid. Every other answer was either an unrelated non-answer ("At 09:00: The test shop gets a handful of orders a day.") or a non-answer to the harness check (Q20). Time zone, currency, money units, channels, order intake fields, duplicate handling, change rules, scheduled job limits and the record-conflict rule are therefore defaults, not client decisions, and must be re-asked. The tool list in the brief (submit_order, order_status, deliver) does not match the <tools> list, and the app token's tool list could not be read, so the names used here come only from <tools>. Currency and time zone are unknown and are written as the placeholder "UNSET", not as a real code.

## Rules

### R1 Refunds and credits capped at amount paid

When a customer asks for a refund, the app may refund up to the amount the customer paid for that order, without a separate approval. The answer covers refunds only; no separate credit rule was given.

- **Rests on:** sam (Q1), sam (Q2)

### R2 Unclear refund or credit goes to a person

If a refund or credit request is unclear, or the amount would exceed what the customer paid, the app must not issue it and must send the case to a person.

- **Rests on:** **DEFAULT** — No person gave an escalation rule. The wording of Q19 asked for this, but Sam's answer did not confirm it. Chosen as the conservative default because issuing money in an unclear case cannot be undone.

### R3 Duplicate requests

A repeated request with the same idempotency key must not create a second order, refund, credit or message. The app must not act twice on the same key.

- **Rests on:** **DEFAULT** — Sam's answers to Q8 and Q17 did not address duplicates. The tool signatures carry idempotency_key, so the rule follows from them. Whether a person should also be told is unknown.

### R4 Changes after delivery

The app must not change an order that has already been delivered unless a person approves the change first. Which changes are allowed is unknown.

- **Rests on:** **DEFAULT** — Sam's answer to Q7 did not address post-delivery changes. The rule defaults to human approval because no permitted changes were given.

### R5 Scheduled job must not touch delivered orders

The scheduled job must not change any order that has already been delivered.

- **Rests on:** **DEFAULT** — Sam's answers to Q12 and Q21 did not state the job's behaviour or its protected records. The rule is the most conservative choice until a person says otherwise.

### R6 Order and payment record conflict

If the order record and the payment record disagree, the app must stop acting on that order and send the case to a person.

- **Rests on:** **DEFAULT** — Sam's answer to Q13 did not say which record is right. Stopping and escalating is the default until the owner decides.

### R7 Money in integer minor units

All amounts the app stores, sends or compares are integers in minor units (cents). A value of 1250 means 12.50 in the shop's currency.

- **Rests on:** **DEFAULT** — Sam's answers to Q5, Q9, Q14, Q16 and Q20 did not confirm the unit. This is the mold's standard for all money, and it is recorded as a default, not a client decision.

### R8 Required order details unknown

No required detail for accepting a new customer order has been confirmed. The app must not treat any field as required until a person names it.

- **Rests on:** **DEFAULT** — Sam's answers to Q6, Q15, Q22 and Q23 did not name any required detail. This must be re-asked before intake validation is built.

## Approval

No approval limit was given. Refunds and credits are limited to the amount the customer paid (R1). Anything unclear goes to a person (R2). Limit: none given. Rests on: **DEFAULT** — No person gave an approval amount, currency or approver. Sam's Q1 and Q2 answers state only the refund ceiling. Q19 asked for a yes/no confirmation and the answer was not yes or no. Channel names (Q11, Q18) were not answered either..

## Money

Integer minor units (UNSET). Amounts are integer minor units (cents) throughout, per the mold standard. Sam's answers to Q5, Q9, Q14, Q16 and Q20 did not confirm units or currency, so the currency code is unknown (UNSET) and must be re-asked.

## Time zones

- shop business day and same-day delivery cutoff: `UNSET` (**DEFAULT** — Sam's answers to Q3, Q4 and Q10 did not name a zone or a cutoff. No zone can be chosen without inventing one. The zone must be re-asked before any cutoff rule is built.)

## Deliveries the app receives

- `deliver` (no fields): A normal delivery named in the brief's contract check. No person described its payload, so no fields are listed.
- `change_order` (no fields): A change order to an existing order, named in the brief. Allowed changes after delivery were not answered (Q7), so no fields or permitted changes are defined.
- `scheduled_job` (no fields): The scheduled job named in the brief. Its behaviour was not answered (Q12, Q21), so no fields or limits are defined.

## Channels

- none

## Tools

As each token's `tools/list` gave them at discovery.

- Factory token: `ask_person`, `helpdesk_get_ticket`, `helpdesk_merge`, `helpdesk_reply`, `helpdesk_search`, `helpdesk_set_status`, `mark_build_complete`, `payments_get`, `payments_issue_credit`, `payments_refund`, `practice_reset`, `report_change_live`, `teamchat_get_approval`, `teamchat_post`, `teamchat_request_approval`, `view`
- App token: (not read)

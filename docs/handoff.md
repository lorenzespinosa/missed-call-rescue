# Front desk handoff

This is a rehearsal for a fictional repair shop. Use sample data only. Start each case from an empty queue. Each run handles one call, E1.

## A one-minute walkthrough

| Time | What to show | What to explain |
| --- | --- | --- |
| 0–10s | A missed call for a repair quote | The phone service reports the same call twice. The desk gets one job. |
| 10–20s | The approved draft in case 7 | Approval puts this version in the queue. It does not send a text. |
| 20–30s | A booking comes in | The customer has already booked, so the next check cancels the follow-up. |
| 30–40s | Replay case 2 without a booking | Now there's one mock receipt, even when the queue runs twice. |
| 40–50s | Try case 11, lost receipt | The desk can't tell whether the message arrived. Check first, don't resend. |
| 50–60s | Compare the outcomes | Ask the team: who owns that follow-up today, and where do they check for a booking? |

## What to do when the queue stops

| Signal | Who takes it | Action |
| --- | --- | --- |
| Waiting for review or edited draft | Reviewer | Check the latest wording. Approve only that version or decline. |
| Unknown permission | Front desk lead | Verify the contact policy and records. Do not draft or send on an assumption. |
| Opt-out | Front desk lead | Keep the suppression in place. Verify connected channels follow the team's rules. |
| Caller booked or staff replied | Assigned staff member | Check the existing booking or conversation. Do not start another follow-up. |
| Save failed before writing | Operator | In case 10, retry the save once. A real system must independently confirm the write did not occur. |
| Missing receipt | Provider support lead | Trace the original request. Treat the outcome as unknown until reconciled. Do not resend on a timeout alone. |

## Before connecting a real business

Agree on the responsible owner, working hours, time zones, permitted channels, retention and review rules. Confirm contact permission using the business's actual records instead of the demo default. Map the call identifier, booking source and existing staff replies. Review the final wording together.

Use a durable queue, unique event keys, atomic claim and dispatch checks, permissioned access and a provider reconciliation path. Test concurrent calls, out-of-order events, service restarts and opt-outs during delivery in a sandbox. A booking received after a send cannot take it back.

Start with outgoing actions disabled. Compare proposed decisions with the desk's decisions, resolve disagreements, rehearse pausing the queue and assign a person to monitor unresolved items. Only the responsible business owner can authorize live contact.

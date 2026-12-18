---
name: hw-replies
description: After a Hedwig cold email campaign launches - work the replies labelled meeting or interested, read reply, bounce and unsubscribe rates by step, and decide what changes for the next batch. Use when someone asks how a campaign is doing, what to answer a reply, whether a follow-up step earns its place, why bounces went up, or what to change before enrolling the next batch.
---

# HW replies: answers, numbers, next batch

## 1. Replies first, every day

`inbox_list` shows conversations; Jev labels replies **meeting**, **interested** or **replied**. Work them in that
order, the same day:
- **meeting**: propose two times, or send the booking link. Nothing else.
- **interested**: answer the question they asked in three sentences, then offer a call.
- **replied** (not now, wrong person, no): thank them. Not now: ask when to come back and note the month. Wrong person:
  ask who. No: stop, and make sure they're out of every campaign.

Draft the answer for the user to read. Send it with `inbox_reply` only when the user says to send it. Hedwig never
writes or sends replies by itself.

## 2. The numbers, once a week

Get `campaign_stats` for the campaign (from the start date to today) and run:

`python3 scripts/results.py stats.json`

It reads `byStep` and `totals` exactly as Hedwig returns them and prints, per step: sent, reply rate, bounce rate,
unsubscribe rate, plus a verdict. Open rates are left out on purpose: phones and security tools open mail before
people do. Add `--labels labels.json` (`{"meeting": 3, "interested": 5}`, counted from `inbox_list`) to see what the
replies turned into.

## 3. What changes for the next batch

The script ends with the changes, in order of urgency:
- Bounces 3% or more: **pause now** (`campaign_pause`), clean the list, check DNS with hw-mailbox, then resume.
- Unsubscribes above 1% on a step: rewrite that step or cut it.
- A follow-up with 100+ sends and no reply: cut it.
- Reply rate under 1% after 200 first emails: the list or the offer is wrong, not the wording. Go back to hw-finder and
  hw-rating with a sharper trigger.
- Replies but no meetings: the offer is unclear. Rewrite step 1's question.

Make the change on a paused campaign (`campaign_pause`, wait for `safeToEdit`, `campaign_update`), enroll the next
batch from hw-plan, and resume only when the user asks.

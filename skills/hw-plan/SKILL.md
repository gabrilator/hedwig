---
name: hw-plan
description: Plan a cold email campaign in Hedwig - the steps and delays, the copy, one opening line per lead from its cited signal, and a weekly batch calendar that fits the mailboxes' real capacity (mailboxes x daily limit x sending days, with the ramp). Use when someone has a rated lead list and wants to write a sequence, plan follow-ups, work out how many leads to enroll per week, or build a draft campaign before launch.
---

# HW plan: sequence, copy and batches

## 1. The sequence

Three steps by default, four at most:

| Step | Delay | Words | What it does |
|---|---|---|---|
| 1 | day 0 | 50 to 125 | The trigger, the problem it points to, one question they can answer in five seconds |
| 2 | +3 days | under 60 | One new thing: a number, a short example, a link to a guide. Not "bumping this" |
| 3 | +5 days | under 40 | A polite way out: "should I stop writing about this?" |

Plain text, no images, at most one link, and a line that lets them say no ("reply no and I won't write again").
Leave stop-on-reply on.

## 2. One opening line per lead

The first line comes from the lead's strongest sourced signal in the hw-rating output (`fitReason`, `sources`).
It says what you saw, in their words, and nothing you can't link to. Save it as a column `openingLine` and use
`{{openingLine}}` in step 1. In Hedwig: `research_add_column` (`openingLine`, text) and `research_upsert` with the
signal's source, before enrolling; for leads already in a stopped campaign, `campaign_enrich_leads`. If a lead has no signal worth a line, it shouldn't be in the campaign.

## 3. How many leads a week

Run `python3 scripts/plan_batches.py --leads 240 --steps 3 --mailbox 2026-12-01 --mailbox 2026-12-15 --start 2026-12-21`.
Each `--mailbox` is the day its ramp started, which in Hedwig is the day the mailbox was connected (`mailbox_get`
shows it); add `:limit`, as in `2026-12-01:30`, if its limit isn't 30. Add `--skip 2026-12-25,2027-01-01` for days
off. It uses Hedwig's own numbers (ramp from 10, +5 a full week, limit 30, weekdays only) and prints a week-by-week calendar:
sends available, new leads to enroll, follow-ups due, and the week the last lead starts. New leads are held back so
follow-ups always have room. Enroll each week's batch, A leads first.

## 4. Build it in Hedwig

The Hedwig tools describe their own arguments; call `workflow_get` first for the order Hedwig expects.

`campaign_create` (draft, never sends) → `campaign_update` with the steps, delays, mailbox IDs, window and timezone →
`campaign_enroll` with the first batch → `campaign_preview` and show the user every step for two real leads →
`campaign_test` to the user's own address when they ask. Then run **hw-rules**. Starting the campaign
(`campaign_start`) only happens when the user says so, in those words.

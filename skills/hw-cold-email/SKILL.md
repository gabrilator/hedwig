---
name: hw-cold-email
description: Run a whole cold email campaign for free with Hedwig, the open source sender, from the domain to the replies. Asks what you already have (an ICP, a domain, mailboxes, a list, scores, a draft campaign), starts at the first missing step and runs the other HW skills in order - hw-mailbox, hw-finder, hw-rating, hw-plan, hw-rules, launch on your yes, hw-replies. Use when someone wants to start cold email, run outreach end to end, set up a campaign in Hedwig, or asks "where do I start with cold email?".
---

# HW cold email: start to finish

Seven skills, one path. This one decides where you are on it and hands over to the next skill.

| Step | Skill | Done when |
|---|---|---|
| 1. Sending side | **hw-mailbox** | a separate domain, SPF/DKIM/DMARC pass, mailboxes connected, ramp on |
| 2. Find | **hw-finder** | a research table where every fact has a link |
| 3. Rate | **hw-rating** | every lead has fitScore, fitReason and tier from at least 3 sourced signals |
| 4. Plan | **hw-plan** | a draft campaign, an opening line per lead, a weekly batch calendar |
| 5. Check | **hw-rules** | the check prints no FIX line |
| 6. Launch | this skill | the user says "start it" in their own words |
| 7. Results | **hw-replies** | replies answered, next batch changed, back to step 4 |

The numbers are Hedwig's own: 30 sends a day per mailbox, new mailboxes ramp from 10 and add 5 a week, SPF, DKIM
and DMARC on a separate sending domain, bounces under 3%.

## 1. Ask what they already have

Ask these together, in one message, and accept "yes", "no" or "not sure" for each:
1. Who do you sell to, in one sentence? (ICP)
2. Do you have a separate domain for cold email, with SPF, DKIM and DMARC set up?
3. How many mailboxes are connected to Hedwig, and since when?
4. Do you have a list of leads? With a source link for each fact?
5. Is the list scored (fitScore, tier)?
6. Is there a draft campaign in Hedwig already?

With the Hedwig MCP connected, call `workflow_get` once (it explains the tools' arguments), then check instead of asking: `mailbox_list` (mailboxes, DNS, ramp), `research_list` and
`research_get` (lists and fitScore columns), `campaign_list` (drafts).

## 2. Start at the first missing step

Turn the answers into flags and run `python3 scripts/next_step.py --domain yes --dns "not sure" ...`:

| Question | Flags |
|---|---|
| 1. ICP | `--icp` |
| 2. Domain and records | `--domain`, `--dns` |
| 3. Mailboxes (connected, ramp on) | `--mailboxes` |
| 4. List, with links | `--list`, `--sources` |
| 5. Scored | `--scored` |
| 6. Draft campaign | `--campaign` (add `--rules yes` once hw-rules passed, `--launched yes` once it runs) |

Each flag takes yes, no or not sure; "not sure" and a left-out flag count as missing, and anything else is refused.
It prints the step to start at and the skill to run, with the reason. Every step after that runs in order; each skill says when it is done.
Tell the user where you start and why, in one line, then load that skill.

## 3. Launch only on a yes

When hw-rules prints no FIX line, show the user: the sender addresses, each step with its delay, two real previews
(`campaign_preview`), the first week's batch and when it starts. Then stop and ask. Call `campaign_start` only when
the user says to start, in their own words, for this campaign. A test send (`campaign_test`) goes only to the user's
own address.

## 4. Loop

From the first week on, run **hw-replies** every few days. Its changes feed the next batch in **hw-plan**, and the
check in **hw-rules** runs again before each resume.

## Rules that hold all the way

- Hedwig sends through the user's own mailboxes and never relays mail. No skill asks for or stores a password.
- Every fact about a lead has a link. Guesses are marked as guesses. Nobody gets an email without a reason.
- Low volume, an easy way out in every email, stop on reply. Nothing here helps anyone send spam.

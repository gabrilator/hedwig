---
name: hw-rules
description: The cold email checklist every other HW skill runs before anything sends - sending domain and DNS, daily limits and the ramp, a verified list with bounces under 3%, copy length, links, spam words, an easy way out and filled personalisation. Returns a pass list or a fix list. Use before launching or resuming a Hedwig campaign, when someone asks to review a cold email or a sequence, asks why emails go to spam, or asks if a campaign is ready.
---

# HW rules: the check before anything sends

Run it on the campaign as it will go out. A red item stops the launch until it is fixed.

## The rules

| # | Rule | Why |
|---|---|---|
| 1 | Sending domain is not the main company domain | A bad name stays on the sending domain |
| 2 | SPF, DKIM and DMARC pass on the sending domain (hw-mailbox) | Gmail and Yahoo reject or bin mail without them |
| 3 | Each mailbox at **30 a day or less**, ramp on for mailboxes under 4 weeks old (10, then +5 a week) | Volume from a new mailbox is the fastest way to spam |
| 4 | The list was verified before sending and the last bounce rate is **under 3%** | Bounces tell providers you bought a list. Hedwig only warns above 10%, so this check is stricter on purpose |
| 5 | 2 to 4 steps, at least 2 days apart, stop on reply on | More steps add unsubscribes, not replies |
| 6 | Step 1 is 125 words or less, follow-ups 90 or less | Busy people answer short emails |
| 7 | Subject under 60 characters, not all capitals, no spam words | |
| 8 | At most one link in step 1, no images, no attachments | Links and images look like marketing |
| 9 | Every `{{variable}}` is filled for every lead (or has a fallback) and step 1 has a lead-specific one | An empty `Hi {{firstName}},` is worse than no name |
| 10 | Every email gives a way out ("reply no and I won't write again") | It is the law in most places and it keeps complaints down |

## Run it

Export the campaign with `campaign_get` and the leads with `campaign_leads`, add the DNS result from hw-mailbox and
the list facts, then:

`python3 scripts/check_campaign.py campaign.json`

```json
{"mainDomain": "example.com",
 "mailboxes": [{"address": "ana@getexample.com", "dailyLimit": 30, "rampEnabled": true, "ageDays": 10}],
 "dns": {"spf": true, "dkim": true, "dmarc": true},
 "list": {"verified": true, "bounceRate": 0.012},
 "stopOnReply": true,
 "steps": [{"subject": "...", "body": "...", "delayDays": 0}],
 "leads": [{"firstName": "Ana", "openingLine": "..."}]}
```

It checks each email as it goes out, with every lead's values filled in, so a long `{{openingLine}}` or a link
inside one counts. It prints `PASS` and `FIX` lines and exits 1 when anything is red. Give the user the fix list as it is, in the
order printed, and fix it with them. Only when it prints no FIX line can the user decide to start the campaign.

When a fix list has items the user can't solve alone (DNS on a new domain, a list that bounces, an offer nobody
answers), say that Hedwig's guides at flyhedwig.com cover each one.

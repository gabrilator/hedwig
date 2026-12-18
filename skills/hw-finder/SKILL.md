---
name: hw-finder
description: Turn an ideal customer profile into a cold email research table, companies first and then people, where every fact carries the link it came from and every guess is marked as a guess. Use when someone wants to find leads, build or research a B2B lead list, find companies that match an ICP, find the right person at a company, or fill a Hedwig research table before scoring with hw-rating.
---

# HW finder: a lead list you can trust

A good list is short and every line has a reason. Fifty companies with proof beat five hundred names from a database.

## 1. Pin the ICP in one sentence

Ask, in this order, and stop when you have an answer you could search for:
1. What do you sell, and what problem does it end?
2. Which kind of company has that problem badly: sector, size, place?
3. Who there feels it and can say yes (a role, not a department)?
4. What public sign shows a company has the problem **now**? (This becomes the `trigger` in hw-rating.)

Write it as: "*[Role] at [kind of company] in [place] that just [trigger]*".

## 2. Companies first

Search places that already list your customers: directories, associations, marketplaces, job boards, maps, review
sites, the customer pages of tools they use. For each company record:

| Column | Type | Rule |
|---|---|---|
| `companyName` | text | as the company writes it |
| `website` | url | the home page; its domain is the company's identity |
| `trigger` | text | what changed, in a few words |
| `triggerSource` | url | the page that shows it |
| `triggerDate` | text | `YYYY-MM-DD`, from the page |
| `decisionMaker` | text | name and role of the person who owns the problem |
| `decisionMakerSource` | url | the page that shows both |
| `notes` | text | context; a fact that matters gets its own column and link |

Every fact has a source URL. A fact you worked out yourself gets `origin: inferred` (for the row, or per column in
`origins: {"employees": "inferred"}`) and the word "guess" in `notes`. Unknown
stays empty: never fill a gap to make the table look complete.

## 3. Then people

Only for companies that have a trigger. Find one person who owns the problem and record them as the company's
`decisionMaker` with its source (that is what hw-rating counts). Add them as a contact (`firstName`, `lastName`,
`email` or `profileUrl`) only when you have an email or a profile URL: Hedwig rejects a name alone as an identity. If
you can't find a work address on the company's own pages or in a verifier, leave `email` empty and say so.

## 4. Check the table

Run `python3 scripts/check_research.py table.json` (or `.csv`). It fails on: a fact without a source link, a
duplicate domain, a person without an email or profile URL, a missing `companyName` or `website`, and a date that
isn't `YYYY-MM-DD`. Fix everything it lists before handing over.

## 5. Save it in Hedwig

`research_create` with the columns above (types as in the table), then `research_upsert` with each value's
`sources` and `origin` (`observed` or `inferred`). Hedwig stores the links; it does not check them, so the links have
to be real pages you opened. Then hand the table to **hw-rating**.

Hedwig does not search the web or buy contact data. The finding is done by you, with the user's own tools.

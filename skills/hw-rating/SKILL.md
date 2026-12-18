---
name: hw-rating
description: Rate cold email leads before anyone writes to them. Scores each lead 1 to 5 from up to seven sourced signals (a recent trigger, ICP fit, a named decision maker, public pain, a verified address, recent activity, a shared connection), needs at least three with a link each, and sorts leads into A, B and C. Use after hw-finder, or whenever someone asks which leads are worth emailing, wants a lead list scored, prioritised or cleaned, or asks for fitScore, fitReason or tiers.
---

# HW rating: score leads on sourced signals

A lead earns a score only from facts with a link. No link, no point. That keeps the list honest and gives every
email a first line that is true.

## The seven signals

| Key | Signal | Weight | Counts when |
|---|---|---|---|
| `trigger` | Something changed in the last 90 days that your offer helps with (a job ad, a new site, a new location, a post) | 3 | It has a dated public link |
| `icp_fit` | Sector, size and place match the ideal customer | 2 | A page shows it (about page, directory, registry) |
| `decision_maker` | A named person who owns the problem, with their role | 2 | A page shows the name and the role |
| `pain` | Public sign of the exact problem (a review, a complaint, a slow site, a missing feature) | 2 | The link shows the problem itself |
| `reachable` | A work address that a verifier or the company's own page confirms | 1 | The source is the verifier result or the page |
| `recent_activity` | They posted, hired or published in the last 30 days, so someone reads mail | 1 | A dated link |
| `connection` | Something shared: same city, same community, same tool, a mutual contact | 1 | A link shows it |

Rules the script enforces:
- A signal counts only with an `http(s)` source. A signal marked `inferred` counts half and the reason says "guess".
- **At least 3 signals must count**, or the lead gets tier C with "not enough evidence". Seven is the target.
- `trigger` and `recent_activity` need two different pages: one job post is one signal.
- A lead marked `exclude` (customer, competitor, opted out, already contacted) is C whatever else it has.
- Score = 1 + 4 × points ÷ 12, rounded half up. Tier A: score 4 or 5 **and** a trigger. Tier B: score 3, or 4+ without a trigger. Tier C: the rest.

## How to run it

1. Collect evidence per lead in this shape (JSON list or a CSV with `signal_<key>` and `source_<key>` columns):

```json
[{"company": "Example Bakery", "domain": "example.com",
  "signals": {"trigger": {"value": "Hiring a second baker", "source": "https://example.com/jobs", "date": "2026-12-01"},
              "pain": {"value": "Reviews say orders get lost", "source": "https://example.com/reviews", "origin": "inferred"}}}]
```

2. Run `python3 scripts/rate_leads.py leads.json --out rated.json` (CSV in, CSV out works too: `--out rated.csv`).
   Add `--today 2026-12-18` to judge the 90 and 30 day windows against a fixed day.
3. Each lead comes back with `fitScore`, `fitReason` (one line built from its two strongest signals), `tier`,
   `signalsCounted`, `signalKeys` and `sources`, plus `notes` for anything that didn't count. Drop C. Write to A first.
4. In Hedwig, save the three columns to the research table (`research_add_column` for `fitScore` as number,
   `fitReason` and `tier` as text, then `research_upsert` with the evidence URLs). Never overwrite a value the user
   typed by hand.

Never invent a signal to reach three. A lead with two real signals is a C today and may be an A in a month.

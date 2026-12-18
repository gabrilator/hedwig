# HW skills: cold email, start to finish

Seven free skills for Claude (and any assistant that reads Agent Skills) that run a whole cold email campaign with
Hedwig, the open source sender. Each one works alone; `hw-cold-email` runs them in order from the first missing step.

| Skill | Does |
|---|---|
| `hw-cold-email` | Asks what you have, starts at the first missing step, launches only on your yes |
| `hw-mailbox` | Separate sending domain, SPF/DKIM/DMARC check, mailboxes, the ramp |
| `hw-finder` | ICP to a research table, every fact with its link |
| `hw-rating` | Scores leads 1 to 5 on up to 7 sourced signals (3 at least), tiers A, B, C |
| `hw-plan` | Sequence, opening lines, weekly batches that fit real capacity |
| `hw-rules` | The check before anything sends: pass list or fix list |
| `hw-replies` | Replies, rates by step, what changes for the next batch |

The numbers are Hedwig's own (`src/lib/ramp.ts`): 30 a day per mailbox, new mailboxes from 10 a day plus 5 a week,
bounces under 3%. The tests keep the skills and the app in step.

## Install

- **Claude Code**: copy a folder (or all seven) into `~/.claude/skills/` or your project's `.claude/skills/`.
- **Claude apps**: zip one folder and upload it under Settings → Capabilities → Skills.

Skill names are lowercase (`hw-rating`) because the Agent Skills format only allows lowercase letters, numbers and dashes.
The scripts need Python 3 and nothing else.

## Test

```
python3 -m unittest discover -s skills/tests -v
```

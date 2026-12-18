#!/usr/bin/env python3
"""Where to start a cold email campaign: the first missing step and the HW skill for it. Standard library only.

Usage: next_step.py [--icp yes|no|unsure] [--domain ...] [--dns ...] [--mailboxes ...] [--list ...] [--sources ...]
                    [--scored ...] [--campaign ...] [--rules ...] [--launched ...] [--json]
"unsure" and anything left out count as missing.
"""
import argparse, json, sys

# (answer key, step, skill, what is missing)
STEPS = [
    ('domain', 1, 'hw-mailbox', 'a separate sending domain'),
    ('dns', 1, 'hw-mailbox', 'SPF, DKIM and DMARC on the sending domain'),
    ('mailboxes', 1, 'hw-mailbox', 'mailboxes connected to Hedwig with the ramp on'),
    ('icp', 2, 'hw-finder', 'an ideal customer profile in one sentence'),
    ('list', 2, 'hw-finder', 'a lead list'),
    ('sources', 2, 'hw-finder', 'a source link for every fact on the list'),
    ('scored', 3, 'hw-rating', 'scores and tiers from at least 3 sourced signals'),
    ('campaign', 4, 'hw-plan', 'a draft campaign with a batch calendar'),
    ('rules', 5, 'hw-rules', 'a clean check (no FIX line)'),
    ('launched', 6, 'hw-cold-email', "the user's yes to start"),
]
YES = {'yes', 'y', 'true', '1', 'done'}
NO = {'', 'no', 'n', 'false', '0', 'unsure', 'not sure', 'not-sure', '?'}


def next_step(answers):
    for key, *_ in STEPS:
        v = str(answers.get(key, '')).strip().lower()
        if v not in YES | NO:
            raise ValueError(f'--{key}: answer yes, no or not sure, not "{answers[key]}"')
    for key, step, skill, what in STEPS:
        if str(answers.get(key, '')).strip().lower() not in YES:
            return {'step': step, 'skill': skill, 'missing': what}
    return {'step': 7, 'skill': 'hw-replies', 'missing': 'nothing: the campaign is live, work the replies'}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    for key, *_ in STEPS:
        p.add_argument(f'--{key}', default='')
    p.add_argument('--json', action='store_true')
    a = vars(p.parse_args(argv))
    try:
        r = next_step(a)
    except ValueError as e:
        p.error(str(e))
    print(json.dumps(r) if a['json'] else f"Start at step {r['step']} with {r['skill']}: missing {r['missing']}.")
    return 0


if __name__ == '__main__':
    sys.exit(main())

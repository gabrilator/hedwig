#!/usr/bin/env python3
"""Read Hedwig campaign_stats and say what to change for the next batch. Standard library only.

Usage: results.py STATS.json [--labels labels.json] [--json]
STATS.json is the campaign_stats result: {"totals": {...}, "byStep": [{"key": 0, "sent": .., "replies": .., ...}]}.
"""
import argparse, json, sys

MAX_BOUNCE, MAX_UNSUB = 0.03, 0.01
DEAD_STEP_SENDS, LOW_REPLY_SENDS, LOW_REPLY = 100, 200, 0.01


def rate(n, d):
    return n / d if d else 0.0


def analyse(stats, labels=None):
    steps = sorted(stats.get('byStep') or [], key=lambda s: s.get('key') if s.get('key') is not None else -1)
    rows, changes = [], []
    for s in steps:
        if s.get('key') is None:
            continue
        n = int(s['key']) + 1  # stepIndex is 0-based
        sent = s.get('sent', 0)
        r = {'step': n, 'sent': sent, 'replyRate': rate(s.get('replies', 0), sent), 'bounceRate': rate(s.get('bounces', 0), sent),
             'unsubscribeRate': rate(s.get('unsubscribes', 0), sent)}
        verdict = 'keep'
        if r['bounceRate'] >= MAX_BOUNCE and sent:
            verdict = 'bounces too high'
        elif r['unsubscribeRate'] > MAX_UNSUB:
            verdict = 'rewrite or cut'; changes.append((2, f"Step {n}: {r['unsubscribeRate']:.1%} unsubscribed. Rewrite it or cut it."))
        elif n > 1 and sent >= DEAD_STEP_SENDS and not s.get('replies'):
            verdict = 'cut'; changes.append((3, f'Step {n}: {sent} sends and no reply. Cut it.'))
        elif sent < 50:
            verdict = 'too early to judge'
        r['verdict'] = verdict
        rows.append(r)
    t = stats.get('totals') or {}
    bounce = rate(t.get('bounces', 0), t.get('sent', 0))
    if t.get('sent') and bounce >= MAX_BOUNCE:
        changes.append((1, f'Bounces at {bounce:.1%} overall. Pause now, clean the list, check DNS, then resume.'))
    first = next((r for r in rows if r['step'] == 1), None)
    if first and first['sent'] >= LOW_REPLY_SENDS and first['replyRate'] < LOW_REPLY:
        changes.append((4, f"Step 1 replies at {first['replyRate']:.1%} after {first['sent']} sends. Fix the list or the offer, not the wording."))
    if labels is not None and t.get('replies'):
        good = labels.get('meeting', 0) + labels.get('interested', 0)
        if good == 0 and t['replies'] >= 5:
            changes.append((5, f"{t['replies']} replies and none interested. Make step 1's question clearer."))
    return {'steps': rows, 'totals': {'sent': t.get('sent', 0), 'replyRate': rate(t.get('replies', 0), t.get('sent', 0)), 'bounceRate': bounce},
            'labels': labels, 'changes': [m for _, m in sorted(changes)]}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('stats'); p.add_argument('--labels'); p.add_argument('--json', action='store_true')
    a = p.parse_args(argv)
    r = analyse(json.load(open(a.stats)), json.load(open(a.labels)) if a.labels else None)
    if a.json:
        print(json.dumps(r, indent=2)); return 0
    print(f"{'Step':<6}{'Sent':>6}{'Replies':>9}{'Bounces':>9}{'Unsubs':>8}  Verdict")
    for s in r['steps']:
        print(f"{s['step']:<6}{s['sent']:>6}{s['replyRate']:>9.1%}{s['bounceRate']:>9.1%}{s['unsubscribeRate']:>8.1%}  {s['verdict']}")
    t = r['totals']
    print(f"\nAll steps: {t['sent']} sent, {t['replyRate']:.1%} replied, {t['bounceRate']:.1%} bounced.")
    if r['labels']:
        print('Replies labelled: ' + ', '.join(f'{k} {v}' for k, v in r['labels'].items()))
    print('\nNext batch:' if r['changes'] else '\nNext batch: no change needed, enroll the next batch.')
    for i, c in enumerate(r['changes'], 1):
        print(f'{i}. {c}')
    return 0


if __name__ == '__main__':
    sys.exit(main())

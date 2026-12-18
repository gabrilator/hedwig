#!/usr/bin/env python3
"""Weekly batch calendar for a Hedwig campaign, with Hedwig's own ramp math. Standard library only.

Usage: plan_batches.py --leads N --steps S --mailbox YYYY-MM-DD[:limit] [--mailbox ...] [--start YYYY-MM-DD]
                       [--delays 0,3,5] [--days mon,tue,wed,thu,fri] [--skip 2026-12-25,2027-01-01] [--json]
"""
import argparse, json, sys
from datetime import date, timedelta

RAMP_START, RAMP_STEP, DEFAULT_LIMIT = 10, 5, 30   # src/lib/ramp.ts and the default in src/lib/server/campaigns.ts
DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']


def effective_limit(limit, ramp_started, day, ramp=True):
    """Same as effectiveDailyLimit in src/lib/ramp.ts."""
    if not ramp or ramp_started is None:
        return limit
    weeks = max(0, (day - ramp_started).days // 7)
    return max(1, min(limit, RAMP_START + RAMP_STEP * weeks))


def plan(leads, steps, mailboxes, start, delays=None, days=('mon', 'tue', 'wed', 'thu', 'fri'), skip=(), max_weeks=52):
    """Simulate day by day. A follow-up that falls on a day off goes out on the next sending day, and a new lead is only
    started when every one of its follow-ups still fits on the day it will really go out."""
    delays = delays or [0, 3, 5, 7][:steps]
    if len(delays) != steps:
        raise ValueError('give one delay per step')
    skip = set(skip)
    sending = lambda d: DAYS[d.weekday()] in days and d not in skip

    def next_sending(d):
        while not sending(d):
            d += timedelta(days=1)
        return d

    cap_cache = {}
    def cap(d):
        if d not in cap_cache:
            cap_cache[d] = sum(effective_limit(m.get('limit', DEFAULT_LIMIT), m.get('rampStarted'), d, m.get('ramp', True)) for m in mailboxes)
        return cap_cache[d]

    offsets = [sum(delays[:i + 1]) for i in range(steps)]  # days after enrollment, per step
    waiting, due, enrolled = leads, {}, 0
    weeks, day, daily = [], start, []
    for w in range(max_weeks):
        wk = {'week': w + 1, 'from': day.isoformat(), 'capacity': 0, 'newLeads': 0, 'followUps': 0}
        for _ in range(7):
            if sending(day):
                c = cap(day)
                wk['capacity'] += c
                fu = due.pop(day, 0)
                wk['followUps'] += fu
                room, new = c - fu, 0
                while waiting and room > 0:
                    later = [next_sending(day + timedelta(days=o)) for o in offsets[1:]]
                    if any(due.get(d, 0) + later.count(d) > cap(d) for d in set(later)):
                        break
                    for d in later:
                        due[d] = due.get(d, 0) + 1
                    waiting -= 1; room -= 1; new += 1
                wk['newLeads'] += new
                daily.append({'day': day.isoformat(), 'capacity': c, 'sends': fu + new})
                enrolled += new
            day += timedelta(days=1)
        weeks.append(wk)
        if not waiting and not due:
            break
    return {'weeks': weeks, 'days': daily, 'enrolled': enrolled, 'left': waiting, 'sendsNeeded': leads * steps}


def parse_mailbox(s):
    d, _, lim = s.partition(':')
    return {'rampStarted': date.fromisoformat(d), 'limit': int(lim) if lim else DEFAULT_LIMIT}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--leads', type=int, required=True); p.add_argument('--steps', type=int, default=3)
    p.add_argument('--mailbox', action='append', required=True); p.add_argument('--start')
    p.add_argument('--delays'); p.add_argument('--days', default='mon,tue,wed,thu,fri'); p.add_argument('--skip', default='', help='days off, e.g. 2026-12-25,2027-01-01'); p.add_argument('--json', action='store_true')
    a = p.parse_args(argv)
    start = date.fromisoformat(a.start) if a.start else date.today()
    delays = [int(x) for x in a.delays.split(',')] if a.delays else None
    skip = [date.fromisoformat(x) for x in a.skip.split(',') if x]
    r = plan(a.leads, a.steps, [parse_mailbox(m) for m in a.mailbox], start, delays, tuple(a.days.split(',')), skip)
    if a.json:
        print(json.dumps({k: v for k, v in r.items() if k != 'days'}, indent=2)); return 0
    print(f"{'Week':<5}{'From':<12}{'Sends':>7}{'New leads':>11}{'Follow-ups':>12}")
    for w in r['weeks']:
        print(f"{w['week']:<5}{w['from']:<12}{w['capacity']:>7}{w['newLeads']:>11}{w['followUps']:>12}")
    print(f"\n{r['enrolled']} of {a.leads} leads started, {r['sendsNeeded']} sends in total." + (f" {r['left']} still waiting: add a mailbox." if r['left'] else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())

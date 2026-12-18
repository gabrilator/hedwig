#!/usr/bin/env python3
"""Pass list or fix list for a cold email campaign before it sends. Standard library only.

Usage: check_campaign.py CAMPAIGN.json [--json]. Exit code 1 when anything needs fixing.
"""
import argparse, json, re, sys

MAX_DAILY, RAMP_WEEKS, MAX_BOUNCE = 30, 4, 0.03
STEP1_WORDS, FOLLOWUP_WORDS, SUBJECT_CHARS = 125, 90, 60
SPAM_WORDS = ['free!!', 'act now', 'guarantee', '100%', 'risk-free', 'click here', 'buy now', 'limited time',
              'urgent', 'winner', 'fast cash', '$$$', 'no obligation', 'special promotion', 'earn money', 'double your']
SPAM = [(w, re.compile(r'(?<![\w])' + re.escape(w) + r'(?![\w])', re.I)) for w in SPAM_WORDS]
NEGATED = re.compile(r"(don'?t|do not|never)\s+$", re.I)
WAY_OUT = re.compile(r"(reply|answer|write)\s+(with\s+)?[\"'“]?(no|stop|not interested)|unsubscribe|won'?t (write|email) again|stop (writing|emailing)|let me know if (i should|you'd like me to) stop|opt.?out", re.I)
VAR = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)(?:\s*\|\s*([^}]*))?\s*\}\}")
LINK = re.compile(r"https?://|www\.", re.I)
GENERIC_VARS = {'firstName', 'lastName', 'companyName', 'company', 'senderName', 'fromName'}


def render(text, lead):
    return VAR.sub(lambda m: str(lead.get(m.group(1)) or (m.group(2) or '').strip()), text or '')


def has_way_out(text):
    return any(not NEGATED.search(text[max(0, m.start() - 12):m.start()]) for m in WAY_OUT.finditer(text))


def words(text):
    return len(re.findall(r"[\w'’-]+", VAR.sub('x', text or '')))


def check(c):
    out = []  # (ok, rule, message)
    add = lambda ok, rule, msg: out.append((bool(ok), rule, msg))
    main = (c.get('mainDomain') or '').lower()
    boxes = c.get('mailboxes') or []
    if not boxes:
        add(False, 'mailboxes', 'No sending mailbox chosen.')
    for m in boxes:
        dom = m.get('address', '').split('@')[-1].lower()
        if main:
            add(dom != main and not dom.endswith('.' + main), 'separate domain',
                f"{m.get('address')}: sends from its own domain" if dom != main and not dom.endswith('.' + main) else f"{m.get('address')}: sends from your main domain. Use a second domain.")
        lim = m.get('dailyLimit')
        if lim is None:
            add(False, 'daily limit', f"{m.get('address')}: no daily limit given. Read it with mailbox_get.")
            continue
        add(lim <= MAX_DAILY, 'daily limit', f"{m.get('address')}: {lim} a day" + ('' if lim <= MAX_DAILY else f', above {MAX_DAILY}. Add a mailbox instead.'))
        if m.get('ageDays', 999) < RAMP_WEEKS * 7:
            add(m.get('rampEnabled'), 'ramp', f"{m.get('address')}: " + ('ramp on' if m.get('rampEnabled') else 'new mailbox without the ramp. Turn it on (10 a day, +5 a week).'))
    dns = c.get('dns')
    if dns is None:
        add(False, 'DNS', 'No DNS result. Run hw-mailbox check_dns.py on the sending domain first.')
    else:
        for k in ('spf', 'dkim', 'dmarc'):
            add(dns.get(k), k.upper(), 'passes' if dns.get(k) else f'{k.upper()} is missing or wrong on the sending domain.')
    lst = c.get('list') or {}
    add(lst.get('verified'), 'verified list', 'list verified' if lst.get('verified') else 'Verify the addresses before sending.')
    if lst.get('bounceRate') is None:
        add(lst.get('verified'), 'bounces', 'first send, no bounce rate yet' if lst.get('verified') else 'No bounce rate and no verification: verify the list first.')
    else:
        br = float(lst['bounceRate'])
        add(br < MAX_BOUNCE, 'bounces', f'bounce rate {br:.1%}' + ('' if br < MAX_BOUNCE else f', at or above {MAX_BOUNCE:.0%}. Pause, clean the list, then resume.'))
    add(c.get('stopOnReply') is True, 'stop on reply', 'on' if c.get('stopOnReply') is True else 'Stop on reply is off or not given. Turn it on.')
    steps = c.get('steps') or []
    add(2 <= len(steps) <= 4, 'steps', f'{len(steps)} steps' + ('' if 2 <= len(steps) <= 4 else ' (use 2 to 4)'))
    leads = c.get('leads') or [{}]
    for i, s in enumerate(steps):
        n = i + 1
        # judge the email as it goes out: the longest, most linked version across the leads
        versions = [(render(s.get('subject', ''), l), render(s.get('body', ''), l)) for l in leads]
        subj, body = max(versions, key=lambda v: (len(LINK.findall(v[1])), words(v[1])))
        limit = STEP1_WORDS if i == 0 else FOLLOWUP_WORDS
        w = max(words(b) for _, b in versions)
        add(w <= limit, f'step {n} length', f'{w} words' + ('' if w <= limit else f', cut to {limit}'))
        if i > 0:
            add(s.get('delayDays', 0) >= 2, f'step {n} delay', f"{s.get('delayDays', 0)} days" + ('' if s.get('delayDays', 0) >= 2 else ', leave at least 2'))
        if subj or i == 0:
            ok = 0 < len(subj) <= SUBJECT_CHARS and not (subj.isupper() and len(subj) > 3)
            add(ok, f'step {n} subject', f'"{subj}"' + ('' if ok else f': under {SUBJECT_CHARS} characters, not all capitals'))
        spam = sorted({w for w, rx in SPAM for sv, bv in versions if rx.search(sv + ' ' + bv)})
        add(not spam, f'step {n} spam words', 'none' if not spam else 'remove: ' + ', '.join(spam))
        links = max(len(LINK.findall(b)) for _, b in versions)
        if i == 0:
            add(links <= 1, 'step 1 links', f'{links} link(s)' + ('' if links <= 1 else ', keep one at most'))
        if re.search(r'<img|!\[', body, re.I) or s.get('attachments'):
            add(False, f'step {n} images', 'Remove images and attachments.')
        add(has_way_out(body), f'step {n} way out', 'has a way out' if has_way_out(body) else 'Add a line like "reply no and I won\'t write again".')
    if steps:
        vars1 = {m.group(1) for m in VAR.finditer(steps[0].get('body', '') + steps[0].get('subject', ''))}
        add(vars1 - GENERIC_VARS, 'personal first line', 'step 1 uses ' + ', '.join(sorted(vars1 - GENERIC_VARS)) if vars1 - GENERIC_VARS else
            'Step 1 has no lead-specific variable. Add {{openingLine}} from the cited signal.')
    leads = c.get('leads') or []
    for i, s in enumerate(steps):
        for m in VAR.finditer(s.get('body', '') + ' ' + s.get('subject', '')):
            name, fallback = m.group(1), m.group(2)
            empty = [l for l in leads if not str(l.get(name, '')).strip()]
            if empty and not (fallback and fallback.strip()):
                add(False, f'step {i + 1} {{{{{name}}}}}', f'empty for {len(empty)} of {len(leads)} leads and no fallback.')
    return out


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('campaign'); p.add_argument('--json', action='store_true')
    a = p.parse_args(argv)
    res = check(json.load(open(a.campaign, encoding='utf-8')))
    if a.json:
        print(json.dumps([{'ok': ok, 'rule': r, 'message': m} for ok, r, m in res], indent=2, ensure_ascii=False))
    else:
        for ok, r, m in sorted(res, key=lambda x: x[0]):
            print(f"{'PASS' if ok else 'FIX '}  {r}: {m}")
        fixes = sum(not ok for ok, _, _ in res)
        print(f"\n{'Ready: nothing to fix.' if not fixes else f'{fixes} thing(s) to fix before sending.'}")
    return 0 if all(ok for ok, _, _ in res) else 1


if __name__ == '__main__':
    sys.exit(main())

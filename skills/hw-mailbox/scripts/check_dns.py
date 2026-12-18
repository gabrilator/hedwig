#!/usr/bin/env python3
"""Check SPF, DKIM and DMARC on a cold email sending domain. Standard library only.

Usage: check_dns.py DOMAIN [--main-domain example.com] [--provider google|microsoft|other] [--records records.json] [--json]
Lookups: `dig` when installed, else DNS over HTTPS. Exit code 1 when anything needs fixing.
"""
import argparse, json, shutil, subprocess, sys, urllib.parse, urllib.request

# The same selectors Hedwig tries (src/lib/server/dns.ts).
DKIM_SELECTORS = ['titan1', 'titan2', 'selector1', 'selector2', 'google', 'default', 'zoho', 'zmail', 'hostingermail-a',
                  'hostingermail-b', 'hostingermail-c', 's1-ionos', 's2-ionos', 'sig1', 'k1', 'k2', 's1', 's2', 'dkim',
                  'mail', 'mx', 'smtp', 'protonmail', 'fm1', 'fm2', 'mailo']
SPF_INCLUDE = {'google': 'include:_spf.google.com', 'microsoft': 'include:spf.protection.outlook.com', 'other': 'include:<your provider>'}


class Resolver:
    def __init__(self, records=None):
        self.records = records

    def txt(self, name):
        if self.records is not None:
            return list(self.records.get('txt', {}).get(name, []))
        if shutil.which('dig'):
            out = subprocess.run(['dig', '+short', 'TXT', name], capture_output=True, text=True, timeout=15).stdout
            return [''.join(part.strip('"') for part in line.split('" "')) for line in out.splitlines() if line.strip()]
        url = 'https://cloudflare-dns.com/dns-query?' + urllib.parse.urlencode({'name': name, 'type': 'TXT'})
        req = urllib.request.Request(url, headers={'accept': 'application/dns-json'})
        data = json.load(urllib.request.urlopen(req, timeout=15))
        return [a['data'].replace('" "', '').strip('"') for a in data.get('Answer', []) if a.get('type') == 16]

    def cname(self, name):
        if self.records is not None:
            return list(self.records.get('cname', {}).get(name, []))
        if shutil.which('dig'):
            out = subprocess.run(['dig', '+short', 'CNAME', name], capture_output=True, text=True, timeout=15).stdout
            return [l for l in out.splitlines() if l.strip()]
        url = 'https://cloudflare-dns.com/dns-query?' + urllib.parse.urlencode({'name': name, 'type': 'CNAME'})
        data = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'accept': 'application/dns-json'}), timeout=15))
        return [a['data'] for a in data.get('Answer', []) if a.get('type') == 5]


def check(domain, resolver, main_domain=None, provider='other'):
    d = domain.lower().strip('.')
    results = []  # (ok, label, message)
    if main_domain:
        same = d == main_domain.lower() or d.endswith('.' + main_domain.lower())
        results.append((not same, 'separate domain', 'sending from its own domain' if not same else
                        f'{d} is your main domain or under it. Buy a second domain for cold email.'))
    spf = [r for r in resolver.txt(d) if r.lower().startswith('v=spf1')]
    if not spf:
        results.append((False, 'SPF', f'Add a TXT record on {d}: v=spf1 {SPF_INCLUDE.get(provider, SPF_INCLUDE["other"])} -all'))
    elif len(spf) > 1:
        results.append((False, 'SPF', f'{d} has {len(spf)} SPF records. Merge them into one, or both fail.'))
    else:
        rec = spf[0]
        lookups = sum(rec.count(k) for k in ('include:', 'a:', 'mx', 'exists:', 'redirect='))
        if not rec.rstrip().endswith(('-all', '~all')):
            results.append((False, 'SPF', f'End the SPF record with -all (or ~all): {rec}'))
        elif lookups > 10:
            results.append((False, 'SPF', f'The SPF record needs {lookups} lookups; the limit is 10.'))
        else:
            results.append((True, 'SPF', rec))
    sel = next((s for s in DKIM_SELECTORS if any(('v=dkim1' in r.lower() or 'p=' in r.lower()) for r in resolver.txt(f'{s}._domainkey.{d}'))
                or resolver.cname(f'{s}._domainkey.{d}')), None)
    results.append((bool(sel), 'DKIM', f'found on selector {sel}' if sel else
                    'No DKIM key found. Copy the host name and value your mail provider shows into the DNS of ' + d +
                    ' (a custom selector is fine: check it with --records).'))
    dmarc = [r for r in resolver.txt(f'_dmarc.{d}') if r.lower().startswith('v=dmarc1')]
    if not dmarc:
        results.append((False, 'DMARC', f'Add a TXT record on _dmarc.{d}: v=DMARC1; p=none; rua=mailto:dmarc@{d}'))
    else:
        policy = next((p.split('=')[1].strip().lower() for p in dmarc[0].split(';') if p.strip().lower().startswith('p=')), None)
        if policy not in ('none', 'quarantine', 'reject'):
            results.append((False, 'DMARC', f'The DMARC record has no valid p= policy: {dmarc[0]}'))
        else:
            results.append((True, 'DMARC', f'policy {policy}' + (' (move to quarantine after a few clean weeks)' if policy == 'none' else '')))
    return results


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('domain'); p.add_argument('--main-domain'); p.add_argument('--provider', default='other', choices=SPF_INCLUDE)
    p.add_argument('--records'); p.add_argument('--json', action='store_true')
    a = p.parse_args(argv)
    resolver = Resolver(json.load(open(a.records)) if a.records else None)
    try:
        results = check(a.domain, resolver, a.main_domain, a.provider)
    except Exception as e:  # no network, no dig
        print(f'Could not look up DNS from this computer ({e}). Paste the records into a file and use --records.')
        return 2
    if a.json:
        print(json.dumps([{'ok': ok, 'check': c, 'message': m} for ok, c, m in results], indent=2))
    else:
        for ok, c, m in results:
            print(f"{'PASS' if ok else 'FIX '}  {c}: {m}")
    return 0 if all(ok for ok, _, _ in results) else 1


if __name__ == '__main__':
    sys.exit(main())

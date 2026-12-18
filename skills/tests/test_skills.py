"""Tests for the HW skills. Run from the repository root: python3 -m unittest discover -s skills/tests -v"""
import importlib.util, io, json, re, subprocess, sys, tempfile, unittest
from contextlib import redirect_stdout
from datetime import date, timedelta
from pathlib import Path

SKILLS = Path(__file__).resolve().parent.parent
REPO = SKILLS.parent
FIX = Path(__file__).resolve().parent / 'fixtures'
NAMES = ['hw-cold-email', 'hw-mailbox', 'hw-finder', 'hw-rating', 'hw-plan', 'hw-rules', 'hw-replies']


def load(skill, script):
    spec = importlib.util.spec_from_file_location(f'{skill}_{script}'.replace('-', '_'), SKILLS / skill / 'scripts' / f'{script}.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run(skill, script, *args):
    return subprocess.run([sys.executable, '-I', str(SKILLS / skill / 'scripts' / f'{script}.py'), *map(str, args)], capture_output=True, text=True)


rating = load('hw-rating', 'rate_leads')
finder = load('hw-finder', 'check_research')
mailbox = load('hw-mailbox', 'check_dns')
planner = load('hw-plan', 'plan_batches')
rules = load('hw-rules', 'check_campaign')
replies = load('hw-replies', 'results')
main = load('hw-cold-email', 'next_step')
TODAY = date(2026, 12, 18)


class Structure(unittest.TestCase):
    def frontmatter(self, name):
        text = (SKILLS / name / 'SKILL.md').read_text()
        m = re.match(r'^---\n(.*?)\n---\n', text, re.S)
        self.assertTrue(m, f'{name}: SKILL.md must start with a --- block')
        return dict(re.findall(r'^([a-z]+): (.*)$', m.group(1), re.M)), text

    def test_every_skill_is_valid(self):
        for name in NAMES:
            with self.subTest(name):
                fm, text = self.frontmatter(name)
                self.assertEqual(set(fm), {'name', 'description'})
                self.assertEqual(fm['name'], name, 'name must equal the folder name')
                self.assertRegex(name, r'^hw-[a-z0-9]+(-[a-z0-9]+)*$')
                self.assertLessEqual(len(name), 64)
                self.assertLess(len(fm['description']), 1024)
                self.assertNotRegex(fm['description'], r'[<>]')
                self.assertRegex(fm['description'], r'\bUse (when|after|before)')
                for script in re.findall(r'scripts/([a-z_]+\.py)', text):
                    self.assertTrue((SKILLS / name / 'scripts' / script).exists(), f'{name} names a missing script {script}')

    def test_main_skill_names_every_other_skill(self):
        _, text = self.frontmatter('hw-cold-email')
        for name in NAMES[1:]:
            self.assertIn(name, text)
        for key, step, skill, _ in main.STEPS:
            self.assertIn(skill, NAMES)

    def test_numbers_match_the_app(self):
        ramp = (REPO / 'src/lib/ramp.ts').read_text()
        start = int(re.search(r'RAMP_START = (\d+)', ramp).group(1))
        step = int(re.search(r'RAMP_STEP = (\d+)', ramp).group(1))
        default = int(re.search(r'dailyLimit: (\d+)', (REPO / 'src/lib/server/campaigns.ts').read_text()).group(1))
        self.assertEqual((planner.RAMP_START, planner.RAMP_STEP, planner.DEFAULT_LIMIT), (start, step, default))
        self.assertEqual(rules.MAX_DAILY, default)
        for name in ['hw-cold-email', 'hw-mailbox']:
            text = (SKILLS / name / 'SKILL.md').read_text()
            self.assertIn(f'{default} sends a day', text.replace('**', ''))
            self.assertIn(f'from {start}', text)
        app_selectors = re.findall(r"'([a-z0-9-]+)'", re.search(r'DKIM_SELECTORS = \[(.*?)\]', (REPO / 'src/lib/server/dns.ts').read_text()).group(1))
        self.assertEqual(mailbox.DKIM_SELECTORS, app_selectors)

    def test_no_real_names_in_fixtures(self):
        for f in FIX.glob('*'):
            for d in re.findall(r'https?://([^/\s"]+)', f.read_text()):
                self.assertTrue(d.endswith(('example.com', 'example.org', 'example.net')), f'{f.name}: {d} is not an example domain')


class Rating(unittest.TestCase):
    leads = json.loads((FIX / 'leads.json').read_text())

    def rated(self):
        return {r['company']: r for r in (rating.rate(l, TODAY) for l in self.leads)}

    def test_all_seven_signals_give_five(self):
        r = self.rated()['Seven Signals Bakery']
        self.assertEqual((r['fitScore'], r['tier'], r['signalsCounted']), (5, 'A', 7))
        self.assertEqual(len(r['sources']), 7)
        self.assertIn('Hiring', r['fitReason'])

    def test_three_is_the_minimum(self):
        r = self.rated()
        self.assertEqual(r['Two Signals Studio']['tier'], 'C')
        self.assertIn('2 of 3', r['Two Signals Studio']['fitReason'])
        self.assertEqual(r['Three Signals Dental']['signalsCounted'], 3)
        self.assertNotIn('Not enough', r['Three Signals Dental']['fitReason'])

    def test_no_source_no_point(self):
        r = self.rated()['No Links Agency']
        self.assertEqual(r['signalsCounted'], 0)
        self.assertEqual(r['tier'], 'C')
        self.assertTrue(any('no source link' in n for n in r['notes']))

    def test_old_trigger_does_not_count(self):
        r = self.rated()['Old News Gym']
        self.assertTrue(any('older than 90 days' in n for n in r['notes']))
        self.assertNotEqual(r['tier'], 'A')

    def test_guesses_count_half_and_say_so(self):
        r = self.rated()['Guessing Garage']
        self.assertIn('guess', r['fitReason'])
        full = dict(self.leads[[l['company'] for l in self.leads].index('Guessing Garage')])
        sure = {k: {**v, 'origin': 'observed'} for k, v in full['signals'].items()}
        self.assertGreaterEqual(rating.rate({**full, 'signals': sure}, TODAY)['fitScore'], r['fitScore'])

    def test_excluded_is_c(self):
        self.assertEqual(self.rated()['Current Customer Ltd']['tier'], 'C')

    def test_tier_a_needs_a_trigger(self):
        r = self.rated()['No Trigger Co']
        self.assertGreaterEqual(r['fitScore'], 4)
        self.assertEqual(r['tier'], 'B')

    def test_cli_json_and_csv(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / 'rated.csv'
            p = run('hw-rating', 'rate_leads', FIX / 'leads.json', '--out', out, '--today', '2026-12-18')
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertIn('8 leads', p.stderr)
            self.assertIn('fitScore', out.read_text().splitlines()[0])
            p2 = run('hw-rating', 'rate_leads', FIX / 'leads.csv', '--today', '2026-12-18')
            self.assertEqual(p2.returncode, 0, p2.stderr)
            rows = json.loads(p2.stdout)
            self.assertEqual((rows[0]['company'], rows[0]['tier'], rows[0]['signalsCounted']), ('Csv Cafe', 'B', 3))
            self.assertIn('Not enough evidence: 1 of 3', rows[1]['fitReason'])
            self.assertNotEqual(run('hw-rating', 'rate_leads', FIX / 'leads.json', '--min-signals', '2').returncode, 0)


class Finder(unittest.TestCase):
    def test_clean_table_passes(self):
        self.assertEqual(finder.check(json.loads((FIX / 'research_ok.json').read_text())), [])

    def test_bad_table_lists_each_problem(self):
        problems = finder.check(finder.read(str(FIX / 'research_bad.json')))
        text = '\n'.join(problems)
        for needle in ["'trigger' has no source link", 'same domain', "'website' is missing", 'a name alone', 'YYYY-MM-DD', "say 'guess'"]:
            self.assertIn(needle, text)

    def test_cli_exit_codes(self):
        self.assertEqual(run('hw-finder', 'check_research', FIX / 'research_ok.json').returncode, 0)
        self.assertEqual(run('hw-finder', 'check_research', FIX / 'research_bad.json').returncode, 1)


class Mailbox(unittest.TestCase):
    def results(self, records, **kw):
        return {c: (ok, m) for ok, c, m in mailbox.check('getexample.com', mailbox.Resolver(records), **kw)}

    def test_good_domain_passes(self):
        r = self.results(json.loads((FIX / 'dns_good.json').read_text()), main_domain='example.com')
        self.assertTrue(all(ok for ok, _ in r.values()), r)
        self.assertIn('selector google', r['DKIM'][1])

    def test_missing_records_say_what_to_add(self):
        r = self.results({'txt': {}}, provider='google')
        self.assertFalse(r['SPF'][0]); self.assertIn('include:_spf.google.com', r['SPF'][1])
        self.assertFalse(r['DKIM'][0]); self.assertFalse(r['DMARC'][0]); self.assertIn('_dmarc.getexample.com', r['DMARC'][1])

    def test_two_spf_records_fail(self):
        r = self.results({'txt': {'getexample.com': ['v=spf1 include:_spf.google.com -all', 'v=spf1 include:spf.protection.outlook.com -all']}})
        self.assertIn('2 SPF records', r['SPF'][1])

    def test_spf_without_all_and_main_domain(self):
        r = mailbox.check('example.com', mailbox.Resolver({'txt': {'example.com': ['v=spf1 include:_spf.google.com']}}), main_domain='example.com')
        r = {c: (ok, m) for ok, c, m in r}
        self.assertFalse(r['separate domain'][0]); self.assertFalse(r['SPF'][0])

    def test_dkim_by_cname(self):
        r = self.results({'txt': {}, 'cname': {'selector1._domainkey.getexample.com': ['selector1-getexample-com._domainkey.example.onmicrosoft.com']}})
        self.assertTrue(r['DKIM'][0])

    def test_cli(self):
        self.assertEqual(run('hw-mailbox', 'check_dns', 'getexample.com', '--records', FIX / 'dns_good.json').returncode, 0)
        p = run('hw-mailbox', 'check_dns', 'getexample.com', '--records', FIX / 'dns_bad.json')
        self.assertEqual(p.returncode, 1); self.assertIn('FIX', p.stdout)


class Plan(unittest.TestCase):
    def test_ramp_matches_the_app(self):
        start = date(2026, 12, 1)
        expect = {0: 10, 6: 10, 7: 15, 14: 20, 21: 25, 28: 30, 70: 30}
        for days, n in expect.items():
            self.assertEqual(planner.effective_limit(30, start, start + timedelta(days=days)), n)
        self.assertEqual(planner.effective_limit(12, start, start + timedelta(days=28)), 12)
        self.assertEqual(planner.effective_limit(30, start, start, ramp=False), 30)

    def test_ramp_against_typescript(self):
        """Run the app's own effectiveDailyLimit when node and tsx are installed."""
        tsx = REPO / 'node_modules/.bin/tsx'
        if not tsx.exists():
            self.skipTest('npm install first to compare with src/lib/ramp.ts')
        code = "import {effectiveDailyLimit} from './src/lib/ramp.ts'; const s=new Date('2026-12-01T00:00:00Z'); console.log(JSON.stringify([0,6,7,13,14,21,27,28,35,100].map(d=>effectiveDailyLimit({dailyLimit:30,ramp:{enabled:true,startedAt:s}}, new Date(s.getTime()+d*864e5)))))"
        out = subprocess.run([str(tsx), '-e', code], cwd=REPO, capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        s = date(2026, 12, 1)
        self.assertEqual(json.loads(out.stdout), [planner.effective_limit(30, s, s + timedelta(days=d)) for d in [0, 6, 7, 13, 14, 21, 27, 28, 35, 100]])

    def test_capacity_is_never_exceeded_and_everyone_gets_every_step(self):
        boxes = [{'rampStarted': date(2026, 12, 1)}, {'rampStarted': date(2026, 12, 21)}]
        r = planner.plan(240, 3, boxes, date(2026, 12, 21))
        self.assertEqual(r['enrolled'], 240); self.assertEqual(r['left'], 0)
        self.assertEqual(sum(w['newLeads'] for w in r['weeks']), 240)
        self.assertEqual(sum(w['followUps'] for w in r['weeks']), 480)
        for w in r['weeks']:
            self.assertLessEqual(w['newLeads'] + w['followUps'], w['capacity'])

    def test_one_new_mailbox_first_week(self):
        r = planner.plan(1000, 3, [{'rampStarted': date(2026, 12, 21)}], date(2026, 12, 21), max_weeks=1)
        self.assertEqual(r['weeks'][0]['capacity'], 50)  # 10 a day, Monday to Friday
        self.assertLessEqual(r['weeks'][0]['newLeads'], 50)

    def test_cli(self):
        p = run('hw-plan', 'plan_batches', '--leads', '60', '--steps', '3', '--mailbox', '2026-12-01', '--start', '2026-12-21')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('60 of 60 leads started', p.stdout)


class Rules(unittest.TestCase):
    def test_good_campaign_is_ready(self):
        res = rules.check(json.loads((FIX / 'campaign_good.json').read_text()))
        self.assertEqual([r for r in res if not r[0]], [])

    def test_bad_campaign_lists_every_fix(self):
        res = rules.check(json.loads((FIX / 'campaign_bad.json').read_text()))
        bad = {r for ok, r, _ in res if not ok}
        for rule in ['separate domain', 'daily limit', 'ramp', 'DKIM', 'verified list', 'bounces', 'step 1 length', 'step 1 subject',
                     'step 1 spam words', 'step 1 links', 'step 1 way out', 'step 2 delay', 'personal first line', 'step 1 {{firstName}}']:
            self.assertIn(rule, bad)

    def test_fallback_fills_a_variable(self):
        c = json.loads((FIX / 'campaign_good.json').read_text())
        c['leads'].append({'companyName': 'Example Shop', 'openingLine': 'Saw the new shop'})
        for step in c['steps']:
            step['body'] = step['body'].replace('{{firstName}}', '{{firstName | there}}')
        self.assertTrue(any(not ok for ok, *_ in rules.check({**c, 'steps': json.loads((FIX / 'campaign_good.json').read_text())['steps']})))
        self.assertEqual([r for r in rules.check(c) if not r[0]], [])

    def test_cli_exit_codes(self):
        self.assertEqual(run('hw-rules', 'check_campaign', FIX / 'campaign_good.json').returncode, 0)
        p = run('hw-rules', 'check_campaign', FIX / 'campaign_bad.json')
        self.assertEqual(p.returncode, 1); self.assertIn('to fix before sending', p.stdout)


class Replies(unittest.TestCase):
    def test_healthy_campaign(self):
        r = replies.analyse(json.loads((FIX / 'stats_good.json').read_text()), {'meeting': 2, 'interested': 3})
        self.assertEqual(r['changes'], [])
        self.assertEqual([s['step'] for s in r['steps']], [1, 2, 3])
        self.assertAlmostEqual(r['steps'][0]['replyRate'], 12 / 300)

    def test_problems_in_order(self):
        r = replies.analyse(json.loads((FIX / 'stats_bad.json').read_text()), {'meeting': 0, 'interested': 0})
        self.assertTrue(r['changes'][0].startswith('Bounces'))
        joined = ' '.join(r['changes'])
        self.assertIn('Step 2', joined); self.assertIn('unsubscribed', joined)
        self.assertIn('Step 3: 150 sends and no reply', joined)
        self.assertIn('Fix the list or the offer', joined)

    def test_cli(self):
        p = run('hw-replies', 'results', FIX / 'stats_good.json')
        self.assertEqual(p.returncode, 0, p.stderr); self.assertIn('no change needed', p.stdout)


class FoundInRealRuns(unittest.TestCase):
    """Bugs two real runs found (a real lead search on Canadian companies, and a full campaign plan)."""

    def lead(self, **signals):
        return {'company': 'Example', 'signals': {k: {'value': k, 'source': f'https://example.com/{k}', **v} for k, v in signals.items()}}

    def test_half_rounds_up(self):
        # 7.5 points of 12: 1 + 2.5 must be 4, not 3 (Python's round() gives 2)
        r = rating.rate(self.lead(trigger={'date': '2026-12-01'}, icp_fit={}, pain={}, decision_maker={'origin': 'inferred'}), TODAY)
        self.assertEqual(r['fitScore'], 4)
        self.assertEqual(r['signalKeys'], ['trigger', 'icp_fit', 'decision_maker', 'pain'])

    def test_one_job_post_is_one_signal(self):
        lead = self.lead(trigger={'date': '2026-12-10'}, icp_fit={}, recent_activity={'date': '2026-12-10'})
        lead['signals']['recent_activity']['source'] = lead['signals']['trigger']['source']
        r = rating.rate(lead, TODAY)
        self.assertEqual(r['signalsCounted'], 2)
        self.assertTrue(any('same page' in n for n in r['notes']))

    def test_future_date_message(self):
        r = rating.rate(self.lead(trigger={'date': '2027-03-01'}), TODAY)
        self.assertTrue(any('not a past' in n for n in r['notes']))

    def test_decision_maker_as_company_fact_and_column_origins(self):
        ok = [{'companyName': 'A', 'website': 'https://a.example.com', 'decisionMaker': 'Ana, owner', 'decisionMakerSource': 'https://example.com/a/team',
               'employees': '10', 'employeesSource': 'https://example.com/a/about', 'origins': {'employees': 'inferred'}, 'notes': 'guess: size'}]
        self.assertEqual(finder.check(ok), [])
        ok[0]['notes'] = ''
        self.assertTrue(any("say 'guess'" in x for x in finder.check(ok)))
        ok[0]['decisionMakerSource'] = ''
        self.assertTrue(any("'decisionMaker' has no source" in x for x in finder.check(ok)))

    def test_variables_are_checked_filled_in(self):
        c = json.loads((FIX / 'campaign_good.json').read_text())
        c['leads'][0]['openingLine'] = 'Act now! ' + ' '.join(['word'] * 120) + ' https://example.com/x https://example.com/y'
        bad = {r for ok, r, _ in rules.check(c) if not ok}
        self.assertTrue({'step 1 length', 'step 1 links', 'step 1 spam words'} <= bad, bad)

    def test_way_out_must_not_be_negated_and_cash_flow_is_fine(self):
        c = json.loads((FIX / 'campaign_good.json').read_text())
        c['steps'][2]['body'] = "Should I stop? Don't reply no."
        c['steps'][1]['body'] = c['steps'][1]['body'].replace('one number', 'your cash flow, one number')
        bad = {r for ok, r, _ in rules.check(c) if not ok}
        self.assertEqual(bad, {'step 3 way out'})

    def test_missing_settings_are_not_assumed(self):
        c = json.loads((FIX / 'campaign_good.json').read_text())
        del c['stopOnReply']; del c['mailboxes'][0]['dailyLimit']; del c['list']['bounceRate']; c['list']['verified'] = False
        bad = {r for ok, r, _ in rules.check(c) if not ok}
        self.assertTrue({'stop on reply', 'daily limit', 'bounces', 'verified list'} <= bad, bad)

    def test_mid_week_start_four_steps_and_days_off_never_overbook(self):
        boxes = [{'rampStarted': date(2026, 11, 1)}, {'rampStarted': date(2026, 12, 14)}]
        for start in [date(2026, 12, 21), date(2026, 12, 23), date(2026, 12, 25)]:
            for steps in (3, 4):
                with self.subTest(start=start, steps=steps):
                    skip = [date(2026, 12, 25), date(2027, 1, 1)]
                    # replay the plan day by day and count what really goes out
                    r = planner.plan(180, steps, boxes, start, skip=skip)
                    self.assertEqual(r['left'], 0)
                    self.assertEqual(sum(w['followUps'] for w in r['weeks']), 180 * (steps - 1))
                    for w in r['weeks']:
                        self.assertLessEqual(w['newLeads'] + w['followUps'], w['capacity'])

    def test_daily_capacity_holds_every_day(self):
        boxes = [{'rampStarted': date(2026, 12, 23)}, {'rampStarted': date(2026, 10, 1), 'limit': 25}]
        for steps in (2, 3, 4):
            r = planner.plan(300, steps, boxes, date(2026, 12, 23), skip=[date(2026, 12, 25), date(2027, 1, 1)])
            self.assertEqual(r['left'], 0)
            self.assertNotIn('2026-12-25', [d['day'] for d in r['days']])
            for d in r['days']:
                self.assertLessEqual(d['sends'], d['capacity'], d)
            self.assertEqual(sum(d['sends'] for d in r['days']), 300 * steps)

class Main(unittest.TestCase):
    def test_nothing_starts_at_the_domain(self):
        self.assertEqual(main.next_step({}), {'step': 1, 'skill': 'hw-mailbox', 'missing': 'a separate sending domain'})

    def test_scored_list_starts_at_planning(self):
        have = dict.fromkeys(['domain', 'dns', 'mailboxes', 'icp', 'list', 'sources', 'scored'], 'yes')
        self.assertEqual(main.next_step(have)['skill'], 'hw-plan')

    def test_unsure_counts_as_missing(self):
        have = dict.fromkeys(['domain', 'mailboxes', 'icp'], 'yes'); have['dns'] = 'unsure'
        self.assertEqual(main.next_step(have)['skill'], 'hw-mailbox')

    def test_launch_waits_for_a_yes_then_results(self):
        have = dict.fromkeys([k for k, *_ in main.STEPS if k != 'launched'], 'yes')
        self.assertEqual(main.next_step(have)['missing'], "the user's yes to start")
        have['launched'] = 'yes'
        self.assertEqual(main.next_step(have)['skill'], 'hw-replies')

    def test_typos_are_refused(self):
        with self.assertRaises(ValueError):
            main.next_step({'domain': 'yse'})
        self.assertEqual(main.next_step({'domain': 'not sure'})['skill'], 'hw-mailbox')
        self.assertEqual(run('hw-cold-email', 'next_step', '--domain', 'yse').returncode, 2)

    def test_cli(self):
        p = run('hw-cold-email', 'next_step', '--domain', 'yes', '--dns', 'yes', '--mailboxes', 'yes', '--icp', 'yes')
        self.assertIn('hw-finder', p.stdout)


if __name__ == '__main__':
    unittest.main()

"""Tests for scripts/audit-dossier-integrity.py. All records are invented; PMIDs 9000000x do not name real papers.

Runs through `pnpm test:validators` (dossier-integrity.test.mjs), or directly:
  python3 test-validators/dossier_integrity_test.py
"""
import collections
import contextlib
import csv
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from unittest import mock

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('audit', os.path.join(HERE, '..', 'scripts', 'audit-dossier-integrity.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

TITLES = {
    '90000001': 'Fantasium intake and sleep quality in adults',
    '90000002': 'Fantasium against placebo for grip strength',
    '90000003': 'Sewage sludge composition in coastal towns',
}
TYPES = {'90000001': ['Randomized Controlled Trial'], '90000002': ['Meta-Analysis'], '90000003': ['Journal Article']}


def truth(p, **kw):
    return {'title': TITLES[p], 'year': 2020, 'doi': f'10.5555/{p}', 'authors': ['Muster A'], 'pubtypes': TYPES[p], **kw}


def record(p, **kw):
    return {'id': f'pmid-{p}', 'pmid': p, 'title': TITLES[p], 'authors': 'Muster A, Beispiel B', 'year': 2020, 'study_type': 'RCT', **kw}


class Fixture(unittest.TestCase):
    """A tiny repository: one clean dossier `fantasium` with two studies and one product."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.root = os.path.join(self.tmp, 'repo')
        self.meta = {p: truth(p) for p in TITLES}
        self.write('data/scripts/generate-from-source.ts',
                   "const STUDY_TYPE_TO_EVIDENCE: Record<string, string> = {\n 'RCT': 'human_rct',\n 'Clinical Trial': 'human_rct',\n 'Meta-Analysis': 'meta_analysis',\n};\n")
        self.write('data/audit/fulltext-links.json', {'rows': [{'pmid': p, 'title': t, 'year': 2020, 'doi': f'10.5555/{p}'} for p, t in TITLES.items()]})
        self.study('90000001')
        self.study('90000002', study_type='Meta-Analysis')
        self.dossier('fantasium')
        self.product('fantasium-a', ['fantasium'])

    def write(self, path, data):
        full = os.path.join(self.root, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, 'w', encoding='utf8') as fh:
            fh.write(data if isinstance(data, str) else json.dumps(data) if path.endswith('.json') else yaml.safe_dump(data))

    def study(self, p, **kw):
        self.write(f'data/sources/studies/pmid-{p}.yaml', record(p, **kw))

    def page(self, slug, studies, body='Text.'):
        for base in ('src/content/ingredients', 'src/content/en/ingredients'):
            self.write(f'{base}/{slug}.mdx', '---\n' + yaml.safe_dump({'key_studies': studies}) + f'---\n{body}\n')

    def dossier(self, slug, pmids=('90000001', '90000002'), page=None, finding='No numbers here.', relations=(), **meta):
        based = [{'relation': 'basiert_auf_studie', 'target': f'studie-{p}'} for p in pmids]
        self.write(f'data/sources/ingredients/{slug}.yaml', {
            'meta': {'title': {'de': slug.title(), 'en': slug.title()}, 'evidenceLevel': '1', 'safety_rating': 'caution', **meta},
            'key_studies': [{'ref': f'pmid-{p}', 'finding': {'de': finding, 'en': finding}} for p in pmids],
            'relations': based + list(relations), 'locales': {x: {'body': 'Text.', 'evidenceSummary': 'Text.'} for x in ('de', 'en')}})
        self.write(f'data/relations/by-entity/{slug}.json', {'relations': based})
        self.page(slug, page if page is not None else [record(p) for p in pmids])

    def product(self, pid, contained, evidence=8, other=8, **meta):
        keys = [k for k, _ in audit.SCORE_WEIGHTS]
        self.write(f'data/sources/products/{pid}.yaml', {
            'meta': {'ingredient': contained[0], 'containedIngredients': [{'slug': s} for s in contained], **meta},
            'ratings': {k: {'score': evidence if k == 'evidenceForIngredient' else other} for k in keys}})

    def run_audit(self, metadata=True):
        repo = audit.Repo(self.root)
        if metadata:
            repo.add_metadata(self.meta)
        return repo, audit.run(repo)

    def codes(self, result, prefix=''):
        return sorted({f['code'].split('-')[0] for f in result['findings'] if f['code'].startswith(prefix)})

    def found(self, result, code):
        return [f for f in result['findings'] if f['code'].startswith(code + '-')]

    def states(self, result, area):
        return dict(collections.Counter(r['state'] for r in result['coverage'].records if r['area'] == area))

    def cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = audit.main(['--root', self.root, *args])
            except SystemExit as e:
                code = e.code
        return code, out.getvalue(), err.getvalue()

    def metadata_file(self):
        path = os.path.join(self.tmp, 'meta.json')
        with open(path, 'w', encoding='utf8') as fh:
            json.dump(self.meta, fh)
        return path

    def git_init(self):
        self.write('.gitignore', 'reports/\naudit-private/\n')
        subprocess.run(['git', 'init', '-q', self.root], check=True)

    def files(self):
        return {os.path.join(d, f) for d, dirs, fs in os.walk(self.root) for f in fs if '.git' not in d.split(os.sep)}


class RegressionQueue(Fixture):
    def test_reviewed_dossier_is_checked_and_ranked(self):
        self.dossier('nochmal', page=[{**record('90000001'), 'pmid': '90000003'}])
        self.dossier('ruhig')
        with mock.patch.dict(audit.PRIOR_REVIEWS, {'nochmal': [7], 'ruhig': [8]}, clear=True):
            repo, result = self.run_audit()
            rows = audit.queue(repo, result)
        self.assertEqual([(r['track'], r['rank'], r['dossier']) for r in rows],
                         [('first-review', 1, 'fantasium'), ('regression', 1, 'nochmal'), ('regression', 2, 'ruhig')])
        self.assertGreater(rows[1]['high_risk_signals'], 0)
        self.assertEqual(rows[1]['prior_review_prs'], '#7')
        self.assertTrue(all(f['prior_review'] for f in self.found(result, 'A1')))

    def test_every_dossier_is_in_one_track(self):
        self.dossier('zweitium')
        repo, result = self.run_audit()
        self.assertEqual(sorted(r['dossier'] for r in audit.queue(repo, result)), sorted(repo.ingredients))

    def test_empty_queue_has_only_a_header(self):
        path = os.path.join(self.tmp, 'queue.csv')
        audit.write_queue(path, [])
        with open(path, encoding='utf8') as fh:
            self.assertEqual(list(csv.reader(fh)), [audit.QUEUE_FIELDS])


class PrivateOutput(Fixture):
    def setUp(self):
        super().setUp()
        self.git_init()

    def refused(self, path):
        with self.assertRaises(audit.UnsafeOutput):
            audit.private_path(path)

    def test_defaults_are_private(self):
        code, out, _ = self.cli('--metadata', self.metadata_file(), '--details', '--queue', '--summary')
        self.assertEqual(code, 0)
        base = os.path.join(self.root, 'reports/integrity-audit')
        self.assertEqual(sorted(os.listdir(base)), ['details.json', 'queue.csv', 'summary.json'])
        self.assertNotIn(TITLES['90000001'], out)
        status = subprocess.run(['git', 'status', '--porcelain'], cwd=self.root, capture_output=True, text=True, check=True).stdout
        self.assertNotIn('reports', status)

    def test_tracked_places_are_refused_before_any_work(self):
        before = self.files()
        for flag in ('--details', '--queue', '--summary', '--fetch-pubmed'):
            with mock.patch.object(audit.urllib.request, 'urlopen', side_effect=AssertionError('network used')):
                code, _, err = self.cli(flag, os.path.join(self.root, 'data/audit/out.json'))
            self.assertEqual(code, 2, flag)
            self.assertIn('inside a Git repository', err)
        self.assertEqual(self.files(), before)

    def test_path_tricks_are_refused(self):
        os.makedirs(os.path.join(self.root, 'reports'))
        self.refused(os.path.join(self.root, 'reports/../data/x.json'))
        self.refused(os.path.join(self.root, 'src/reports/x.json'))
        self.refused(os.path.join(self.root, 'reports'))
        os.symlink(os.path.join(self.root, 'data'), os.path.join(self.root, 'reports/link'))
        self.refused(os.path.join(self.root, 'reports/link/x.json'))
        os.symlink(os.path.join(self.root, 'data/x.json'), os.path.join(self.root, 'reports/file.json'))
        self.refused(os.path.join(self.root, 'reports/file.json'))
        os.symlink(self.root, os.path.join(self.tmp, 'outside'))
        self.refused(os.path.join(self.tmp, 'outside/x.json'))

    def test_needs_an_ignore_rule_and_an_untracked_file(self):
        path = os.path.join(self.root, 'reports/x.json')
        self.assertEqual(audit.private_path(path), path)
        self.write('reports/x.json', {})
        subprocess.run(['git', 'add', '-f', 'reports/x.json'], cwd=self.root, check=True)
        self.refused(path)
        self.write('.gitignore', '')
        self.refused(os.path.join(self.root, 'reports/y.json'))

    def test_missing_git_refuses(self):
        with mock.patch.object(audit.subprocess, 'run', side_effect=OSError):
            self.refused(os.path.join(self.root, 'reports/x.json'))

    def test_worktree_with_git_file(self):
        tree = os.path.join(self.tmp, 'tree')
        os.makedirs(tree)
        with open(os.path.join(tree, '.git'), 'w', encoding='utf8') as fh:
            fh.write('gitdir: /nowhere\n')
        self.refused(os.path.join(tree, 'x.json'))
        self.refused(os.path.join(tree, 'reports/x.json'))

    def test_outside_a_repository_is_allowed(self):
        path = os.path.join(self.tmp, 'private/x.json')
        audit.write_json(path, {'a': 1})
        self.assertEqual(os.listdir(os.path.dirname(path)), ['x.json'])

    def test_same_file_twice_is_refused(self):
        same = os.path.join(self.tmp, 'same')
        self.assertEqual(self.cli('--details', same, '--queue', same)[0], 2)
        meta = self.metadata_file()
        self.assertEqual(self.cli('--metadata', meta, '--details', meta)[0], 2)
        with open(meta, encoding='utf8') as fh:
            self.assertEqual(json.load(fh), self.meta)

    def test_failed_write_keeps_the_old_file(self):
        path = os.path.join(self.tmp, 'x.json')
        audit.write_json(path, {'old': 1})
        def broken(fh):
            fh.write('half')
            raise RuntimeError
        with self.assertRaises(RuntimeError):
            audit.write_private(path, broken)
        with open(path, encoding='utf8') as fh:
            self.assertEqual(json.load(fh), {'old': 1})
        self.assertFalse([f for f in os.listdir(self.tmp) if f.startswith('.audit-')])


class CitationIdentity(Fixture):
    def status(self, claimed, known):
        return audit.identity(claimed, known)['status']

    def test_same_author_does_not_excuse_another_title(self):
        v = audit.identity(record('90000001'), truth('90000003'))
        self.assertEqual((v['status'], v['first_author']), ('conflict', 'agrees'))

    def test_doi(self):
        a = record('90000001', url='https://doi.org/10.5555/90000001')
        self.assertEqual(audit.identity(a, truth('90000001'))['doi'], 'agrees')
        self.assertEqual(self.status(a, truth('90000001', doi='10.5555/other')), 'doi-conflict')
        self.assertEqual(self.status({'doi': 'doi:10.5555/ABC'}, {'doi': 'https://doi.org/10.5555/abc'}), 'match')
        self.assertEqual(self.status({'doi': '10.5555/abc'}, {'doi': '10.5555/abd'}), 'conflict')
        self.assertEqual(audit.normal_doi('https://doi.org/10.5555/ABC.'), '10.5555/abc')

    def test_partial_title_needs_a_person_unless_author_agrees(self):
        claimed = {'title': 'Fantasium intake improves memory', 'authors': 'Andere C'}
        known = {'title': 'Fantasium intake and sleep quality', 'authors': ['Muster A']}
        self.assertEqual(self.status(claimed, known), 'uncertain')
        self.assertEqual(self.status({**claimed, 'authors': 'Muster A'}, known), 'match')

    def test_missing_metadata_is_not_a_conflict(self):
        for known in (None, {}, {'title': '', 'error': 'not found'}):
            self.assertEqual(self.status(record('90000001'), known), 'unverifiable')
        self.assertEqual(self.status({'title': ''}, truth('90000001')), 'unverifiable')

    def test_three_kinds_stay_apart_in_the_audit(self):
        self.study('90000003', title='Fantasium for heart health')
        self.write('data/sources/studies/pmid-90000009.yaml', record('90000001', id='pmid-90000009', pmid='90000009'))
        self.dossier('fantasium', pmids=('90000001', '90000003', '90000009'), page=[])
        self.study('90000001', doi='10.5555/other')
        _, result = self.run_audit()
        kinds = {f['code'].split('-')[0]: (f['kind'], f['pmid']) for f in result['findings'] if f['code'].startswith(('A10-', 'A11-', 'A7-', 'A8-'))}
        self.assertEqual(kinds, {'A10': ('confirmed-conflict', '90000003'), 'A11': ('confirmed-conflict', '90000001'),
                                 'A7': ('unavailable', '90000009'), 'A8': ('heuristic', '90000003')})

    def test_page_conflict_and_metadata_sources_against_each_other(self):
        self.dossier('fantasium', page=[{**record('90000001'), 'pmid': '90000003'}])
        self.meta['90000002']['title'] = 'Entirely different words appear now'
        _, result = self.run_audit()
        self.assertEqual({f['pmid'] for f in self.found(result, 'A1')}, {'90000003'})
        self.assertEqual(result['counters']['metadata:inventory-vs-pubmed:conflict'], 1)

    def test_doi_only_registry_record(self):
        self.write('data/sources/studies/doi-x.yaml', {'id': 'doi-x', 'title': TITLES['90000003'], 'doi': '10.5555/90000001'})
        _, result = self.run_audit()
        self.assertEqual(result['counters']['identity:registry:conflict'], 1)


class EvidenceClassification(Fixture):
    def test_designs(self):
        for expected, args in {
            'meta_analysis': ('Review', ['Meta-Analysis', 'Systematic Review'], ''),
            'systematic_review': ('Systematic Review', None, 'Systematic review of randomized trials'),
            'randomized_trial': ('Clinical Trial', ['Randomized Controlled Trial'], ''),
            'uncontrolled_trial': ('Clinical Trial', ['Clinical Trial'], 'An open-label single-arm trial'),
            'nonrandomized_trial': ('Clinical Trial', None, 'A non-randomized comparison'),
            'trial_design_unclear': ('Clinical Trial Phase II', ['Clinical Trial, Phase II'], 'Fantasium in adults'),
            'observational': ('Observational Study', None, ''),
            'narrative_review': ('Review', ['Review'], ''),
            'preclinical': ('RCT', None, 'Fantasium in mice'),
            'protocol': ('RCT', ['Clinical Trial Protocol'], ''),
            'retracted': ('RCT', ['Randomized Controlled Trial', 'Retracted Publication'], ''),
            'unclassified': ('Journal Article', ['Journal Article'], 'Fantasium'),
        }.items():
            self.assertEqual(audit.classify_study(*args), expected)

    def test_counts_never_confirm_a_level(self):
        signals = lambda level, **k: audit.evidence_signals(level, collections.Counter(k))
        self.assertEqual(signals(1, randomized_trial=50, meta_analysis=9), ['C4-level-1-2-strength-not-assessed'])
        self.assertIn('C1-level-1-2-few-randomized-sources', signals(1, uncontrolled_trial=9, trial_design_unclear=9))
        self.assertEqual(signals(1, systematic_review=1), ['C4-level-1-2-strength-not-assessed', 'C2-level-1-no-meta-analysis'])
        self.assertEqual(signals(5, uncontrolled_trial=1), ['C3-level-4-5-with-human-trials'])
        self.assertEqual(signals(3, randomized_trial=1), [])
        self.assertEqual(signals(None), [])
        self.assertEqual({audit.CHECKS[c][1] for c in audit.CHECKS if c.startswith('C')}, {'review-candidate'})

    def test_wrong_paper_does_not_count_as_a_trial(self):
        self.study('90000003', title='Fantasium randomized trial for heart health')
        self.dossier('fantasium', pmids=('90000001', '90000003'))
        _, result = self.run_audit()
        self.assertEqual(self.found(result, 'C1')[0]['listed_designs'], {'randomized_trial': 1, 'wrong_paper': 1})

    def test_mapping_is_read_from_either_place(self):
        self.study('90000001', study_type='Clinical Trial')
        self.assertEqual(self.codes(self.run_audit()[1], 'B'), ['B1'])
        self.write('src/lib/study-types.ts', "export const STUDY_TYPE_TO_EVIDENCE = {\n 'RCT': 'human_rct',\n 'Clinical Trial': 'human_trial',\n};\n")
        self.assertEqual(self.codes(self.run_audit()[1], 'B'), ['B3'])
        self.study('90000001')
        self.meta['90000001']['pubtypes'] = ['Clinical Trial']
        self.assertEqual(self.codes(self.run_audit()[1], 'B'), ['B2'])


class ProductScoring(Fixture):
    def test_signal(self):
        code = lambda *a: audit.product_evidence_signal(*a)[:2]
        self.assertEqual(code(7, [3]), ('H1-product-score-above-heuristic-cap', 'single'))
        self.assertEqual(code(6, [3]), (None, 'single'))
        self.assertEqual(code(9, [1, 4]), ('H5-combination-evidence-not-established', 'combination'))
        self.assertEqual(code(9, [2, 4]), ('H1-product-score-above-heuristic-cap', 'combination'))
        self.assertEqual(code(5, [1], 1), ('H5-combination-evidence-not-established', 'combination'))
        self.assertEqual(code(5, []), (None, 'no-known-level'))

    def test_strongest_ingredient_does_not_clear_a_combination(self):
        self.dossier('schwachium', evidenceLevel='5')
        self.product('kombi', ['fantasium', 'schwachium'], evidence=9)
        self.product('klein', ['fantasium', 'schwachium'], evidence=1)
        _, result = self.run_audit()
        self.assertEqual([(f['product'], f['kind']) for f in self.found(result, 'H5')], [('kombi', 'review-candidate')])
        self.assertEqual({r['record']: r['state'] for r in result['coverage'].records if r['area'] == 'product-evidence-score'},
                         {'fantasium-a': 'checked', 'kombi': 'unverifiable', 'klein': 'unverifiable'})

    def test_what_if_verdict(self):
        self.dossier('fantasium', evidenceLevel='4')
        _, result = self.run_audit()
        f = self.found(result, 'H1')[0]
        self.assertEqual((f['verdict_now'], f['hypothetical_verdict_at_cap']), ('empfehlenswert', 'akzeptabel'))

    def test_safety_rule_limits_both_verdicts(self):
        self.dossier('fantasium', evidenceLevel='4')
        path = 'data/sources/products/fantasium-a.yaml'
        with open(os.path.join(self.root, path), encoding='utf8') as fh:
            product = yaml.safe_load(fh)
        for rule, expected in (('upper-level', ('akzeptabel', 'akzeptabel')), ('eu-rule', ('nicht-empfehlenswert', 'nicht-empfehlenswert')),
                               ('eu-unconfirmed', ('nicht-empfehlenswert', 'nicht-empfehlenswert')), ('official-advice', ('akzeptabel', 'akzeptabel'))):
            self.write(path, {**product, 'safetyCap': {'rule': rule}})
            f = self.found(self.run_audit()[1], 'H1')[0]
            self.assertEqual((f['verdict_now'], f['hypothetical_verdict_at_cap'], f['safety_rule']), (*expected, rule))
        for bad in ({'rule': 'typo'}, {}, 'eu-rule'):
            self.write(path, {**product, 'safetyCap': bad})
            repo, _ = self.run_audit()
            self.assertEqual([(k, r) for k, _, r in repo.unreadable], [('product', 'safetyCap without a known rule')])

    def test_safety_rule_never_raises_a_verdict(self):
        low = {k: 2 for k, _ in audit.SCORE_WEIGHTS}
        for rule in (None, 'upper-level', 'eu-rule', 'eu-unconfirmed', 'official-advice'):
            self.assertEqual(audit.computed_verdict(low, rule=rule), 'nicht-empfehlenswert')

    def test_unit_error_also_in_combinations(self):
        self.dossier('jod', typical_dose_mg=0.2)
        self.product('jod-kombi', ['jod', 'fantasium'], doseMg=225)
        self.product('jod-ok', ['jod'], doseMg=0.225)
        _, result = self.run_audit()
        self.assertEqual([f['product'] for f in self.found(result, 'H4')], ['jod-kombi'])


class InputsAndCoverage(Fixture):
    def test_clean_dossier_has_no_risky_signal(self):
        _, result = self.run_audit()
        self.assertEqual([f['code'] for f in result['findings'] if f['severity'] in audit.HIGH_RISK], [])

    def test_missing_metadata(self):
        self.write('data/audit/fulltext-links.json', {'rows': []})
        _, result = self.run_audit(metadata=False)
        self.assertEqual(self.codes(result, 'A'), ['A7'])
        self.assertEqual(self.states(result, 'identity:registry'), {'unverifiable': 2})
        self.assertEqual(self.states(result, 'study-type'), {'unchecked': 2})

    def test_page_without_source_is_unchecked(self):
        self.write('src/content/products/handarbeit.mdx', '---\ntitle: x\n---\n')
        self.write('src/content/products/fantasium-a.mdx', '---\ntitle: x\n---\n')
        _, result = self.run_audit()
        self.assertEqual(self.states(result, 'pages-product'), {'checked': 1, 'unchecked': 1})
        self.assertEqual(self.states(result, 'pages-dossier'), {'checked': 2})

    def test_numbers(self):
        self.dossier('fantasium', finding='Score fell by 12.5 points in 48 people.')
        self.meta['90000001']['abstract'] = 'In 48 people nothing happened.'
        _, result = self.run_audit()
        self.assertEqual(self.states(result, 'finding-numbers'), {'checked': 1, 'unchecked': 1})
        self.meta['90000001']['abstract'] = 'In 77 people nothing happened.'
        self.meta['90000002']['abstract'] = ''
        _, result = self.run_audit()
        self.assertEqual(self.states(result, 'finding-numbers'), {'checked': 1, 'unverifiable': 1})
        self.assertEqual([f['pmid'] for f in self.found(result, 'I1')], ['90000001'])

    def test_malformed_files_are_reported_as_unchecked(self):
        secret = 'PRIVATE-WORDING'
        self.write('data/sources/ingredients/kaputt.yaml', f'meta: [unclosed {secret}\n')
        self.write('data/sources/ingredients/leer.yaml', '')
        self.write('data/sources/ingredients/liste.yaml', '- a\n')
        self.write('data/sources/products/kaputt.yaml', 'meta: text\n')
        self.write('data/entities/studies/studie-90000003.json', '{')
        self.write('data/relations/by-entity/x.json', {'relations': [{'relation': 'x'}]})
        self.write('src/content/ingredients/ohne.mdx', 'no frontmatter')
        code, out, err = self.cli('--metadata', self.metadata_file(), '--details', os.path.join(self.tmp, 'd.json'))
        self.assertEqual(code, 3)
        self.assertIn('7 unreadable files', out)
        with open(os.path.join(self.tmp, 'd.json'), encoding='utf8') as fh:
            text = fh.read()
        self.assertNotIn(secret, out + err + text)
        _, result = self.run_audit()
        self.assertEqual(self.states(result, 'files'), {'unchecked': 7})
        self.assertEqual(self.states(result, 'dossiers'), {'checked': 1, 'unchecked': 3})

    def test_odd_values_do_not_stop_the_audit(self):
        self.dossier('fantasium', evidenceLevel='hoch', typical_dose_mg='viel', aliases=[5])
        self.product('fantasium-a', ['fantasium'], evidence='gut', doseMg=True)
        self.study('90000001', year='in press', authors=None)
        _, result = self.run_audit()
        for area in ('evidence-level', 'dose', 'product-evidence-score', 'product-dose'):
            self.assertEqual(self.states(result, area), {'unverifiable': 1}, area)

    def test_unusable_inputs_stop_with_code_2(self):
        bad = os.path.join(self.tmp, 'bad.json')
        for content in ('{', '[]'):
            with open(bad, 'w', encoding='utf8') as fh:
                fh.write(content)
            self.assertEqual(self.cli('--metadata', bad)[0], 2)
        self.assertEqual(self.cli('--metadata', os.path.join(self.tmp, 'absent.json'))[0], 2)
        self.write('data/audit/fulltext-links.json', {'rows': 'x'})
        self.assertEqual(self.cli()[0], 2)
        self.assertEqual(self.cli('--root', self.tmp)[0], 2)

    def test_commit_and_metadata_coverage(self):
        self.git_init()
        git = lambda *a: subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', *a],
                                        cwd=self.root, check=True, capture_output=True, text=True).stdout.strip()
        git('add', '-A')
        git('commit', '-qm', 'x')
        self.meta['90000002'].pop('doi')
        self.meta['90000001']['abstract'] = 'Text.'
        path = self.metadata_file()
        def summary():
            self.assertEqual(self.cli('--metadata', path, '--summary')[0], 0)
            with open(os.path.join(self.root, 'reports/integrity-audit/summary.json'), encoding='utf8') as fh:
                return json.load(fh)
        s = summary()
        self.assertEqual((s['audited_commit'], s['uncommitted_content_changes']), (git('rev-parse', 'HEAD'), False))
        m = s['metadata']
        self.assertEqual((m['study_ids_in_repository'], m['study_ids_with_title'], m['study_ids_with_abstract']), (2, 2, 1))
        self.assertEqual(m['repository_records_that_state_a_doi'], 0)
        self.assertEqual(len(m['pubmed_file_sha256']), 64)
        for area in s['coverage'].values():
            self.assertEqual(area['total'], sum(area[x] for x in audit.Coverage.STATES))
        self.dossier('fantasium', evidenceLevel='2')
        self.assertTrue(summary()['uncommitted_content_changes'])

    def test_content_is_never_modified(self):
        def snapshot():
            out = {}
            for f in self.files():
                with open(f, 'rb') as fh:
                    out[f] = fh.read()
            return out
        before = snapshot()
        self.cli('--metadata', self.metadata_file(), '--details', os.path.join(self.tmp, 'd.json'), '--queue', os.path.join(self.tmp, 'q.csv'))
        self.assertEqual(snapshot(), before)


if __name__ == '__main__':
    unittest.main()

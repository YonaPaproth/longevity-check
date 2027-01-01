#!/usr/bin/env python3
"""Read-only data-integrity audit across all ingredient dossiers.

Deterministic: no language model, no writes to content. It answers "how
widespread is defect X", which `pnpm audit:citations` (deep, per reviewed batch)
deliberately does not.

Every hit is a triage signal, never a verdict. Each check states its kind:
  confirmed-conflict  two metadata records disagree (identifier, title or year)
  structural          a field is missing, contradictory or shared, by plain comparison
  heuristic           word, number or threshold matching; expect false positives
  review-candidate    a scientific judgement is needed; the script cannot make it
  unavailable         no metadata to compare with; says nothing about the reference
No hit is not a pass either: see "coverage" for what was checked, what was not
(unchecked: input not loaded, unreadable or not in a table) and what cannot be
decided from the data (unverifiable).

Truth for a PMID comes from data/audit/fulltext-links.json (titles and DOIs
resolved by Europe PMC), extended by an optional PubMed metadata file:
  {"<pmid>": {"title": str, "year": int, "doi": str, "pubtypes": [str], "authors": [str]}}
Build it with --fetch-pubmed (needs access to eutils.ncbi.nlm.nih.gov). It also
stores abstracts of registry studies for the number check, so it stays private.

Output: stdout holds counts only. Every file goes to a private place: inside a Git
repository only below the git-ignored reports/ or audit-private/, or outside any
repository. Other destinations are refused before anything is read or fetched.

Usage (a flag without FILE writes to reports/integrity-audit/ below --root):
  python3 scripts/audit-dossier-integrity.py [--root DIR] [--metadata FILE]
      [--summary [FILE]] [--details [FILE]] [--queue [CSV]] [--fetch-pubmed [FILE]]

Exit codes: 0 finished, 2 bad argument or input, 3 finished but some files were unreadable.
"""
import argparse
import collections
import csv
import datetime
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.parse
import urllib.request
from xml.etree import ElementTree

import yaml

# Dossiers that had a content review, with the PRs that applied it. This only selects the
# queue track. It is not a scientific verification: these dossiers run through every check
# and are ranked in the regression track. Add a row when a review PR is merged.
PRIOR_REVIEWS = {
    '5-htp': [40], 'rhodiola': [40], 'trehalose': [41], 'fisetin': [42, 51], 'spermidine': [47], 'urolithin-a': [48],
    'l-tyrosin': [49], 'omega-3': [50], 'vitamin-b12': [54], 'kupfer': [55], 'cholin': [56], 'l-reuteri-6475': [57], 'silicium': [58],
}
CLAIM_RELATIONS = ('wird_eingesetzt_fuer', 'kontraindiziert_bei', 'abgeraten_bei')
CONFLICT, STRUCTURAL, HEURISTIC, CANDIDATE, UNAVAILABLE = 'confirmed-conflict', 'structural', 'heuristic', 'review-candidate', 'unavailable'
CHECKS = {  # code -> (triage severity, kind)
    'A10-source-title-conflicts-with-pmid': ('critical', CONFLICT),
    'A1-page-cites-other-paper': ('critical', CONFLICT),
    'A11-doi-conflicts-with-pmid': ('high', CONFLICT),
    'A2-unrelated-paper-graph-relation': ('high', CONFLICT),
    'A3-title-uncertain': ('medium', HEURISTIC),
    'A4-year-differs': ('low', CONFLICT),
    'A5-study-set-differs': ('medium', STRUCTURAL),
    'A6-author-differs': ('medium', HEURISTIC),
    'A7-no-metadata': ('info', UNAVAILABLE),
    'A8-source-cites-off-topic-paper': ('medium', HEURISTIC),
    'A9-study-links-dossier-one-way': ('medium', STRUCTURAL),
    'I1-finding-numbers-not-in-abstract': ('high', HEURISTIC),
    'B1-clinical-trial-as-rct': ('medium', STRUCTURAL),
    'B2-registry-rct-not-confirmed': ('medium', CONFLICT),
    'B3-rct-understated': ('low', CONFLICT),
    'B4-other-mapping-too-strong': ('medium', STRUCTURAL),
    'C1-level-1-2-few-randomized-sources': ('high', CANDIDATE),
    'C2-level-1-no-meta-analysis': ('medium', CANDIDATE),
    'C3-level-4-5-with-human-trials': ('medium', CANDIDATE),
    'C4-level-1-2-strength-not-assessed': ('info', CANDIDATE),
    'D1-dose-label-implausible': ('critical', HEURISTIC),
    'D2-dose-zero': ('low', STRUCTURAL),
    'D3-dose-basis-unstated': ('medium', STRUCTURAL),
    'D4-text-says-several-doses-per-day': ('high', HEURISTIC),
    'E1-alias-shared-by-dossiers': ('medium', STRUCTURAL),
    'E2-alias-distinct-form': ('medium', CANDIDATE),
    'F1-favourable-rating-with-warning-no-scope': ('high', CANDIDATE),
    'F2-favourable-rating-no-scope': ('medium', STRUCTURAL),
    'G1-effect-without-source': ('high', STRUCTURAL),
    'G2-contraindication-without-source': ('high', STRUCTURAL),
    'G3-note-contradicts-effect': ('high', HEURISTIC),
    'G4-source-is-unrelated-paper': ('high', CONFLICT),
    'H1-product-score-above-heuristic-cap': ('high', CANDIDATE),
    'H2-product-cites-removed-claim': ('high', HEURISTIC),
    'H3-product-dose-claim': ('medium', HEURISTIC),
    'H4-product-dose-unit-error': ('critical', HEURISTIC),
    'H5-combination-evidence-not-established': ('medium', CANDIDATE),
}
HIGH_RISK = ('critical', 'high')

# Triage heuristic derived from the evidenceForIngredient rubric in AGENTS.md: the highest score
# that the rubric text for a level would suggest. It is not a scoring rule, the site does not
# apply it, and a score below it is not thereby justified.
HEURISTIC_CAP = {1: 10, 2: 8, 3: 6, 4: 4, 5: 2}

# --- aliases: chemically distinct forms that must not be plain synonyms. A
# curated list, not an inference: each row names why the alias is not identical.
DISTINCT_FORMS = {
    'alpha-liponsaeure': {'R-ALA': 'single enantiomer'},
    'akg': {'Ca-AKG': 'calcium salt', 'Calcium Alpha-Ketoglutarate': 'calcium salt'},
    'curcumin': {'BCM-95': 'formulation', 'Meriva': 'phytosome formulation', 'Theracurmin': 'formulation',
                 'Kurkuma': 'whole spice', 'Turmeric': 'whole spice', 'Curcuma longa': 'plant'},
    'cholin': {'Cholinbitartrat': 'salt', 'Phosphatidylcholin': 'phospholipid, about 13% choline'},
    'coq10': {'Ubiquinol': 'reduced form', 'Ubiquinon': 'oxidised form'},
    'egcg': {'Grüner Tee Extrakt': 'mixture', 'Green Tea Extract': 'mixture', 'Catechine': 'compound class', 'EGC': 'other catechin'},
    'eisen': {'Ferritin': 'storage protein and blood marker', 'Hämeisen': 'different absorption route'},
    'folsaeure': {'L-Methylfolat': 'reduced folate', '5-MTHF': 'reduced folate', 'Folat': 'nutrient class'},
    'glucosamin': {'Glucosaminsulfat': 'salt', 'Glucosaminhydrochlorid': 'salt'},
    'glutathion': {'S-Acetyl-Glutathion': 'derivative', 'Liposomales Glutathion': 'formulation'},
    'kollagen': {'Kollagen Typ II': 'different type and dose range'},
    'l-citrullin': {'Citrulline Malate': 'malate salt', 'Citrullinmalat': 'malate salt'},
    'myo-inositol': {'IP6': 'inositol hexaphosphate (phytic acid)', 'Vitamin B8': 'ambiguous, also used for biotin'},
    'quercetin': {'Quercetin + Dasatinib': 'drug combination', 'Quercefit': 'phytosome formulation'},
    'resveratrol': {'Pterostilben': 'different stilbene with its own dossier'},
    'lutein-zeaxanthin': {'MPOD': 'measurement, not a substance'},
    'sulforaphan': {'Glucoraphanin': 'precursor', 'SGS': 'precursor', 'Brokkoli-Extrakt': 'mixture'},
    'vitamin-a': {'Beta-Carotin': 'provitamin with different safety', 'Retinylpalmitat': 'ester'},
    'vitamin-b3': {'Nicotinsäure': 'different effects and upper limit', 'Nicotinamid': 'different effects and upper limit'},
    'vitamin-b6': {'Pyridoxal-5-Phosphat': 'active coenzyme form', 'PLP': 'active coenzyme form'},
    'vitamin-e': {'Gamma-Tocopherol': 'other vitamer', 'Tocotrienole': 'other vitamer class'},
    'vitamin-k2': {'MK-4': 'much shorter half-life, other dose', 'Menaquinon-4': 'much shorter half-life, other dose', 'Natto': 'food'},
    'vitamin-d3-k2': {'Cholecalciferol': 'one of two components', 'Vitamin D': 'one of two components',
                      'Menaquinon': 'one of two components', 'MK-7': 'one of two components', 'Vitamin K2': 'one of two components'},
    'probiotika': {'Lactobacillus': 'genus', 'Bifidobacterium': 'genus', 'Mikrobiom': 'not a substance'},
    'spermidine': {'Polyamin': 'compound class'},
    'urolithin-a': {'Mitopure': 'brand'},
    'bor': {'Borcitrat': 'salt', 'Borglycinat': 'salt'},
    'l-tyrosin': {'NALT': 'derivative'},
    'silicium': {'Silica': 'polymer, poorly absorbed', 'Kieselsäure': 'acid form'},
}
# --- doses. (mg per day above which the label "X mg/day" cannot be a sensible intake)
DOSE_CEILING_MG = {'vitamin-d3': 0.1, 'vitamin-d3-k2': 0.1, 'vitamin-k2': 1, 'vitamin-k1': 2, 'selen': 0.3, 'jod': 0.6,
                   'molybdaen': 0.6, 'chrom': 1, 'vitamin-a': 3, 'vitamin-b7': 10, 'kupfer': 5, 'zink': 40, 'mangan': 11,
                   'bor': 10, 'folsaeure': 1, 'vitamin-b12': 2, 'eisen': 60}

NEGATIVE_NOTE = re.compile(
    r'\bkein(?:e|en|er)?\b.{0,40}\b(?:signifikan|effekt|wirkung|nutzen|beleg|nachweis|human|klinisch|verbesserung|senkung)'
    r'|humanevidenz fehlt|humandaten fehlen|nicht (?:belegt|nachgewiesen|signifikant|bestätigt)|\bfehl(?:t|en)\b'
    r'|nur (?:in )?(?:tier|zell|in[- ]vitro|präklin)|no (?:significant|human|clear)|inkonsistent|widersprüchlich', re.I)
WARNING_TEXT = {
    'anticoagulants': r'blutverdünn|antikoagul|warfarin|marcumar|phenprocoumon',
    'pregnancy': r'schwanger|stillzeit|stillend',
    'medicines': r'wechselwirkung|MAO-Hemmer|antidepress|immunsuppress|blutdrucksenk|antidiabet|metformin|SSRI|serotonin-syndrom',
    'organ-disease': r'nierenerkrank|niereninsuff|lebererkrank|leberschäd|epilep|autoimmun|schilddrüsen(?:erkrank|überfunkt)|krebs(?:erkrank|patient)',
}

STUDY_TYPE_TO_EVIDENCE = {}  # filled from the generator so that the audit cannot drift from it

norm = lambda s: re.sub(r'[^a-z0-9]+', ' ', unicodedata.normalize('NFKD', re.sub(r'<[^>]+>|&\w+;', ' ', str(s or ''))).encode('ascii', 'ignore').decode().lower()).strip()
STOP = set('the and for with from der die das und mit von eine study trial effect effects randomized controlled review '
           'systematic meta analysis clinical humans human health healthy patients adults supplementation using among'.split())


def tokens(s):
    return {w[:7] for w in norm(s).split() if len(w) > 2 and w not in STOP}


def title_overlap(a, b):
    """Share of common words, 0 to 1. None if a title has no comparable word."""
    A, B = tokens(a), tokens(b)
    if not norm(a) or not norm(b):
        return None
    if norm(a) == norm(b):
        return 1.0
    if not A or not B:
        return None
    return len(A & B) / min(len(A), len(B))


def mentions_ingredient(title, names):
    """True if a title names the ingredient. Vitamins match on the letter ("vitamin d"), not on the word "vitamin"."""
    flat, words = norm(title).replace(' ', ''), {w[:6] for w in norm(title).split()}
    for name in names:
        n = norm(name.replace('-', ' '))
        vit = re.match(r'vitamin ([a-z])(?: ?(\d+))?', n)
        if vit:
            digits = vit.group(2) if vit.group(1) == 'b' else ''
            if re.search(rf'vitamins?{vit.group(1)}{digits or ""}(?!\d)', flat):
                return True
            continue
        if words & {w[:6] for w in n.split() if len(w) > 2 and w not in ('extrakt', 'extract', 'supplement')}:
            return True
    return False


def surname(authors):
    a = re.split(r',|&|;|\bet al|\band\b', str(authors or ''))[0].strip()
    parts = [p for p in a.replace('.', '').split() if p]
    while len(parts) > 1 and re.fullmatch(r'[A-Z]{1,3}|[23][nr]d|Jr|Sr', parts[-1]):
        parts.pop()
    return norm(' '.join(parts)).replace(' ', '')


def same_author(a, b):
    a, b = surname(a), surname(b)
    return bool(a) and bool(b) and (a.startswith(b) or b.startswith(a) or a.endswith(b) or b.endswith(a))


def normal_doi(value):
    """DOI in comparable form, from a DOI, "doi:..." or a URL that contains one. '' if there is none."""
    m = re.search(r'10\.\d{4,9}/[^\s?#"<>]+', urllib.parse.unquote(str(value or '')))
    return m.group(0).rstrip('.,;/').lower() if m else ''


def claimed_doi(record):
    return normal_doi(record.get('doi')) or normal_doi(record.get('url'))


def identity(claimed, truth):
    """Compare a record with the metadata of the identifier it names.

    match         title (or DOI) agrees
    conflict      strongly different title, or a different DOI without an agreeing title.
                  A matching first author never overrides this: it is reported, not used.
    doi-conflict  the title agrees but the DOI is another one
    uncertain     titles overlap in part; a person has to look
    unverifiable  nothing to compare with
    """
    if not truth or not (truth.get('title') or truth.get('doi')):
        return {'status': 'unverifiable', 'reason': 'no metadata for this identifier'}
    overlap = title_overlap(claimed.get('title'), truth.get('title'))
    title = 'not-comparable' if overlap is None else 'differs' if overlap < .35 else 'partial' if overlap < .6 else 'agrees'
    a, b = claimed_doi(claimed), normal_doi(truth.get('doi'))
    doi = 'not-comparable' if not a or not b else 'agrees' if a == b else 'differs'
    authors = truth.get('authors') or []
    author = 'not-comparable' if not authors or not claimed.get('authors') else 'agrees' if same_author(claimed['authors'], authors[0]) else 'differs'
    out = {'title': title, 'doi': doi, 'first_author': author}
    if title == 'differs' or (doi == 'differs' and title != 'agrees'):
        return {'status': 'conflict', **out}
    if doi == 'differs':
        return {'status': 'doi-conflict', **out}
    if title == 'agrees' or doi == 'agrees' or (title == 'partial' and author == 'agrees'):
        return {'status': 'match', **out}
    if title == 'partial':
        return {'status': 'uncertain', **out}
    return {'status': 'unverifiable', 'reason': 'no comparable title or DOI', **out}


def classify_study(study_type, pubtypes, title):
    """Design of a study as far as metadata shows it. PubMed types win over the registry type.

    A plain "Clinical Trial" stays trial_design_unclear, and so does a title that only says
    placebo or double-blind: neither proves randomization nor the lack of a control group.
    """
    st, types, t = str(study_type or '').strip().lower(), set(pubtypes or []), str(title or '').lower()
    if types & {'Retracted Publication', 'Retraction of Publication'}:
        return 'retracted'
    if 'Clinical Trial Protocol' in types or re.search(r'\b(?:study|trial) protocol\b|\bprotocol (?:for|of) an?\b', t):
        return 'protocol'
    if re.search(r'\b(mice|mouse|rats?|murine|in vitro|drosophila|yeast|elegans)\b', t):
        return 'preclinical'
    if 'Meta-Analysis' in types or 'meta-analysis' in st or re.search(r'meta-?\s?analy', t):
        return 'meta_analysis'
    if 'Systematic Review' in types or 'systematic review' in st or 'umbrella' in st or re.search(r'systematic (?:literature )?review|umbrella review', t):
        return 'systematic_review'
    not_randomized = re.search(r'\b(?:non|not|un)[- ]?randomi[sz]ed', t)
    if 'Randomized Controlled Trial' in types:
        return 'randomized_trial'
    if st == 'uncontrolled trial' or re.search(r'\buncontrolled\b|single[- ]arm|single[- ]group', t):
        return 'uncontrolled_trial'
    if st == 'controlled clinical trial' or 'Controlled Clinical Trial' in types or not_randomized:
        return 'nonrandomized_trial'
    if re.search(r'\brandomi[sz]ed\b', t) or st in ('rct', 'randomized controlled trial'):
        return 'randomized_trial'
    if 'trial' in st or any('Clinical Trial' in x for x in types) or re.search(r'placebo|double[- ]blind|clinical trial', t):
        return 'trial_design_unclear'
    if 'observational' in st or 'Observational Study' in types or re.search(r'\bcohort\b|cross-sectional|case-control', t):
        return 'observational'
    if st == 'review' or 'Review' in types:
        return 'narrative_review'
    return 'unclassified'


def evidence_signals(level, kinds):
    """Candidates for scientific review. Listed designs can contradict a level, they can never confirm one:
    size, quality, consistency, relevance and the trials inside a review are not visible here."""
    if level not in (1, 2, 3, 4, 5):
        return []
    rct, reviews = kinds['randomized_trial'], kinds['meta_analysis'] + kinds['systematic_review']
    out = []
    if level <= 2:
        # A review does not count as a trial: its included designs are unknown.
        few = rct < (2 if level == 1 else 1)
        out.append('C1-level-1-2-few-randomized-sources' if few and not reviews else 'C4-level-1-2-strength-not-assessed')
        if level == 1 and not kinds['meta_analysis']:
            out.append('C2-level-1-no-meta-analysis')
    if level >= 4 and rct + reviews + kinds['uncontrolled_trial'] + kinds['nonrandomized_trial'] + kinds['trial_design_unclear']:
        out.append('C3-level-4-5-with-human-trials')
    return out


def normal_numbers(text):
    text = re.sub(r'(?<=\d)[,\u2009\u202f\u00a0 ](?=\d{3}\b)', '', str(text or '').replace('\u00b7', '.'))
    return {n.rstrip('0').rstrip('.') if '.' in n else n for n in re.findall(r'\d+(?:\.\d+)?', text)}


def finding_numbers(text):
    """Numbers a reader can check: at least two digits or a decimal, no years, no names such as B12 or 25(OH)D."""
    text = re.sub(r'25[- ]?\(?OH\)?[- ]?D|&\w+;', ' ', str(text))
    return {n for n in normal_numbers(re.sub(r'\b[A-Za-z]+-?\d+\b', ' ', text))
            if (len(n) > 1) and not re.fullmatch(r'(?:19|20)\d\d', n)}


class InputError(Exception):
    """An input the audit cannot do without."""


def load_yaml(path):
    with open(path, encoding='utf8') as fh:
        return next(yaml.safe_load_all(fh))


def load_json(path):
    with open(path, encoding='utf8') as fh:
        return json.load(fh)


def frontmatter(path):
    with open(path, encoding='utf8') as fh:
        text = fh.read()
    m = re.match(r'---\n(.*?)\n---\n?(.*)', text, re.S)
    if not m:
        raise ValueError('no frontmatter')
    return yaml.safe_load(m.group(1)), m.group(2)


def need(ok, what):
    if not ok:
        raise ValueError(what)


def is_dicts(x):
    return isinstance(x, list) and all(isinstance(i, dict) for i in x)


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x


def check_dossier(d):
    """Shape that the checks rely on. Optional fields get a default, a broken dossier is reported as unchecked."""
    need(isinstance(d, dict) and isinstance(d.get('meta'), dict), 'meta missing')
    m = d['meta']
    need(isinstance(m.get('title'), dict) and m['title'].get('de') and m['title'].get('en'), 'title missing')
    for key in ('key_studies', 'relations'):
        d[key] = d.get(key) or []
        need(is_dicts(d[key]), f'{key} is not a list of records')
    m['aliases'] = m.get('aliases') or []
    need(isinstance(m['aliases'], list), 'aliases is not a list')
    m['aliases'] = [str(a) for a in m['aliases']]
    need(all(r.get('relation') and r.get('target') for r in d['relations']), 'relation without type or target')
    for k in d['key_studies']:
        f = k.get('finding')
        k['finding'] = {loc: str((f.get(loc) if isinstance(f, dict) else f) or '') for loc in ('de', 'en')}
    loc = d.get('locales')
    need(isinstance(loc, dict) and all(isinstance(loc.get(x), dict) for x in ('de', 'en')), 'locales missing')
    for x in ('de', 'en'):
        for key in ('body', 'evidenceSummary'):
            loc[x][key] = str(loc[x].get(key) or '')
    return d


def check_product(p):
    need(isinstance(p, dict) and isinstance(p.get('meta'), dict), 'meta missing')
    p['ratings'] = p.get('ratings') or {}
    need(isinstance(p['ratings'], dict), 'ratings is not a mapping')
    c = p['meta']['containedIngredients'] = p['meta'].get('containedIngredients') or []
    need(is_dicts(c) and all(x.get('slug') for x in c), 'containedIngredients without slug')
    safety_rule(p)
    return p


def check_study(d):
    need(isinstance(d, dict) and d.get('id'), 'id missing')
    return d


def check_relations(d):
    need(isinstance(d, dict) and is_dicts(d.get('relations') or []), 'relations is not a list of records')
    rels = d.get('relations') or []
    need(all(r.get('relation') and r.get('target') for r in rels), 'relation without type or target')
    return rels


def check_page(page):
    fm, body = page
    need(isinstance(fm, dict) and is_dicts(fm.get('key_studies') or []), 'frontmatter is not usable')
    return page


class Repo:
    def __init__(self, root):
        self.root = root
        self.unreadable = []  # (kind, relative path, reason); never the content
        slug = lambda f: os.path.splitext(os.path.basename(f))[0]
        def load(kind, pattern, read, key=slug):
            out = {}
            for f in sorted(glob.glob(os.path.join(root, pattern), recursive=True)):
                try:
                    out[key(f)] = read(f)
                except (ValueError, TypeError, AttributeError, KeyError, StopIteration, yaml.YAMLError, OSError) as e:
                    # Parser messages quote the file, so only our own short reasons are passed on.
                    self.unreadable.append((kind, os.path.relpath(f, root), str(e) if type(e) is ValueError else type(e).__name__))
            return out
        rel = lambda f: os.path.relpath(f, root)
        self.ingredients = load('dossier', 'data/sources/ingredients/*.yaml', lambda f: check_dossier(load_yaml(f)))
        if not self.ingredients:
            raise InputError('no readable dossier below data/sources/ingredients')
        self.products = load('product', 'data/sources/products/*.yaml', lambda f: check_product(load_yaml(f)))
        self.registry = {str(d['id']): d for d in load('registry', 'data/sources/studies/*.yaml', lambda f: check_study(load_yaml(f))).values()}
        self.kg_studies = {k[7:]: v for k, v in load('kg-entity', 'data/entities/studies/studie-*.json', lambda f: check_study(load_json(f))).items()}
        self.kg_relations = load('kg-relations', 'data/relations/by-entity/*.json', lambda f: check_relations(load_json(f)))
        self.mdx = {'de': load('page-de', 'src/content/ingredients/*.mdx', lambda f: check_page(frontmatter(f))),
                    'en': load('page-en', 'src/content/en/ingredients/*.mdx', lambda f: check_page(frontmatter(f)))}
        def text(f):
            with open(f, encoding='utf8') as fh:
                return fh.read()
        self.other_pages = {f: t for f, t in load('other-page', 'src/content/**/*.mdx', lambda f: '' if re.search(r'/(?:ingredients|products)/', f) else text(f), rel).items() if t}
        try:
            links = load_json(os.path.join(root, 'data/audit/fulltext-links.json'))['rows']
            need(is_dicts(links), 'rows is not a list of records')
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise InputError(f'data/audit/fulltext-links.json is not usable ({type(e).__name__})') from None
        pick = lambda r: {**{k: r.get(k) for k in ('title', 'year', 'doi')}, 'source': 'inventory'}
        self.inventory = {str(r['pmid']): pick(r) for r in links if r.get('pmid') and r.get('title')}
        self.by_doi = {normal_doi(r['doi']): pick(r) for r in links if normal_doi(r.get('doi')) and r.get('title')}
        self.truth = dict(self.inventory)
        self.pubmed = {}
        # The mapping moves from the generator to src/lib/study-types.ts; read whichever defines it.
        for path in ('src/lib/study-types.ts', 'data/scripts/generate-from-source.ts'):
            try:
                with open(os.path.join(root, path), encoding='utf8') as fh:
                    m = re.search(r'STUDY_TYPE_TO_EVIDENCE[^{]*{(.*?)};', fh.read(), re.S)
            except OSError:
                m = None
            if m:
                block = m.group(1)
                break
        else:
            raise InputError('the study type mapping (STUDY_TYPE_TO_EVIDENCE) was not found')
        STUDY_TYPE_TO_EVIDENCE.clear()
        STUDY_TYPE_TO_EVIDENCE.update(re.findall(r"'([^']+)':\s*'([^']+)'", block))

    def add_metadata(self, data):
        if not isinstance(data, dict):
            raise InputError('the metadata file is not a JSON object keyed by PMID')
        self.pubmed = {str(p): m for p, m in data.items() if isinstance(m, dict)}
        self.metadata_ignored = len(data) - len(self.pubmed)
        for p, m in self.pubmed.items():
            if m.get('title'):
                # An empty abstract is information (the paper has none); a missing one was never loaded.
                m = {k: v for k, v in m.items() if v is not None and (v != '' or k == 'abstract')}
                for key in ('pubtypes', 'authors'):
                    if key in m and not isinstance(m[key], list):
                        m.pop(key)
                self.truth[p] = {**self.truth.get(p, {}), **m, 'source': 'pubmed'}


pmid_of = lambda x: (re.search(r'(?:pmid[-:]\s*|studie-)(\d{4,9})$', str(x or '')) or [None, None])[1]
prose_pmids = lambda t: set(re.findall(r'(?:PMID:?\s*|pubmed\.ncbi\.nlm\.nih\.gov/)(\d{4,9})', str(t or '')))


# Mirror of src/utils/scoring.ts, same order of terms so that sums are bit-identical.
# test-validators/dossier-integrity.test.mjs compares both.
SCORE_WEIGHTS = (('evidenceForIngredient', .15), ('valueForMoney', .15), ('productQuality', .30), ('labelHonesty', .25), ('thirdPartyTesting', .15))


def rating_scores(ratings):
    """The five scores, or None if one is missing or not a number."""
    out = {k: (ratings.get(k) or {}).get('score') if isinstance(ratings.get(k), dict) else None for k, _ in SCORE_WEIGHTS}
    return out if all(is_number(v) for v in out.values()) else None


# Highest verdict a product with a safety rule may get. Written out here on purpose, not read from
# src/utils/scoring.ts: the tests compare both, so a change on one side alone fails.
VERDICTS = ('nicht-empfehlenswert', 'akzeptabel', 'empfehlenswert')
SAFETY_LIMIT = {'eu-rule': 'nicht-empfehlenswert', 'eu-unconfirmed': 'nicht-empfehlenswert', 'upper-level': 'akzeptabel',
                'official-advice': 'akzeptabel'}


def safety_rule(product):
    """The safety rule of a product or None; an unknown or missing rule in a cap is an error."""
    cap = product.get('safetyCap')
    if cap is None:
        return None
    need(isinstance(cap, dict) and cap.get('rule') in SAFETY_LIMIT, 'safetyCap without a known rule')
    return cap['rule']


def computed_verdict(scores, evidence=None, rule=None):
    """Verdict of the site; `evidence` replaces the evidence score for a what-if, `rule` is the safety rule."""
    verdict = score_verdict(scores, evidence)
    return verdict if rule is None else min(verdict, SAFETY_LIMIT[rule], key=VERDICTS.index)


def score_verdict(scores, evidence=None):
    s = scores if evidence is None else {**scores, 'evidenceForIngredient': evidence}
    total, ev = 0, s['evidenceForIngredient']
    for key, weight in SCORE_WEIGHTS:
        total += s[key] * weight
    if ev < 3:
        return 'nicht-empfehlenswert'
    if ev <= 5:
        return 'akzeptabel' if total >= 5.5 else 'nicht-empfehlenswert'
    return 'empfehlenswert' if total >= 7 else 'akzeptabel' if total >= 5.5 else 'nicht-empfehlenswert'


def product_evidence_signal(score, levels, unknown=0):
    """(code or None, basis, details) for an evidence score.

    One ingredient: compare with its heuristic cap. Several ingredients: the strongest one says
    nothing about the others or about the combination, so a score is never cleared by it.
    """
    levels = [v for v in levels if v in HEURISTIC_CAP]
    if not levels:
        return None, 'no-known-level', {}
    best, worst = HEURISTIC_CAP[min(levels)], HEURISTIC_CAP[max(levels)]
    info = {'score': score, 'levels': sorted(levels), 'heuristic_cap': best, 'ingredients_without_level': unknown}
    basis = 'single' if len(levels) == 1 and not unknown else 'combination'
    if basis == 'combination':
        info['heuristic_cap_weakest'] = worst
    if score > best:
        return 'H1-product-score-above-heuristic-cap', basis, info
    if basis == 'combination' and (unknown or score > worst):
        return 'H5-combination-evidence-not-established', basis, info
    return None, basis, info


class Coverage:
    """What each check could look at, record by record.

    checked       compared with something; says that a comparison took place, not that the record is right
    unverifiable  looked at, but the data cannot answer the question
    unchecked     not looked at: file unreadable, metadata not loaded, or outside a curated table
    """
    STATES = ('checked', 'unverifiable', 'unchecked')

    def __init__(self):
        self.records = []

    def add(self, area, record, state, note=None):
        assert state in self.STATES, state
        self.records.append({'area': area, 'record': record, 'state': state, **({'note': note} if note else {})})

    def summary(self):
        out = {}
        for r in self.records:
            row = out.setdefault(r['area'], {'total': 0, **dict.fromkeys(self.STATES, 0)})
            row['total'] += 1
            row[r['state']] += 1
        return dict(sorted(out.items()))


def study_design(record, truth):
    truth = truth or {}
    return classify_study((record or {}).get('study_type'), truth.get('pubtypes'), f"{(record or {}).get('title', '')} {truth.get('title', '')}")


def run(repo):
    F, counters, cover = [], collections.Counter(), Coverage()

    def add(code, slug, **kw):
        severity, kind = CHECKS[code]
        F.append({'code': code, 'severity': severity, 'kind': kind, 'dossier': slug, 'prior_review': slug in PRIOR_REVIEWS, **kw})

    for kind, path, reason in repo.unreadable:
        cover.add('files', path, 'unchecked', f'{kind}: {reason}')
    # Pages are generated from YAML. A page without a source never enters the checks below.
    for area, folder, known in (('pages-dossier', 'ingredients', repo.ingredients), ('pages-product', 'products', repo.products)):
        for f in sorted(glob.glob(os.path.join(repo.root, 'src/content', folder, '*.mdx')) + glob.glob(os.path.join(repo.root, 'src/content/en', folder, '*.mdx'))):
            ok = os.path.splitext(os.path.basename(f))[0] in known
            cover.add(area, os.path.relpath(f, repo.root), 'checked' if ok else 'unchecked', 'source read' if ok else 'page without a readable YAML source')
    products_of = collections.defaultdict(set)
    for pid, p in repo.products.items():
        for c in p['meta']['containedIngredients']:
            products_of[c['slug']].add(pid)

    # A. identity -------------------------------------------------------------
    def compare(area, name, record, truth):
        v = identity(record, truth)
        counters[f'{area}:{v["status"]}'] += 1
        cover.add(area, name, 'unverifiable' if v['status'] == 'unverifiable' else 'checked', v.get('reason') or v['status'])
        return v

    claims = collections.defaultdict(dict)  # pmid -> layer -> record
    verdict = {}  # (layer, pmid) -> identity result
    for rid, d in repo.registry.items():
        if d.get('pmid'):
            claims[str(d['pmid'])]['registry'] = d
        else:  # no PMID: the DOI is the only identifier there can be
            compare('identity:registry', rid, d, repo.by_doi.get(claimed_doi(d)))
    for p, e in repo.kg_studies.items():
        claims[p]['kg-entity'] = e
    for p, layers in claims.items():
        for layer, d in layers.items():
            verdict[(layer, p)] = compare(f'identity:{layer}', p, d, repo.truth.get(p))
    status = lambda layer, p: verdict.get((layer, p), {}).get('status')
    conflicted = {p for (l, p), v in verdict.items() if v['status'] == 'conflict'}
    actual = lambda p: repo.truth.get(p, {}).get('title')

    # The two metadata sources against each other, so that a wrong "truth" is visible too.
    for p, m in repo.pubmed.items():
        inv = repo.inventory.get(p)
        if inv and m.get('title'):
            compare('metadata:inventory-vs-pubmed', p, inv, m)

    for kind, path, reason in repo.unreadable:
        if kind == 'dossier':
            cover.add('dossiers', path, 'unchecked', reason)
    for slug, d in repo.ingredients.items():
        cover.add('dossiers', slug, 'checked')
        studies = {}  # pmid -> key study entry
        for i, k in enumerate(d['key_studies']):
            p = pmid_of(k.get('ref')) or str(k.get('pmid') or '')
            name = f'{slug}:{k.get("ref") or p or i}'
            if p:
                studies[p] = k
                if 'registry' not in claims[p] and k.get('title'):
                    claims[p]['registry'] = k
                    verdict[('registry', p)] = identity(k, repo.truth.get(p))
                    if status('registry', p) == 'conflict':
                        conflicted.add(p)
                record = claims[p].get('registry')
                state = status('registry', p)
                cover.add('key-study-reference', name, 'checked' if record and state != 'unverifiable' else 'unverifiable', state or 'no registry record')
            else:
                known = str(k.get('ref')) in repo.registry
                cover.add('key-study-reference', name, 'unverifiable', 'no PMID' if known else 'no registry record')
        keys = set(studies)
        rels = {pmid_of(r['target']) for r in d['relations'] if r['relation'] == 'basiert_auf_studie'} - {None}
        kg = {pmid_of(r['target']) for r in repo.kg_relations.get(slug, []) if r['relation'] == 'basiert_auf_studie'} - {None}
        page = set()
        for loc in ('de', 'en'):
            if slug not in repo.mdx[loc]:
                cover.add(f'identity:page-{loc}', slug, 'unchecked', 'page missing or unreadable')
                continue
            fm, body = repo.mdx[loc][slug]
            for s in fm.get('key_studies') or []:
                p = str(s.get('pmid') or '')
                if not p:
                    cover.add(f'identity:page-{loc}', f'{slug}:{s.get("title")}', 'unverifiable', 'no PMID')
                    continue
                page.add(p)
                v = compare(f'identity:page-{loc}', f'{slug}:{p}', s, repo.truth.get(p))
                info = {'pmid': p, 'claimed': s.get('title'), 'actual': actual(p), 'compared': v}
                if v['status'] == 'conflict':
                    add('A1-page-cites-other-paper', slug, locale=loc, also_in_source=p in keys, **info)
                elif v['status'] == 'uncertain':
                    add('A3-title-uncertain', slug, layer=f'page-{loc}', **info)
                elif v['status'] == 'doi-conflict':
                    add('A11-doi-conflicts-with-pmid', slug, layer=f'page-{loc}', **info)
            for p in sorted(prose_pmids(body)):
                cover.add('identity:prose', f'{slug}:{loc}:{p}', 'unchecked', 'text names only the PMID, nothing to compare')
        for p in sorted(keys):
            r, t, v = claims[p].get('registry'), repo.truth.get(p), verdict.get(('registry', p))
            if not r:
                continue
            info = {'pmid': p, 'claimed': r.get('title'), 'actual': actual(p), 'compared': v}
            if v['status'] == 'conflict':
                add('A10-source-title-conflicts-with-pmid', slug, **info)
            elif v['status'] == 'doi-conflict':
                add('A11-doi-conflicts-with-pmid', slug, layer='registry', **info)
            elif v['status'] == 'uncertain':
                add('A3-title-uncertain', slug, layer='registry', **info)
            elif v['status'] == 'unverifiable':
                add('A7-no-metadata', slug, layer='registry', pmid=p, claimed=r.get('title'))
            # The registry title was once aligned with the PMID without checking the paper itself.
            # Signal: the true title names neither the ingredient nor anything in the finding.
            title, finding = (t or {}).get('title') or r.get('title'), studies[p]['finding']
            named = mentions_ingredient(title, [slug, *d['meta']['title'].values(), *d['meta']['aliases']])
            shared = tokens(title) & tokens(' '.join(finding.values()))
            if not named and len(shared) <= 1:
                add('A8-source-cites-off-topic-paper', slug, pmid=p, title=title, shared_terms=sorted(shared), key_studies=len(keys))
            nums = finding_numbers(finding['en'])
            abstract = (t or {}).get('abstract')
            if len(nums) < 2:
                cover.add('finding-numbers', f'{slug}:{p}', 'unverifiable', 'fewer than two numbers in the finding')
            elif abstract is None:
                cover.add('finding-numbers', f'{slug}:{p}', 'unchecked', 'abstract not loaded')
            elif not normal_numbers(abstract):
                cover.add('finding-numbers', f'{slug}:{p}', 'unverifiable', 'abstract missing or without numbers')
            else:
                cover.add('finding-numbers', f'{slug}:{p}', 'checked')
                if not nums & normal_numbers(abstract):
                    add('I1-finding-numbers-not-in-abstract', slug, pmid=p, numbers=sorted(nums), first_author=v.get('first_author'))
            if t and v['status'] in ('match', 'doi-conflict'):
                if str(t.get('year') or '').isdigit() and str(r.get('year') or '').isdigit() and abs(int(t['year']) - int(r['year'])) > 1:
                    add('A4-year-differs', slug, pmid=p, claimed=r['year'], actual=t['year'])
                if v['first_author'] == 'differs' and not re.search(r'group|investigators|consortium', str(r.get('authors')), re.I):
                    add('A6-author-differs', slug, pmid=p, claimed=r['authors'], actual=t['authors'][0])
        for p in sorted(rels | kg):
            layer = 'kg-entity' if ('kg-entity', p) in verdict else 'registry'
            if status(layer, p) == 'conflict':
                add('A2-unrelated-paper-graph-relation', slug, pmid=p, claimed=claims[p][layer].get('title'), actual=actual(p), also_key_study=p in keys)
        diff = {'key_study_without_relation': sorted(keys - rels), 'relation_without_key_study': sorted(rels - keys),
                'graph_not_in_source': sorted(kg - rels), 'page_not_in_source': sorted(page - keys)}
        if any(diff.values()):
            add('A5-study-set-differs', slug, **{k: v for k, v in diff.items() if v})
        back = {k[7:] for k, rs in repo.kg_relations.items() if k.startswith('studie-')
                for x in rs if x['relation'] == 'basiert_auf_studie' and x['target'] == slug}
        if back - kg:
            add('A9-study-links-dossier-one-way', slug, pmids=sorted(back - kg), other_paper=sorted((back - kg) & conflicted))

        # B. study types ------------------------------------------------------
        for p in sorted(keys | rels):
            r = claims[p].get('registry')
            st, types = str((r or {}).get('study_type') or ''), (repo.truth.get(p) or {}).get('pubtypes')
            if not st:
                cover.add('study-type', f'{slug}:{p}', 'unverifiable', 'no study type in the registry')
                continue
            if types is None:
                cover.add('study-type', f'{slug}:{p}', 'unchecked' if p not in repo.pubmed else 'unverifiable', 'no PubMed publication types')
            else:
                cover.add('study-type', f'{slug}:{p}', 'checked')
            tier, is_rct = STUDY_TYPE_TO_EVIDENCE.get(st, 'unmapped'), 'Randomized Controlled Trial' in (types or [])
            if tier == 'human_rct' and (st.startswith('Clinical Trial') or st == 'Uncontrolled Trial'):
                add('B1-clinical-trial-as-rct', slug, pmid=p, study_type=st, pubmed='rct' if is_rct else 'not-listed-as-rct' if types else 'not-checked')
            elif tier == 'human_rct' and st in ('Multicenter Study', 'Controlled Clinical Trial') and not is_rct:
                add('B4-other-mapping-too-strong', slug, pmid=p, study_type=st)
            if types and st == 'RCT' and not is_rct:
                add('B2-registry-rct-not-confirmed', slug, pmid=p, pubmed=sorted(types))
            if is_rct and st != 'RCT' and tier not in ('human_rct', 'meta_analysis', 'systematic_review'):
                add('B3-rct-understated', slug, pmid=p, study_type=st)

        # C. evidence level: candidates for scientific review, in both directions ----
        level = str(d['meta'].get('evidenceLevel'))
        level = int(level) if level in '12345' and len(level) == 1 else None
        kinds = collections.Counter(
            'wrong_paper' if p in conflicted else study_design(claims[p].get('registry'), repo.truth.get(p)) for p in keys)
        unclear = kinds['trial_design_unclear'] + kinds['unclassified'] + kinds['wrong_paper']
        if level is None or not keys or unclear == len(keys):
            cover.add('evidence-level', slug, 'unverifiable', 'no valid level' if level is None else 'no listed study with a known design')
        else:
            cover.add('evidence-level', slug, 'checked', 'listed designs only; strength of evidence is not assessed')
        for code in evidence_signals(level, kinds):
            add(code, slug, level=level, listed_designs=dict(kinds), design_unclear=unclear)

        # D. dose -------------------------------------------------------------
        dose = d['meta'].get('typical_dose_mg')
        if dose is not None:
            if not is_number(dose):
                cover.add('dose', slug, 'unverifiable', 'dose is not a number')
            else:
                known = slug in DOSE_CEILING_MG
                cover.add('dose', slug, 'checked' if known else 'unverifiable', None if known else 'no plausibility ceiling for this ingredient')
                if dose == 0:
                    add('D2-dose-zero', slug)
                elif known and dose > DOSE_CEILING_MG[slug]:
                    add('D1-dose-label-implausible', slug, label=f'{dose} mg')
                else:
                    add('D3-dose-basis-unstated', slug, dose_mg=dose)
                    n = f'{dose:,}'.replace(',', '.') if dose >= 1000 else str(dose).replace('.', ',')
                    rx = rf'(?<![\d.,]){re.escape(n)} ?mg[^\n|]{{0,25}}?\b(?:[2-4]|zwei|drei|vier)(?:[–-][2-4])?(?:mal|[ -]?[x×])|(?:[2-4](?:[–-][2-4])?(?:mal| ?[x×])|zweimal|dreimal)[^\n|]{{0,20}}?(?<![\d.,]){re.escape(n)} ?mg'
                    m = re.search(rx, d['locales']['de']['body'], re.I)
                    if m:
                        add('D4-text-says-several-doses-per-day', slug, dose_mg=dose, text=m.group(0))

        # F. safety -----------------------------------------------------------
        rating, scope = d['meta'].get('safety_rating'), d['meta'].get('safety_scope')
        cover.add('safety-scope', slug, 'checked' if rating else 'unverifiable', None if rating else 'no safety rating')
        if rating in ('safe', 'likely-safe') and not scope:
            text = d['locales']['de']['body'] + ' ' + d['locales']['de']['evidenceSummary']
            hits = sorted(k for k, rx in WARNING_TEXT.items() if re.search(rx, text, re.I))
            contra = sorted(str(r['target']) for r in d['relations'] if r['relation'] in ('kontraindiziert_bei', 'abgeraten_bei'))
            if contra:
                add('F1-favourable-rating-with-warning-no-scope', slug, rating=rating, contraindications=contra, text_warnings=hits)
            else:
                add('F2-favourable-rating-no-scope', slug, rating=rating, text_warnings=hits)

        # G. relations --------------------------------------------------------
        for r in d['relations']:
            if r['relation'] not in CLAIM_RELATIONS:
                continue
            note, source = str(r.get('note') or ''), str(r.get('source') or '')
            name = f'{slug}:{r["relation"]}:{r["target"]}'
            if not source or source == 'expert-review':
                cover.add('relation-source', name, 'unverifiable', 'no source recorded')
                add('G1-effect-without-source' if r['relation'] == 'wird_eingesetzt_fuer' else 'G2-contraindication-without-source', slug,
                    target=r['target'], has_note=bool(note), confidence=r.get('confidence'))
            else:
                p = pmid_of(source)
                cover.add('relation-source', name, 'checked' if p and p in repo.truth else 'unverifiable',
                          'identity of the cited paper only, not whether it supports the relation' if p in repo.truth else 'source has no metadata')
                if p in conflicted:
                    add('G4-source-is-unrelated-paper', slug, target=r['target'], pmid=p)
            if r['relation'] == 'wird_eingesetzt_fuer' and NEGATIVE_NOTE.search(note):
                add('G3-note-contradicts-effect', slug, target=r['target'], note=note, confidence=r.get('confidence'))

    # E. aliases ----------------------------------------------------------------
    owners = collections.defaultdict(set)
    for slug, d in repo.ingredients.items():
        for a in [slug, d['meta']['title']['de'], d['meta']['title']['en'], *d['meta']['aliases']]:
            if norm(a):
                owners[norm(a)].add(slug)
        known = slug in DISTINCT_FORMS
        cover.add('alias-distinct-form', slug, 'checked' if known else 'unchecked', None if known else 'not in the curated table')
    for name, slugs in sorted(owners.items()):
        if len(slugs) > 1:
            for s in sorted(slugs):
                add('E1-alias-shared-by-dossiers', s, alias=name, shared_with=sorted(slugs - {s}))
    for slug, forms in DISTINCT_FORMS.items():
        have = {norm(a): a for a in repo.ingredients.get(slug, {}).get('meta', {}).get('aliases', [])}
        for a, why in forms.items():
            if norm(a) in have:
                add('E2-alias-distinct-form', slug, alias=have[norm(a)], why=why)

    # H. products ---------------------------------------------------------------
    def level_of(slug):
        v = str(repo.ingredients.get(slug, {}).get('meta', {}).get('evidenceLevel'))
        return int(v) if v in ('1', '2', '3', '4', '5') else None

    for kind, path, reason in repo.unreadable:
        if kind == 'product':
            cover.add('product-evidence-score', path, 'unchecked', reason)
    for pid, p in repo.products.items():
        contained = list(dict.fromkeys(c['slug'] for c in p['meta']['containedIngredients'])) or [p['meta'].get('ingredient')]
        slugs = [s for s in contained if s in repo.ingredients]
        main = p['meta'].get('ingredient')
        if main not in repo.ingredients:
            main = slugs[0] if slugs else None
        scores = rating_scores(p['ratings'])
        levels = [level_of(s) for s in contained]
        if not main or not any(levels):
            cover.add('product-evidence-score', pid, 'unverifiable', 'no contained ingredient has a dossier with a level')
        elif not scores:
            cover.add('product-evidence-score', pid, 'unverifiable', 'a rating is missing or not a number')
        else:
            code, basis, info = product_evidence_signal(scores['evidenceForIngredient'], levels, levels.count(None))
            if basis == 'combination':
                cover.add('product-evidence-score', pid, 'unverifiable', 'combination: evidence for the combination is not in the data')
            else:
                cover.add('product-evidence-score', pid, 'checked', 'compared with a triage heuristic; not a confirmation of the score')
            if code:
                add(code, main, product=pid, basis=basis, verdict_now=computed_verdict(scores, rule=safety_rule(p)),
                    hypothetical_verdict_at_cap=computed_verdict(scores, min(scores['evidenceForIngredient'], info['heuristic_cap']), safety_rule(p)),
                    safety_rule=safety_rule(p), **info)
        dose = p['meta'].get('doseMg')
        if main in DOSE_CEILING_MG and is_number(dose):
            cover.add('product-dose', pid, 'checked')
            # Combination products too: the stored number may belong to the main ingredient or be a total.
            if dose >= 20 * DOSE_CEILING_MG[main]:
                add('H4-product-dose-unit-error', main, product=pid, dose_mg=dose, combination=len(contained) > 1)
        else:
            cover.add('product-dose', pid, 'unverifiable', 'dose is not a number' if main in DOSE_CEILING_MG else 'no plausibility ceiling for the main ingredient')
        if not main:
            continue
        text = json.dumps({'r': p['ratings'], 'l': p.get('locales')}, ensure_ascii=False, default=str)
        for s in slugs:
            for label, rx in REMOVED_CLAIMS.get(s, {}).items():
                m = re.search(rx, text, re.I)
                if m:
                    add('H2-product-cites-removed-claim', s, product=pid, claim=label, text=text[max(0, m.start() - 60):m.end() + 60])
        known = any(s in REMOVED_CLAIMS for s in slugs)
        cover.add('product-removed-claims', pid, 'checked' if known else 'unchecked', None if known else 'no removed wording listed for its ingredients')
        m = re.search(r'(?:volle?|full|wirksame|effective|klinisch(?:e|en)?|clinical(?:ly)?)[ -](?:studien|study|klinische|clinical|wirksame|effective)?[ -]?dos(?:is|e|ierung|age|ing)|studiendosis|study dose', text, re.I)
        if m:
            add('H3-product-dose-claim', main, product=pid, text=text[max(0, m.start() - 60):m.end() + 60])

    # registry-level facts
    linked = {pmid_of(r['target']) for rs in repo.kg_relations.values() for r in rs if r['relation'] == 'basiert_auf_studie'}
    dossier_linked = {pmid_of(r['target']) for s in repo.ingredients for r in repo.kg_relations.get(s, [])}
    orphans = [{'pmid': p, 'claimed': repo.kg_studies[p].get('title'), 'actual': actual(p), 'linked': p in linked}
               for (l, p), v in sorted(verdict.items()) if l == 'kg-entity' and v['status'] == 'conflict' and p not in dossier_linked]
    pages = [{'file': f, 'pmid': p, 'actual': actual(p)} for f, text in repo.other_pages.items() for p in sorted(prose_pmids(text)) if p in conflicted]
    return {'findings': F, 'counters': counters, 'coverage': cover, 'products_of': products_of,
            'extra': {'orphan_unrelated_entities': orphans, 'other_pages_citing_unrelated': pages}}


# Queue weights: exposure of readers first, then broken evidence, then scope. Change them here, not by hand in the list.
WEIGHTS = {'D1-dose-label-implausible': 10, 'H4-product-dose-unit-error': 2, 'source-cites-other-paper': 4, 'A8-source-cites-off-topic-paper': .5, 'A1-page-cites-other-paper': 1,
           'A11-doi-conflicts-with-pmid': 2, 'A6-author-differs': 2, 'I1-finding-numbers-not-in-abstract': 2, 'C1-level-1-2-few-randomized-sources': 3, 'C2-level-1-no-meta-analysis': 1,
           'F1-favourable-rating-with-warning-no-scope': 3, 'G2-contraindication-without-source': 1, 'D4-text-says-several-doses-per-day': 1,
           'E1-alias-shared-by-dossiers': 1, 'H1-product-score-above-heuristic-cap': 1}
QUEUE_FIELDS = ['track', 'rank', 'dossier', 'score', 'high_risk_signals', 'high_risk_codes', 'confirmed_conflicts', 'prior_review_prs', 'level', 'safety', 'products', 'key_studies',
                'other_paper_in_source', 'key_studies_left', 'other_papers_on_page', 'references_unverifiable', 'author_differs', 'numbers_not_in_abstract',
                'unsourced_contraindications', 'unsourced_effects']


def queue(repo, result):
    """Every readable dossier in exactly one track.

    first-review  no recorded content review, ranked by score
    regression    reviewed before; ranked by high-risk signals first. A merged review PR does not
                  exempt a dossier: content, metadata and checks change after it.
    """
    by_dossier, unverifiable = collections.defaultdict(list), collections.Counter()
    for f in result['findings']:
        by_dossier[f['dossier']].append(f)
    for r in result['coverage'].records:
        if r['area'] == 'key-study-reference' and r['state'] == 'unverifiable':
            unverifiable[r['record'].split(':')[0]] += 1
    rows = []
    for slug, d in repo.ingredients.items():
        mine = by_dossier[slug]
        count = collections.Counter(f['code'] for f in mine)
        wrong = {f['pmid'] for f in mine if f['code'].startswith('A10-') or (f['code'].startswith('A1-') and f['also_in_source'])}
        # A8 alone is a word-match signal with many false positives: low weight, never counted as a wrong paper.
        count['source-cites-other-paper'] = len(wrong)
        count['A1-page-cites-other-paper'] = len({f['pmid'] for f in mine if f['code'].startswith('A1-')})
        left, products = len(d['key_studies']) - len(wrong), len(result['products_of'][slug])
        risky = [f for f in mine if f['severity'] in HIGH_RISK]
        rows.append({
            'track': 'regression' if slug in PRIOR_REVIEWS else 'first-review', 'dossier': slug,
            'score': round(sum(WEIGHTS[c] * min(n, 4) for c, n in count.items() if c in WEIGHTS) + (4 if left <= 0 else 0) + min(products, 10) * .3, 1),
            'high_risk_signals': len(risky), 'high_risk_codes': ' '.join(sorted({f['code'].split('-')[0] for f in risky})),
            'confirmed_conflicts': sum(f['kind'] == CONFLICT for f in mine), 'prior_review_prs': ' '.join(f'#{n}' for n in PRIOR_REVIEWS.get(slug, [])),
            'level': d['meta'].get('evidenceLevel'), 'safety': d['meta'].get('safety_rating'), 'products': products, 'key_studies': len(d['key_studies']),
            'other_paper_in_source': len(wrong), 'key_studies_left': left, 'other_papers_on_page': count['A1-page-cites-other-paper'],
            'references_unverifiable': unverifiable[slug], 'author_differs': count['A6-author-differs'],
            'numbers_not_in_abstract': count['I1-finding-numbers-not-in-abstract'],
            'unsourced_contraindications': count['G2-contraindication-without-source'], 'unsourced_effects': count['G1-effect-without-source']})
    first = sorted((r for r in rows if r['track'] == 'first-review'), key=lambda r: (-r['score'], r['dossier']))
    again = sorted((r for r in rows if r['track'] == 'regression'), key=lambda r: (-r['high_risk_signals'], -r['score'], r['dossier']))
    for track in (first, again):
        for i, r in enumerate(track, 1):
            r['rank'] = i
    return first + again


# --- output ------------------------------------------------------------------
PRIVATE_DIRS = ('reports', 'audit-private')
DEFAULT_DIR = os.path.join('reports', 'integrity-audit')


class UnsafeOutput(Exception):
    """A destination where private review material could end up in a commit."""


def git(args, cwd):
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    try:
        return subprocess.run(['git', *args], cwd=cwd, env=env, capture_output=True, text=True, check=False)
    except OSError:
        return None


def private_path(path):
    """Resolved path (symbolic links and ".." followed) if private material may be written there.

    Inside any Git repository: only below reports/ or audit-private/ at its top, and only if Git
    confirms that the file is ignored and not tracked. Outside every repository: allowed.
    """
    real = os.path.realpath(path)
    if os.path.isdir(real):
        raise UnsafeOutput(f'{path} is a directory, a file name is needed')
    top = os.path.dirname(real)
    while not os.path.lexists(os.path.join(top, '.git')):
        if os.path.dirname(top) == top:
            return real
        top = os.path.dirname(top)
    parts = os.path.relpath(real, top).split(os.sep)
    if parts[0] not in PRIVATE_DIRS:
        raise UnsafeOutput(f'{path} is inside a Git repository; use {" or ".join(d + "/" for d in PRIVATE_DIRS)} at its top')
    ignored = git(['check-ignore', '-q', '--', os.path.join(*parts)], top)
    if not ignored or ignored.returncode != 0:
        raise UnsafeOutput(f'{path} is not confirmed as git-ignored and untracked')
    return real


def write_private(path, write):
    """Check again, then replace the file in one step, so that a link or a crash cannot redirect or truncate it."""
    real = private_path(path)
    os.makedirs(os.path.dirname(real), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(real), prefix='.audit-')
    try:
        with os.fdopen(fd, 'w', encoding='utf8', newline='') as fh:
            write(fh)
        os.replace(tmp, real)
    except BaseException:
        os.unlink(tmp)
        raise


def write_json(path, data):
    write_private(path, lambda fh: json.dump(data, fh, ensure_ascii=False, indent=1, default=str))


def write_queue(path, rows):
    def write(fh):
        w = csv.DictWriter(fh, fieldnames=QUEUE_FIELDS)
        w.writeheader()
        w.writerows(rows)
    write_private(path, write)


def provenance(repo, metadata_path):
    """What was audited, with which data. Hashes and counts only."""
    head = git(['rev-parse', 'HEAD'], repo.root)
    dirty = git(['status', '--porcelain', '--', 'data', 'src'], repo.root)
    ok = bool(head and head.returncode == 0)
    sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
    ids = {str(d['pmid']) for d in repo.registry.values() if d.get('pmid')} | set(repo.kg_studies)
    has = lambda key: sum(bool(repo.truth.get(p, {}).get(key)) for p in ids)
    fetched = sorted(str(m['fetched']) for m in repo.pubmed.values() if m.get('fetched'))
    records = [*repo.registry.values(), *repo.kg_studies.values()]
    return {
        'audited_commit': head.stdout.strip() if ok else 'unknown (not a Git checkout)',
        'uncommitted_content_changes': bool(dirty.stdout.strip()) if ok and dirty and dirty.returncode == 0 else None,
        'script_sha256': sha(os.path.abspath(__file__)),
        'metadata': {
            'inventory_records': len(repo.inventory), 'pubmed_file_sha256': sha(metadata_path) if metadata_path else None,
            'pubmed_records': len(repo.pubmed), 'pubmed_not_found': sum(not m.get('title') for m in repo.pubmed.values()),
            'pubmed_entries_ignored': getattr(repo, 'metadata_ignored', 0), 'pubmed_fetched': [fetched[0], fetched[-1]] if fetched else None,
            'study_ids_in_repository': len(ids),
            **{f'study_ids_with_{k}': has(k) for k in ('title', 'doi', 'authors', 'pubtypes', 'abstract')},
            'repository_records_that_state_a_doi': sum(bool(claimed_doi(d)) for d in records), 'repository_study_records': len(records),
        },
    }


# Wording that the merged reviews removed from the dossier itself. Triage only.
REMOVED_CLAIMS = {
    'spermidine': {'lifespan or autophagy as human benefit': r'lebensverläng|langlebig|lifespan|life extension benefit|autophagie[- ](?:aktiv|induk|förder)|autophagy[- ](?:activ|induc|boost)'},
    'fisetin': {'senolytic effect stated as fact': r'senolytisch(?:e|er|es)? wirk|entfernt seneszent|removes senescent|clears senescent|stärkste[sr]? natürliche[sr]? senoly|strongest natural senoly'},
    'urolithin-a': {'mitochondrial benefit': r'(?:verbesser|steiger|erhöh|improv|boost|increas)\w*.{0,40}mitochond'},
    'l-tyrosin': {'stress or dopamine benefit': r'dopamin.{0,30}(?:steiger|erhöh|förder|unterstütz|boost|support)|good evidence|gute evidenz'},
    'omega-3': {'cognition or inflammation as established': r'entzündungshemm|anti-?inflammator|gut belegt|well[- ](?:established|documented|proven)'},
    'cholin': {'cognition benefit': r'(?:verbesser|steiger|förder|improv|boost|enhanc)\w*.{0,30}(?:gedächtnis|kognit|memory|cogniti)'},
    'vitamin-b12': {'methylcobalamin superior': r'(?:aktive|bioaktive|active|bioactive)\w* (?:form|b12|methylcobalamin)|besser(?:e|er)? (?:bioverfügbar|aufnahm)|superior|MTHFR',
                    'energy benefit': r'(?:mehr|steiger\w*|boost\w*|more) (?:energie|energy)'},
    'kupfer': {'immune or skin benefit': r'(?:stärk|boost)\w*.{0,20}(?:immun|haut|skin)'},
    'l-reuteri-6475': {'testosterone, oxytocin or bone as established': r'testosteron|oxytoc|oxytoz'},
    'silicium': {'hair, skin, bone as established': r'(?:stärk|verbesser|strengthen|improv)\w*.{0,30}(?:haar|haut|nägel|knochen|hair|skin|nail|bone)'},
    'trehalose': {'autophagy as human benefit': r'autophag'},
    'rhodiola': {'removed dose range': r'studiendosis|study dose|200[–-]600'},
    '5-htp': {'depression or sleep as established': r'depress|schlafqualität|sleep quality'},
}


def fetch_pubmed(pmids, out):
    """esummary in batches of 200 (no key, under 3 requests per second). Resumable."""
    cache = read_metadata(out) if os.path.exists(out) else {}
    todo = [p for p in pmids if p not in cache]
    today = datetime.date.today().isoformat()
    for i in range(0, len(todo), 200):
        batch = todo[i:i + 200]
        url = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=' + ','.join(batch)
        with urllib.request.urlopen(url, timeout=60) as fh:
            result = json.load(fh)['result']
        for p in batch:
            r = result.get(p)
            if not r or r.get('error'):
                cache[p] = {'title': '', 'error': 'not found', 'fetched': today}
                continue
            year = re.search(r'(19|20)\d\d', r.get('pubdate', ''))
            cache[p] = {'title': r['title'], 'year': int(year.group()) if year else None, 'pubtypes': r.get('pubtype', []),
                        'authors': [a['name'] for a in r.get('authors', [])], 'fetched': today,
                        'doi': next((x['value'] for x in r.get('articleids', []) if x['idtype'] == 'doi'), '')}
        write_json(out, cache)
        time.sleep(0.4)
    return cache


def fetch_abstracts(pmids, out):
    """Abstract text for the number check. Copyrighted: write_private keeps the file out of the repository."""
    cache = read_metadata(out)
    todo = [p for p in pmids if cache.get(p, {}).get('title') and 'abstract' not in cache[p]]
    for i in range(0, len(todo), 100):
        url = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=' + ','.join(todo[i:i + 100])
        with urllib.request.urlopen(url, timeout=60) as fh:
            tree = ElementTree.fromstring(fh.read())
        for art in tree.iter('PubmedArticle'):
            cache[art.findtext('MedlineCitation/PMID')]['abstract'] = ' '.join(''.join(a.itertext()) for a in art.findall('MedlineCitation/Article/Abstract/AbstractText'))
        write_json(out, cache)
        time.sleep(0.4)


def read_metadata(path):
    try:
        data = load_json(path)
    except (OSError, ValueError) as e:
        raise InputError(f'metadata file is not readable JSON ({type(e).__name__})') from None
    if not isinstance(data, dict):
        raise InputError('the metadata file is not a JSON object keyed by PMID')
    return data


def summarise(repo, result, metadata_path):
    F, extra = result['findings'], result['extra']
    rows = {}
    for code, (severity, kind) in CHECKS.items():
        hits = [f for f in F if f['code'] == code]
        d = {f['dossier'] for f in hits}
        rows[code] = {'severity': severity, 'kind': kind, 'findings': len(hits), 'dossiers': len(d), 'previously_reviewed_dossiers': len(d & set(PRIOR_REVIEWS)),
                      **({'products': len({f['product'] for f in hits})} if code.startswith('H') else {})}
    return {**provenance(repo, metadata_path),
            'dossiers': len(repo.ingredients), 'previously_reviewed': len(set(PRIOR_REVIEWS) & set(repo.ingredients)), 'products': len(repo.products),
            'unreadable_files': len(repo.unreadable), 'coverage': result['coverage'].summary(), 'checks': rows,
            'counters': dict(sorted(result['counters'].items())),
            'orphan_unrelated_entities': len(extra['orphan_unrelated_entities']), 'other_pages_citing_unrelated': len(extra['other_pages_citing_unrelated'])}


def print_summary(s):
    m = s['metadata']
    print(f"commit {s['audited_commit']}{' + uncommitted changes in data/ or src/' if s['uncommitted_content_changes'] else ''}")
    print(f"{s['dossiers']} dossiers ({s['previously_reviewed']} reviewed before), {s['products']} products, {s['unreadable_files']} unreadable files")
    print('metadata for {} study ids: title {}, DOI {}, authors {}, publication types {}, abstract {}'.format(
        m['study_ids_in_repository'], *(m[f'study_ids_with_{k}'] for k in ('title', 'doi', 'authors', 'pubtypes', 'abstract'))))
    print(f"repository records that state a DOI themselves: {m['repository_records_that_state_a_doi']} of {m['repository_study_records']}\n")
    print(f"{'coverage':32}{'total':>8}{'checked':>9}{'unverifiable':>14}{'unchecked':>11}")
    for area, c in s['coverage'].items():
        print(f"{area:32}{c['total']:8}{c['checked']:9}{c['unverifiable']:14}{c['unchecked']:11}")
    print(f"\n{'check':46}{'severity':10}{'kind':20}{'findings':>9}{'dossiers':>9}{'reviewed':>9}")
    for code, r in s['checks'].items():
        print(f"{code:46}{r['severity']:10}{r['kind']:20}{r['findings']:9}{r['dossiers']:9}{r['previously_reviewed_dossiers']:9}")
    for k, v in s['counters'].items():
        print(f'  {k}: {v}')
    print(f"  orphan graph studies with an unrelated paper: {s['orphan_unrelated_entities']}; other pages citing one: {s['other_pages_citing_unrelated']}")
    print('\nSignals for triage. "checked" means compared, not correct; no signal is not a scientific confirmation.')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--root', default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    ap.add_argument('--metadata', metavar='FILE')
    for flag, name, text in (('--summary', 'summary.json', 'aggregate counts'), ('--details', 'details.json', 'individual findings and coverage records (private)'),
                             ('--queue', 'queue.csv', 'ranked first-review and regression tracks (private)'), ('--fetch-pubmed', 'pubmed.json', 'PubMed metadata and abstracts (private)')):
        ap.add_argument(flag, nargs='?', const=name, metavar='FILE', help=text)
    a = ap.parse_args(argv)
    defaults = {'summary': 'summary.json', 'details': 'details.json', 'queue': 'queue.csv', 'fetch_pubmed': 'pubmed.json'}
    try:
        out = {}
        for key, name in defaults.items():
            value = getattr(a, key)
            if value is not None:
                # A flag without FILE carries the bare default name, which argparse cannot tell from a typed one: both go to the private folder.
                out[key] = private_path(os.path.join(a.root, DEFAULT_DIR, name) if value == name else value)
        if len(set(out.values())) < len(out) or (a.metadata and os.path.realpath(a.metadata) in out.values()):
            raise UnsafeOutput('two outputs, or an output and --metadata, name the same file')
        repo = Repo(a.root)
        meta = a.metadata
        if a.fetch_pubmed:
            ids = {str(d['pmid']) for d in repo.registry.values() if d.get('pmid')} | set(repo.kg_studies)
            ids |= {pmid_of(r['target']) for rs in repo.kg_relations.values() for r in rs} - {None}
            for loc in repo.mdx.values():
                for fm, body in loc.values():
                    ids |= {str(s['pmid']) for s in fm.get('key_studies') or [] if s.get('pmid')} | prose_pmids(body)
            for text in repo.other_pages.values():
                ids |= prose_pmids(text)
            fetch_pubmed(sorted((p for p in ids if p.isdigit()), key=int), out['fetch_pubmed'])
            fetch_abstracts([str(d['pmid']) for d in repo.registry.values() if d.get('pmid')], out['fetch_pubmed'])
            meta = out['fetch_pubmed']
        if meta:
            repo.add_metadata(read_metadata(meta))
        result = run(repo)
        summary = summarise(repo, result, meta)
        print_summary(summary)
        if 'summary' in out:
            write_json(out['summary'], summary)
        if 'details' in out:
            write_json(out['details'], {'audited_commit': summary['audited_commit'], 'findings': result['findings'], 'coverage': result['coverage'].records,
                                        **result['extra'], 'products_of': {k: sorted(v) for k, v in result['products_of'].items()}})
        if 'queue' in out:
            write_queue(out['queue'], queue(repo, result))
    except (InputError, UnsafeOutput) as e:
        print(f'error: {e}', file=sys.stderr)
        return 2
    return 3 if repo.unreadable else 0


if __name__ == '__main__':
    sys.exit(main())

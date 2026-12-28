#!/usr/bin/env python3
"""Read-only data-integrity audit across all ingredient dossiers.

Deterministic: no language model, no writes to content. It answers "how
widespread is defect X", which `pnpm audit:citations` (deep, per reviewed batch)
deliberately does not.

Public output (stdout, --summary FILE): aggregate counts only.
Private output (--details FILE): individual findings. Keep it out of the
repository; reports/ and audit-private/ are git-ignored.

Truth for a PMID comes from data/audit/fulltext-links.json (titles resolved by
Europe PMC), extended by an optional PubMed metadata file:
  {"<pmid>": {"title": str, "year": int, "doi": str, "pubtypes": [str], "authors": [str]}}
Build it with --fetch-pubmed FILE (needs access to eutils.ncbi.nlm.nih.gov). It also
stores abstracts of registry studies for the number check, so keep FILE private.

Every check is a triage signal. Whether a statement is right stays a human decision.

Usage:
  python3 scripts/audit-dossier-integrity.py [--root DIR] [--metadata FILE]
      [--summary FILE] [--details FILE] [--queue CSV] [--fetch-pubmed FILE]
"""
import argparse
import collections
import csv
import glob
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request
from xml.etree import ElementTree

import yaml

# Dossiers corrected and reviewed in PRs #17-#58. Update when a review is merged.
REVIEWED = {
    '5-htp', 'rhodiola', 'trehalose', 'spermidine', 'l-tyrosin', 'urolithin-a',
    'omega-3', 'fisetin', 'cholin', 'vitamin-b12', 'kupfer', 'l-reuteri-6475', 'silicium',
}
CLAIM_RELATIONS = ('wird_eingesetzt_fuer', 'kontraindiziert_bei')
SEVERITY = {
    'A1-page-cites-other-paper': 'critical',
    'A8-source-cites-off-topic-paper': 'medium',
    'A9-study-links-dossier-one-way': 'medium',
    'A2-unrelated-paper-graph-relation': 'high',
    'A3-title-uncertain': 'medium',
    'A4-year-differs': 'low',
    'A5-study-set-differs': 'medium',
    'A6-author-differs': 'medium',
    'A7-no-truth': 'info',
    'B1-clinical-trial-as-rct': 'medium',
    'B2-registry-rct-not-confirmed': 'medium',
    'B3-rct-understated': 'low',
    'B4-other-mapping-too-strong': 'medium',
    'C1-level-1-2-too-few-rcts': 'high',
    'C2-level-1-no-meta-analysis': 'medium',
    'C3-level-4-5-with-human-trials': 'medium',
    'D1-dose-label-implausible': 'critical',
    'D2-dose-zero': 'low',
    'D3-dose-basis-unstated': 'medium',
    'D4-text-says-several-doses-per-day': 'high',
    'E1-alias-shared-by-dossiers': 'medium',
    'E2-alias-distinct-form': 'medium',
    'F1-favourable-rating-with-warning-no-scope': 'high',
    'F2-favourable-rating-no-scope': 'medium',
    'G1-effect-without-source': 'high',
    'G2-contraindication-without-source': 'high',
    'G3-note-contradicts-effect': 'high',
    'G4-source-is-unrelated-paper': 'high',
    'I1-finding-numbers-not-in-abstract': 'high',
    'H1-product-score-above-level': 'high',
    'H2-product-cites-removed-claim': 'high',
    'H3-product-dose-claim': 'medium',
    'H4-product-dose-unit-error': 'critical',
}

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
    A, B = tokens(a), tokens(b)
    if norm(a) == norm(b):
        return 1.0
    if not A or not B:
        return 0.0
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


def normal_numbers(text):
    text = re.sub(r'(?<=\d)[,\u2009\u202f\u00a0 ](?=\d{3}\b)', '', str(text or '').replace('\u00b7', '.'))
    return {n.rstrip('0').rstrip('.') if '.' in n else n for n in re.findall(r'\d+(?:\.\d+)?', text)}


def finding_numbers(text):
    """Numbers a reader can check: at least two digits or a decimal, no years, no names such as B12 or 25(OH)D."""
    text = re.sub(r'25[- ]?\(?OH\)?[- ]?D|&\w+;', ' ', str(text))
    return {n for n in normal_numbers(re.sub(r'\b[A-Za-z]+-?\d+\b', ' ', text))
            if (len(n) > 1) and not re.fullmatch(r'(?:19|20)\d\d', n)}


def load_yaml(path):
    with open(path, encoding='utf8') as fh:
        return next(yaml.safe_load_all(fh))


def load_json(path):
    with open(path, encoding='utf8') as fh:
        return json.load(fh)


def frontmatter(path):
    text = open(path, encoding='utf8').read()
    m = re.match(r'---\n(.*?)\n---\n?(.*)', text, re.S)
    return (yaml.safe_load(m.group(1)) or {}, m.group(2)) if m else ({}, text)


class Repo:
    def __init__(self, root):
        g = lambda p: sorted(glob.glob(os.path.join(root, p), recursive=True))
        slug = lambda f: os.path.splitext(os.path.basename(f))[0]
        self.root = root
        self.ingredients = {slug(f): load_yaml(f) for f in g('data/sources/ingredients/*.yaml')}
        self.products = {slug(f): load_yaml(f) for f in g('data/sources/products/*.yaml')}
        self.registry = {}
        for f in g('data/sources/studies/*.yaml'):
            d = load_yaml(f)
            self.registry[str(d['id'])] = d
        self.kg_studies = {slug(f)[7:]: load_json(f) for f in g('data/entities/studies/studie-*.json')}
        self.kg_relations = {slug(f): load_json(f).get('relations', []) for f in g('data/relations/by-entity/*.json')}
        self.mdx = {'de': {}, 'en': {}}
        for loc, p in (('de', 'src/content/ingredients/*.mdx'), ('en', 'src/content/en/ingredients/*.mdx')):
            for f in g(p):
                self.mdx[loc][slug(f)] = frontmatter(f)
        self.other_pages = {os.path.relpath(f, root): open(f, encoding='utf8').read() for f in g('src/content/**/*.mdx')
                            if '/ingredients/' not in f and '/products/' not in f}
        links = load_json(os.path.join(root, 'data/audit/fulltext-links.json'))['rows']
        self.truth = {str(r['pmid']): {'title': r['title'], 'year': r['year'], 'doi': r['doi'], 'source': 'inventory'}
                      for r in links if r['pmid'] and r['title']}
        gen = open(os.path.join(root, 'data/scripts/generate-from-source.ts'), encoding='utf8').read()
        block = re.search(r'STUDY_TYPE_TO_EVIDENCE[^{]*{(.*?)};', gen, re.S).group(1)
        STUDY_TYPE_TO_EVIDENCE.update(re.findall(r"'([^']+)':\s*'([^']+)'", block))


pmid_of = lambda x: (re.search(r'(?:pmid[-:]\s*|studie-)(\d{4,9})$', str(x or '')) or [None, None])[1]
prose_pmids = lambda t: set(re.findall(r'(?:PMID:?\s*|pubmed\.ncbi\.nlm\.nih\.gov/)(\d{4,9})', str(t or '')))


def computed_verdict(ratings, evidence):
    """src/utils/scoring.ts: composite weights and the evidence cap."""
    w = {'valueForMoney': .15, 'productQuality': .30, 'labelHonesty': .25, 'thirdPartyTesting': .15}
    total = evidence * .15 + sum(ratings[k]['score'] * v for k, v in w.items())
    if evidence < 3:
        return 'nicht-empfehlenswert'
    if evidence > 5 and total >= 7 - 1e-9:
        return 'empfehlenswert'
    return 'akzeptabel' if total >= 5.5 - 1e-9 else 'nicht-empfehlenswert'


def run(repo):
    F = []
    counters = collections.Counter()

    def add(code, slug, **kw):
        F.append({'code': code, 'severity': SEVERITY[code], 'dossier': slug, 'reviewed': slug in REVIEWED, **kw})

    products_of = collections.defaultdict(set)
    for pid, p in repo.products.items():
        for c in p['meta'].get('containedIngredients') or []:
            products_of[c['slug']].add(pid)

    # A. identity -------------------------------------------------------------
    verdict = {}  # (layer, pmid) -> (class, claimed title)
    def judge(pmid, title, authors, year):
        t = repo.truth.get(pmid)
        if not t:
            return 'no-truth'
        o = title_overlap(title, t['title'])
        author_ok = bool(t.get('authors')) and same_author(authors, t['authors'][0])
        if o < 0.35 and not author_ok:
            return 'unrelated'
        if o < 0.6 and not author_ok:
            return 'uncertain'
        return 'ok'

    claims = collections.defaultdict(dict)  # pmid -> layer -> record
    for d in repo.registry.values():
        if d.get('pmid'):
            claims[str(d['pmid'])]['registry'] = d
    for p, e in repo.kg_studies.items():
        claims[p]['kg-entity'] = e
    for p, layers in claims.items():
        for layer, d in layers.items():
            verdict[(layer, p)] = judge(p, d.get('title'), d.get('authors'), d.get('year'))
            counters[f'identity:{layer}:{verdict[(layer, p)]}'] += 1
    unrelated = {p for (l, p), v in verdict.items() if v == 'unrelated'}

    for slug, d in repo.ingredients.items():
        keys = {pmid_of(k.get('ref')) or str(k.get('pmid') or '') for k in d['key_studies']} - {''}
        rels = {pmid_of(r['target']) for r in d['relations'] if r['relation'] == 'basiert_auf_studie'} - {None}
        kg = {pmid_of(r['target']) for r in repo.kg_relations.get(slug, []) if r['relation'] == 'basiert_auf_studie'} - {None}
        prose = set()
        for loc in ('de', 'en'):
            prose |= prose_pmids(d['locales'][loc]['body']) | prose_pmids(d['locales'][loc]['evidenceSummary'])
        page = set()
        for loc in ('de', 'en'):
            fm, body = repo.mdx[loc].get(slug, ({}, ''))
            for s in fm.get('key_studies') or []:
                p = str(s.get('pmid') or '')
                if not p:
                    continue
                page.add(p)
                v = judge(p, s.get('title'), s.get('authors'), s.get('year'))
                if v == 'unrelated':
                    add('A1-page-cites-other-paper', slug, pmid=p, locale=loc, also_in_source=p in keys, claimed=s.get('title'), actual=repo.truth[p]['title'])
                elif v == 'uncertain':
                    add('A3-title-uncertain', slug, pmid=p, layer=f'page-{loc}', claimed=s.get('title'), actual=repo.truth[p]['title'])
        for p in sorted(keys):
            r = claims[p].get('registry')
            if not r:
                continue
            v, t = verdict[('registry', p)], repo.truth.get(p)
            if v == 'unrelated':
                add('A3-title-uncertain', slug, pmid=p, layer='registry', claimed=r['title'], actual=t['title'])
            elif v == 'uncertain':
                add('A3-title-uncertain', slug, pmid=p, layer='registry', claimed=r['title'], actual=t['title'])
            elif v == 'no-truth':
                add('A7-no-truth', slug, pmid=p, layer='registry', claimed=r['title'])
            # The registry title was once aligned with the PMID without checking the paper itself.
            # Signal: the true title names neither the ingredient nor anything in the finding.
            title = (t or r)['title']
            named = mentions_ingredient(title, [slug, *d['meta']['title'].values(), *d['meta']['aliases']])
            finding = next(k['finding'] for k in d['key_studies'] if p in (pmid_of(k.get('ref')), str(k.get('pmid'))))
            shared = tokens(title) & tokens(' '.join(finding.values()))
            if not named and len(shared) <= 1:
                add('A8-source-cites-off-topic-paper', slug, pmid=p, title=title, shared_terms=sorted(shared), key_studies=len(keys))
            nums, seen = finding_numbers(finding['en']), normal_numbers((t or {}).get('abstract'))
            if len(nums) >= 2 and seen and not any(n in seen for n in nums):
                add('I1-finding-numbers-not-in-abstract', slug, pmid=p, numbers=sorted(nums), author_differs=not same_author(r.get('authors'), (t.get('authors') or [''])[0]))
            counters['findings:with-2-numbers-and-abstract'] += bool(len(nums) >= 2 and seen)
            if t and v == 'ok':
                if str(t.get('year') or '').isdigit() and abs(int(t['year']) - int(r['year'])) > 1:
                    add('A4-year-differs', slug, pmid=p, claimed=r['year'], actual=t['year'])
                if t.get('authors') and not re.search(r'group|investigators|consortium', str(r.get('authors')), re.I) and not same_author(r.get('authors'), t['authors'][0]):
                    add('A6-author-differs', slug, pmid=p, claimed=r['authors'], actual=t['authors'][0])
        for p in sorted(rels | kg):
            e = claims[p].get('kg-entity') or claims[p].get('registry')
            if e and verdict.get(('kg-entity', p), verdict.get(('registry', p))) == 'unrelated':
                add('A2-unrelated-paper-graph-relation', slug, pmid=p, claimed=e['title'], actual=repo.truth[p]['title'], also_key_study=p in keys)
        diff = {'key_study_without_relation': sorted(keys - rels), 'relation_without_key_study': sorted(rels - keys),
                'graph_not_in_source': sorted(kg - rels), 'page_not_in_source': sorted(page - keys)}
        if any(diff.values()):
            add('A5-study-set-differs', slug, **{k: v for k, v in diff.items() if v})

        back = {k[7:] for k, rs in repo.kg_relations.items() if k.startswith('studie-')
                for x in rs if x['relation'] == 'basiert_auf_studie' and x['target'] == slug}
        if back - kg:
            add('A9-study-links-dossier-one-way', slug, pmids=sorted(back - kg), other_paper=sorted((back - kg) & unrelated))

        # B. study types ------------------------------------------------------
        for p in sorted(keys | rels):
            r = claims[p].get('registry')
            if not r or not r.get('study_type'):
                continue
            st, tier = r['study_type'], STUDY_TYPE_TO_EVIDENCE.get(r['study_type'], 'expert_review')
            types = set((repo.truth.get(p) or {}).get('pubtypes') or [])
            is_rct = 'Randomized Controlled Trial' in types
            if st.startswith('Clinical Trial') and tier == 'human_rct':
                add('B1-clinical-trial-as-rct', slug, pmid=p, study_type=st,
                    pubmed='rct' if is_rct else 'not-listed-as-rct' if types else 'not-checked')
            elif st in ('Multicenter Study', 'Controlled Clinical Trial') and tier == 'human_rct' and not is_rct:
                add('B4-other-mapping-too-strong', slug, pmid=p, study_type=st)
            if types and st == 'RCT' and not is_rct:
                add('B2-registry-rct-not-confirmed', slug, pmid=p, pubmed=sorted(types))
            if types and is_rct and tier not in ('human_rct', 'meta_analysis'):
                add('B3-rct-understated', slug, pmid=p, study_type=st)

        # C. evidence level ---------------------------------------------------
        level = int(d['meta']['evidenceLevel'])
        kinds = collections.Counter()
        for p in keys:
            r = claims[p].get('registry') or {}
            if p in unrelated:
                kinds['unrelated'] += 1
                continue
            st = str(r.get('study_type') or '').lower()
            types = set((repo.truth.get(p) or {}).get('pubtypes') or [])
            title = f"{r.get('title', '')} {(repo.truth.get(p) or {}).get('title', '')}".lower()
            animal = bool(re.search(r'\b(mice|mouse|rats?|murine|in vitro|drosophila|yeast|elegans)\b', title))
            if 'meta' in st or 'Meta-Analysis' in types or 'meta-anal' in title or 'umbrella' in st or 'systematic review' in st:
                kinds['meta'] += 1
            elif ('rct' == st or 'Randomized Controlled Trial' in types or 'randomi' in title or 'placebo' in title or 'double-blind' in title) and not animal:
                kinds['rct'] += 1
            elif 'trial' in st and not animal:
                kinds['trial'] += 1
            elif animal:
                kinds['animal'] += 1
            else:
                kinds['other'] += 1
        profile = dict(kinds)
        if level == 1 and not kinds['meta']:
            add('C2-level-1-no-meta-analysis', slug, level=level, key_studies=profile)
        if (level == 1 and kinds['meta'] + kinds['rct'] < 2) or (level == 2 and kinds['meta'] + kinds['rct'] < 1):
            add('C1-level-1-2-too-few-rcts', slug, level=level, key_studies=profile)
        if level >= 4 and kinds['meta'] + kinds['rct'] + kinds['trial']:
            add('C3-level-4-5-with-human-trials', slug, level=level, key_studies=profile)

        # D. dose -------------------------------------------------------------
        dose = d['meta'].get('typical_dose_mg')
        if dose is not None:
            counters['dose:set'] += 1
            if dose == 0:
                add('D2-dose-zero', slug)
            elif slug in DOSE_CEILING_MG and dose > DOSE_CEILING_MG[slug]:
                add('D1-dose-label-implausible', slug, label=f'{dose} mg/day')
            else:
                add('D3-dose-basis-unstated', slug, dose_mg=dose)
                n = f'{dose:,}'.replace(',', '.') if dose >= 1000 else str(dose).replace('.', ',')
                rx = rf'(?<![\d.,]){re.escape(n)} ?mg[^\n|]{{0,25}}?\b(?:[2-4]|zwei|drei|vier)(?:[–-][2-4])?(?:mal|[ -]?[x×])|(?:[2-4](?:[–-][2-4])?(?:mal| ?[x×])|zweimal|dreimal)[^\n|]{{0,20}}?(?<![\d.,]){re.escape(n)} ?mg'
                m = re.search(rx, d['locales']['de']['body'], re.I)
                if m:
                    add('D4-text-says-several-doses-per-day', slug, dose_mg=dose, text=m.group(0))

        # F. safety -----------------------------------------------------------
        rating, scope = d['meta']['safety_rating'], d['meta'].get('safety_scope')
        if rating in ('safe', 'likely-safe') and not scope:
            text = d['locales']['de']['body'] + ' ' + d['locales']['de']['evidenceSummary']
            hits = sorted(k for k, rx in WARNING_TEXT.items() if re.search(rx, text, re.I))
            contra = sorted(r['target'] for r in d['relations'] if r['relation'] == 'kontraindiziert_bei')
            if contra:
                add('F1-favourable-rating-with-warning-no-scope', slug, rating=rating, contraindications=contra, text_warnings=hits)
            else:
                add('F2-favourable-rating-no-scope', slug, rating=rating, text_warnings=hits)

        # G. relations --------------------------------------------------------
        for r in d['relations']:
            if r['relation'] not in CLAIM_RELATIONS:
                continue
            counters[f'relations:{r["relation"]}'] += 1
            note = r.get('note') or ''
            if not r.get('source') or r['source'] == 'expert-review':
                add('G1-effect-without-source' if r['relation'] == 'wird_eingesetzt_fuer' else 'G2-contraindication-without-source', slug,
                    target=r['target'], has_note=bool(note), confidence=r.get('confidence'))
            elif pmid_of(r['source']) in unrelated:
                add('G4-source-is-unrelated-paper', slug, target=r['target'], pmid=pmid_of(r['source']))
            if r['relation'] == 'wird_eingesetzt_fuer' and NEGATIVE_NOTE.search(note):
                add('G3-note-contradicts-effect', slug, target=r['target'], note=note, confidence=r.get('confidence'))

    # E. aliases ----------------------------------------------------------------
    owners = collections.defaultdict(set)
    for slug, d in repo.ingredients.items():
        for a in [slug, d['meta']['title']['de'], d['meta']['title']['en'], *d['meta']['aliases']]:
            owners[norm(a)].add(slug)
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
    cap = {1: 10, 2: 8, 3: 6, 4: 4, 5: 2}  # AGENTS.md rubric for evidenceForIngredient
    for pid, p in repo.products.items():
        slugs = [c['slug'] for c in p['meta'].get('containedIngredients') or [] if c['slug'] in repo.ingredients]
        main = p['meta'].get('ingredient')
        if main not in repo.ingredients:
            main = slugs[0] if slugs else None
        if not main:
            continue
        lvl = min(int(repo.ingredients[s]['meta']['evidenceLevel']) for s in (slugs or [main]))
        score = p['ratings']['evidenceForIngredient']['score']
        if score > cap[lvl]:
            add('H1-product-score-above-level', main, product=pid, score=score, level=lvl, rubric_max=cap[lvl],
                verdict_now=computed_verdict(p['ratings'], score), verdict_at_rubric_max=computed_verdict(p['ratings'], cap[lvl]))
        dose = p['meta'].get('doseMg') or 0
        if len(slugs) == 1 and main in DOSE_CEILING_MG and dose >= 20 * DOSE_CEILING_MG[main]:
            add('H4-product-dose-unit-error', main, product=pid, dose_mg=dose)
        text = json.dumps({'r': p['ratings'], 'l': p.get('locales')}, ensure_ascii=False)
        for s in slugs:
            for label, rx in REMOVED_CLAIMS.get(s, {}).items():
                m = re.search(rx, text, re.I)
                if m:
                    add('H2-product-cites-removed-claim', s, product=pid, claim=label, text=text[max(0, m.start() - 60):m.end() + 60])
        m = re.search(r'(?:volle?|full|wirksame|effective|klinisch(?:e|en)?|clinical(?:ly)?)[ -](?:studien|study|klinische|clinical|wirksame|effective)?[ -]?dos(?:is|e|ierung|age|ing)|studiendosis|study dose', text, re.I)
        if m:
            add('H3-product-dose-claim', main, product=pid, text=text[max(0, m.start() - 60):m.end() + 60])

    # registry-level facts
    counters['registry:with-pmid'] = sum(1 for d in repo.registry.values() if d.get('pmid'))
    counters['registry:with-doi-field'] = sum(1 for d in repo.registry.values() if d.get('doi'))
    ct = [str(d['pmid']) for d in repo.registry.values() if str(d.get('study_type', '')).startswith('Clinical Trial') and d.get('pmid')]
    counters['registry:clinical-trial'] = len(ct)
    counters['registry:clinical-trial-pubmed-rct'] = sum('Randomized Controlled Trial' in (repo.truth.get(p, {}).get('pubtypes') or []) for p in ct)
    linked = {pmid_of(r['target']) for rs in repo.kg_relations.values() for r in rs if r['relation'] == 'basiert_auf_studie'}
    dossier_linked = {pmid_of(r['target']) for s in repo.ingredients for r in repo.kg_relations.get(s, [])}
    counters['graph:unrelated-entities'] = sum(v == 'unrelated' and l == 'kg-entity' for (l, _), v in verdict.items())
    counters['graph:unrelated-entities-linked-from-dossier'] = sum(v == 'unrelated' and l == 'kg-entity' and p in dossier_linked for (l, p), v in verdict.items())
    orphans = [{'pmid': p, 'claimed': repo.kg_studies[p]['title'], 'actual': repo.truth[p]['title'], 'linked': p in linked}
               for (l, p), v in sorted(verdict.items()) if l == 'kg-entity' and v == 'unrelated' and p not in dossier_linked]
    pages = []
    for f, text in repo.other_pages.items():
        for p in sorted(prose_pmids(text)):
            if p in unrelated:
                pages.append({'file': f, 'pmid': p, 'actual': repo.truth[p]['title']})
    return F, counters, {'orphan_unrelated_entities': orphans, 'other_pages_citing_unrelated': pages}, products_of


# Queue weights: exposure of readers first, then broken evidence, then scope. Change them here, not by hand in the list.
WEIGHTS = {'D1-dose-label-implausible': 10, 'H4-product-dose-unit-error': 2, 'source-cites-other-paper': 4, 'A8-source-cites-off-topic-paper': .5, 'A1-page-cites-other-paper': 1,
           'A6-author-differs': 2, 'I1-finding-numbers-not-in-abstract': 2, 'C1-level-1-2-too-few-rcts': 3, 'C2-level-1-no-meta-analysis': 1,
           'F1-favourable-rating-with-warning-no-scope': 3, 'G2-contraindication-without-source': 1, 'D4-text-says-several-doses-per-day': 1,
           'E1-alias-shared-by-dossiers': 1, 'H1-product-score-above-level': 1}


def queue(repo, findings, products_of):
    rows = {}
    for slug, d in repo.ingredients.items():
        if slug in REVIEWED:
            continue
        mine = [f for f in findings if f['dossier'] == slug]
        count = collections.Counter(f['code'] for f in mine)
        wrong = {f['pmid'] for f in mine if f['code'].startswith('A1') and f['also_in_source']}
        # A8 alone is a word-match signal with many false positives: low weight, never counted as a wrong paper.
        count['source-cites-other-paper'] = len(wrong)
        count['A1-page-cites-other-paper'] = len({f['pmid'] for f in mine if f['code'].startswith('A1')})
        left = len(d['key_studies']) - len(wrong)
        score = sum(WEIGHTS[c] * min(n, 4) for c, n in count.items() if c in WEIGHTS) + (4 if left == 0 else 0) + min(len(products_of[slug]), 10) * .3
        rows[slug] = {'dossier': slug, 'score': round(score, 1), 'level': d['meta']['evidenceLevel'], 'safety': d['meta']['safety_rating'],
                      'products': len(products_of[slug]), 'key_studies': len(d['key_studies']), 'off_topic_in_source': len(wrong), 'key_studies_left': left,
                      'other_papers_on_page': count['A1-page-cites-other-paper'], 'author_differs': count['A6-author-differs'],
                      'numbers_not_in_abstract': count['I1-finding-numbers-not-in-abstract'],
                      'unsourced_contraindications': count['G2-contraindication-without-source'], 'unsourced_effects': count['G1-effect-without-source']}
    return sorted(rows.values(), key=lambda r: (-r['score'], r['dossier']))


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
    cache = load_json(out) if os.path.exists(out) else {}
    todo = [p for p in pmids if p not in cache]
    for i in range(0, len(todo), 200):
        batch = todo[i:i + 200]
        url = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=' + ','.join(batch)
        with urllib.request.urlopen(url, timeout=60) as fh:
            result = json.load(fh)['result']
        for p in batch:
            r = result.get(p)
            if not r or r.get('error'):
                cache[p] = {'title': '', 'error': 'not found'}
                continue
            year = re.search(r'(19|20)\d\d', r.get('pubdate', ''))
            cache[p] = {'title': r['title'], 'year': int(year.group()) if year else None, 'pubtypes': r.get('pubtype', []),
                        'authors': [a['name'] for a in r.get('authors', [])],
                        'doi': next((x['value'] for x in r.get('articleids', []) if x['idtype'] == 'doi'), '')}
        with open(out, 'w', encoding='utf8') as fh:
            json.dump(cache, fh, ensure_ascii=False, indent=1)
        time.sleep(0.4)
    return cache


def fetch_abstracts(pmids, out):
    """Abstract text for the number check. Copyrighted: keep the file in a private, git-ignored place."""
    cache = load_json(out)
    todo = [p for p in pmids if cache.get(p, {}).get('title') and 'abstract' not in cache[p]]
    for i in range(0, len(todo), 100):
        url = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=' + ','.join(todo[i:i + 100])
        with urllib.request.urlopen(url, timeout=60) as fh:
            tree = ElementTree.fromstring(fh.read())
        for art in tree.iter('PubmedArticle'):
            cache[art.findtext('MedlineCitation/PMID')]['abstract'] = ' '.join(''.join(a.itertext()) for a in art.findall('MedlineCitation/Article/Abstract/AbstractText'))
        with open(out, 'w', encoding='utf8') as fh:
            json.dump(cache, fh, ensure_ascii=False, indent=1)
        time.sleep(0.4)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--root', default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    ap.add_argument('--metadata')
    ap.add_argument('--summary')
    ap.add_argument('--details')
    ap.add_argument('--queue', metavar='CSV', help='ranked list of unreviewed dossiers (private)')
    ap.add_argument('--fetch-pubmed', metavar='FILE')
    a = ap.parse_args()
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
        fetch_pubmed(sorted((p for p in ids if p.isdigit()), key=int), a.fetch_pubmed)
        fetch_abstracts([str(d['pmid']) for d in repo.registry.values() if d.get('pmid')], a.fetch_pubmed)
        meta = a.fetch_pubmed
    if meta:
        for p, m in load_json(meta).items():
            if m.get('title'):
                repo.truth[p] = {**repo.truth.get(p, {}), **m}
    F, counters, extra, products_of = run(repo)

    rows = {}
    for code in SEVERITY:
        hits = [f for f in F if f['code'] == code]
        d = {f['dossier'] for f in hits}
        rows[code] = {'severity': SEVERITY[code], 'findings': len(hits), 'dossiers': len(d), 'reviewed_dossiers': len(d & REVIEWED),
                      **({'products': len({f['product'] for f in hits})} if code.startswith('H') else {})}
    summary = {'dossiers': len(repo.ingredients), 'reviewed': len(REVIEWED & set(repo.ingredients)), 'products': len(repo.products),
               'checks': rows, 'counters': dict(sorted(counters.items())),
               'orphan_unrelated_entities': len(extra['orphan_unrelated_entities']),
               'other_pages_citing_unrelated': len(extra['other_pages_citing_unrelated'])}
    print(f"{summary['dossiers']} dossiers ({summary['reviewed']} reviewed), {summary['products']} products\n")
    print(f"{'check':46}{'severity':10}{'findings':>9}{'dossiers':>9}{'reviewed':>9}")
    for code, r in rows.items():
        print(f"{code:46}{r['severity']:10}{r['findings']:9}{r['dossiers']:9}{r['reviewed_dossiers']:9}")
    for k, v in summary['counters'].items():
        print(f'  {k}: {v}')
    print(f"  orphan graph studies with an unrelated paper: {summary['orphan_unrelated_entities']}; other pages citing one: {summary['other_pages_citing_unrelated']}")
    for path, data in ((a.summary, summary), (a.details, {'findings': F, **extra, 'products_of': {k: sorted(v) for k, v in products_of.items()}})):
        if path:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
            with open(path, 'w', encoding='utf8') as fh:
                json.dump(data, fh, ensure_ascii=False, indent=1)
    if a.queue:
        rows = queue(repo, F, products_of)
        with open(a.queue, 'w', encoding='utf8', newline='') as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)
    return 0


if __name__ == '__main__':
    sys.exit(main())

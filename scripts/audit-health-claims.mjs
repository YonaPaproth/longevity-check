#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { isNegatedOrNullResult, sentenceAt } from './lib/claim-negation.mjs';
import { EXCEPTIONS_FILE, exceptionKey, loadExceptions, normalizeSentence } from './lib/claim-exceptions.mjs';
import { compareToBaseline, readBaseline, writeBaseline } from './lib/baseline.mjs';

// Health-claim wording audit.
// Usage: pnpm audit:health-claims [--json] [--root <dir>] [--baseline <file>] [--update-baseline] [--report-only] [paths...]
//   --root <dir>         repository root (default: derived from this file, never from cwd)
//   --baseline <file>    compare with an explicit baseline; only NEW high findings block (exit 2)
//   --update-baseline    rewrite the baseline from the current findings (explicit, never used by CI)
//   --report-only        always exit 0 (findings are still printed and written to --json output)
const ARGV = process.argv.slice(2);
const root = resolveRoot(ARGV);

const DEFAULT_GLOBS = [
  'src/content/ingredients',
  'src/content/products',
  'src/content/claims',
  'src/content/research-review',
  'src/content/en/ingredients',
  'src/content/en/products',
  'src/content/en/claims',
  'src/content/en/research-review',
  'src/pages',
].filter((p) => fs.existsSync(path.join(root, p)));

// Blocking policy and language coverage, printed with every run so nobody mistakes this for full coverage:
//  - With a baseline only NEW findings of severity HIGH fail the run (exit 2). New MEDIUM findings are reported only.
//  - The rules are written in GERMAN. English content is scanned, but English-only wording (for example
//    "cures", "treats", "clinically proven") is NOT detected; only terms shared with German (depression,
//    diabetes, cortisol, longevity, ...) match. English rules are deferred to a separate issue.
const POLICY_NOTE = 'Blocking: only NEW high-severity findings fail; new medium findings are reported only.';
const LANGUAGE_NOTE = 'Rules are German-language only. English files are scanned, but English-only wording is NOT detected (deferred).';

const TEXT_EXTENSIONS = new Set(['.md', '.mdx', '.astro', '.html', '.txt', '.json']);

const RULES = [
  {
    id: 'disease-treatment',
    severity: 'high',
    reason: 'Can read like treatment / prevention / disease-risk language for foods or supplements.',
    patterns: [
      /\bheilt\b/gi,
      /\blindert\b/gi,
      /\btherapie\b/gi,
      /\bbehandl(?:ung|en|t)\b/gi,
      /\bvorbeug(?:en|ung)\b/gi,
      /\bkrankheit(?:en)?\b/gi,
      /\bdepression(?:en)?\b/gi,
      /\bburn-?out\b/gi,
      /\barthrose\b/gi,
      /\bdiabet(?:es|iker|isch)?\b/gi,
      /\bosteoporose\b/gi,
      /\bmakuladegeneration\b/gi,
      /\barterienverkalkung\b/gi,
      /\bneurodegenerativ(?:e|en)?\b/gi,
      /\bherzinsuffizienz\b/gi,
      /\brisikoreduktion\b/gi,
      /\bherzges[üu]nder\b/gi,
    ],
  },
  {
    id: 'unapproved-effect',
    severity: 'high',
    reason: 'Strong health-effect wording that may be interpreted as a health claim.',
    patterns: [
      /\bbelegt f[üu]r\b/gi,
      /\bgut belegt\b/gi,
      /\bnachweislich\b/gi,
      /\bwirkt\b/gi,
      /\bwirksam\b/gi,
      /\bverbessert\b/gi,
      /\bsenkt\b/gi,
      /\berh[öo]ht\b/gi,
      /\bsch[üu]tzt\b/gi,
      /\bregeneriert\b/gi,
      /\bverl[äa]ngert\b/gi,
      /\banti-?aging\b/gi,
      /\blongevity\b/gi,
      /\bneuroprotekt(?:ion|iv)\b/gi,
    ],
  },
  {
    id: 'drug-comparison',
    severity: 'high',
    reason: 'Drug-like comparison or replacement language is especially risky.',
    patterns: [
      /nat[üu]rlich(?:e|es|er)?\s+ozempic/gi,
      /nat[üu]rlich(?:e|es|er)?\s+ibuprofen/gi,
      /\bersetzt\b/gi,
      /\bwie\s+ozempic\b/gi,
      /\bwie\s+ibuprofen\b/gi,
      /\bpharma(?:zeutisch|n[aä]her)?\b/gi,
    ],
  },
  {
    id: 'absolute-safety-marketing',
    severity: 'medium',
    reason: 'Absolute or promotional safety wording can be misleading.',
    patterns: [
      /\bsicher\b/gi,
      /\bperfekt\b/gi,
      /\bideal\b/gi,
      /\btop-preis\b/gi,
      /\bwundermittel\b/gi,
      /\ballheilmittel\b/gi,
      /\bohne nebenwirkungen\b/gi,
      /\bkeine nebenwirkungen\b/gi,
    ],
  },
  {
    id: 'sleep-stress-mood',
    severity: 'medium',
    reason: 'These topics are common health-claim hotspots for supplements in the EU.',
    patterns: [
      /\bschlaf(?:qualit[äa]t|st[öo]rungen?)?\b/gi,
      /\bstress(?:reduktion)?\b/gi,
      /\bstimmung\b/gi,
      /\bcortisol\b/gi,
      /\bgelassenheit\b/gi,
      /\bfokus\b/gi,
      /\bkonzentration\b/gi,
    ],
  },
];

const ALLOW_CONTEXT_PATTERNS = [
  /redaktioneller hinweis/i,
  /rechtlicher hinweis/i,
  /rechtlicher kontext/i,
  /kein(?:e|er)?\s+(zul[aä]ssig(?:e|er)?|zugelassen(?:e|er)?)/i,
  /nicht\s+zugelassen/i,
  /nicht\s+zul[aä]ssig/i,
  /keine?\s+health\s*claims?/i,
  /kein\s+health\s*claim/i,
  /health\s*claim/i,
  /claim-?check/i,
  /der claim/i,
  /unser urteil/i,
  /was efsa/i,
  /was bfr/i,
  /was efsa\s*\/\s*bfr/i,
  /gleichsetzung/i,
  /werbliche aussage/i,
  /werbliche gesundheitsaussage/i,
  /rechtlich problematisch/i,
  /rechtlich riskant/i,
  /rechtlich heikel/i,
  /als werbliche/i,
  /darf .* nicht/i,
  /nicht automatisch als claim/i,
  /^>/, // quoted claim block in markdown
  /^\s*-\s*title:/i,
  /^slug:/i,
  /^vendor:/i,
  /pharma-qualität/i,
  /prohealth longevity/i,
  /life extension longevity mix/i,
];

const SUGGESTION_MAP = [
  [/\bbelegt f[üu]r\b/gi, 'wird untersucht für'],
  [/\bgut belegt\b/gi, 'vergleichsweise gut untersucht'],
  [/\bnachweislich\b/gi, 'in Studien beschrieben'],
  [/\bwirkt\b/gi, 'wird diskutiert'],
  [/\bwirksam\b/gi, 'plausibel / untersucht'],
  [/\bverbessert\b/gi, 'war mit Veränderungen verbunden'],
  [/\bsenkt\b/gi, 'war mit niedrigeren Werten verbunden'],
  [/\berh[öo]ht\b/gi, 'war mit höheren Werten verbunden'],
  [/\bsch[üu]tzt\b/gi, 'wird mit Schutzmechanismen in Verbindung gebracht'],
  [/\bverl[äa]ngert\b/gi, 'wird im Zusammenhang mit Alterungsforschung diskutiert'],
  [/\blongevity\b/gi, 'gesundes Altern'],
  [/\banti-?aging\b/gi, 'Alterungsforschung'],
  [/\bherzges[üu]nder\b/gi, 'diterpenärmer / im Herz-Kreislauf-Kontext diskutiert'],
  [/nat[üu]rlich(?:e|es|er)?\s+ozempic/gi, 'wird marketingseitig mit Ozempic verglichen'],
  [/nat[üu]rlich(?:e|es|er)?\s+ibuprofen/gi, 'wird marketingseitig mit Ibuprofen verglichen'],
  [/\bwie\s+ozempic\b/gi, 'mit Ozempic verglichen'],
  [/\bwie\s+ibuprofen\b/gi, 'mit Ibuprofen verglichen'],
  [/\bsicher\b/gi, 'gut untersucht / eher gut verträglich'],
  [/\bperfekt\b/gi, 'praktisch'],
  [/\bideal\b/gi, 'gut geeignet'],
  [/\bwundermittel\b/gi, 'pauschale Lösung'],
  [/\ballheilmittel\b/gi, 'universelle Lösung'],
  [/\bohne nebenwirkungen\b/gi, 'mit anderem Nebenwirkungsprofil'],
  [/\bkeine nebenwirkungen\b/gi, 'nicht frei von möglichen Nebenwirkungen'],
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.git', '.astro'].includes(entry.name)) continue;
      walk(full, out);
    } else if (TEXT_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function parseArgs() {
  const options = {
    json: false,
    paths: [],
    baseline: optionValue(ARGV, '--baseline'),
    updateBaseline: ARGV.includes('--update-baseline'),
    reportOnly: ARGV.includes('--report-only'),
  };
  const valueOptions = new Set(['--root', '--baseline']);

  for (let i = 0; i < ARGV.length; i++) {
    const arg = ARGV[i];
    if (valueOptions.has(arg)) {
      i += 1; // skip the option value
    } else if (arg === '--json') {
      options.json = true;
    } else if (!arg.startsWith('--')) {
      options.paths.push(arg);
    }
  }

  return options;
}

function getTargets(inputPaths) {
  const paths = inputPaths.length ? inputPaths : DEFAULT_GLOBS;
  return paths.flatMap((p) => {
    const full = path.isAbsolute(p) ? p : path.join(root, p);
    if (!fs.existsSync(full)) return [];
    const stat = fs.statSync(full);
    if (stat.isDirectory()) return walk(full, []);
    return TEXT_EXTENSIONS.has(path.extname(full)) ? [full] : [];
  });
}

function lineNumberFromIndex(text, index) {
  return text.slice(0, index).split('\n').length;
}

function getLine(text, lineNumber) {
  return text.split('\n')[lineNumber - 1] ?? '';
}

function getContextWindow(text, lineNumber, radius = 1) {
  const lines = text.split('\n');
  const start = Math.max(0, lineNumber - 1 - radius);
  const end = Math.min(lines.length, lineNumber + radius);
  return lines.slice(start, end).join('\n');
}

function clip(s, max = 180) {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function severityScore(sev) {
  return sev === 'high' ? 2 : sev === 'medium' ? 1 : 0;
}

function isAllowedContext(line, windowText) {
  return ALLOW_CONTEXT_PATTERNS.some((re) => re.test(line) || re.test(windowText));
}

function buildSuggestion(line, matchText) {
  let suggestion = line;
  let changed = false;
  for (const [pattern, replacement] of SUGGESTION_MAP) {
    const before = suggestion;
    suggestion = suggestion.replace(pattern, replacement);
    if (suggestion !== before) changed = true;
  }

  if (!changed) {
    suggestion = line.replace(matchText, `[vorsichtiger formulieren: ${matchText}]`);
  }

  return clip(suggestion.trim(), 220);
}

const options = parseArgs();
const files = getTargets(options.paths);
const findings = [];
const skipped = [];
const negated = [];
const excepted = [];
const usedExceptions = new Set();
let exceptions;
try {
  exceptions = loadExceptions(path.join(root, EXCEPTIONS_FILE));
} catch (error) {
  console.error(`Invalid ${EXCEPTIONS_FILE}: ${error.message}`);
  process.exit(3);
}

for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  const rawLines = raw.split('\n');
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(raw)) !== null) {
        const line = lineNumberFromIndex(raw, match.index);
        const lineText = getLine(raw, line).trim();
        const windowText = getContextWindow(raw, line, 1);

        if (isAllowedContext(lineText, windowText)) {
          skipped.push({
            file: path.relative(root, file),
            line,
            rule: rule.id,
            match: match[0],
          });
          continue;
        }

        // Accurate negative or null results are not claims. Listed separately so reviewers can check the exemption.
        const column = match.index - (raw.lastIndexOf('\n', match.index - 1) + 1);
        if (isNegatedOrNullResult({ lines: rawLines, lineNumber: line, column, match: match[0], rule: rule.id })) {
          negated.push({ file: path.relative(root, file), line, rule: rule.id, match: match[0], excerpt: clip(lineText) });
          continue;
        }

        const sentence = normalizeSentence(sentenceAt(rawLines[line - 1], column));
        const key = exceptionKey({ file: path.relative(root, file).split(path.sep).join('/'), rule: rule.id, match: match[0], sentence });
        if (exceptions.approved.has(key)) {
          usedExceptions.add(key);
          excepted.push({ file: path.relative(root, file), line, rule: rule.id, match: match[0], sentence, approvedBy: exceptions.approved.get(key).approvedBy });
          continue;
        }

        findings.push({
          file: path.relative(root, file),
          line,
          sentence,
          severity: rule.severity,
          rule: rule.id,
          reason: rule.reason,
          match: match[0],
          excerpt: clip(lineText),
          suggestion: buildSuggestion(lineText, match[0]),
        });
      }
    }
  }
}

findings.sort((a, b) => {
  const sev = severityScore(b.severity) - severityScore(a.severity);
  if (sev) return sev;
  return a.file.localeCompare(b.file) || a.line - b.line;
});

const summary = findings.reduce((acc, f) => {
  acc.total += 1;
  acc[f.severity] += 1;
  return acc;
}, { total: 0, high: 0, medium: 0, low: 0 });

function fingerprintOf(f) {
  // Line numbers are excluded on purpose so unrelated edits above a finding do not invalidate the baseline.
  const key = [f.rule, f.file, f.match.toLowerCase(), f.excerpt.replace(/\s+/g, ' ').trim()].join('|');
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

const fingerprinted = findings.map((f) => ({ ...f, fingerprint: fingerprintOf(f) }));
let comparison = null;

// Only a full scan can tell that an approved sentence no longer exists.
const unusedExceptions = options.paths.length
  ? []
  : [...exceptions.approved].filter(([key]) => !usedExceptions.has(key)).map(([, e]) => ({ file: e.file, sentence: e.sentence }));

if (options.baseline) {
  const baselinePath = path.resolve(root, options.baseline);
  if (options.updateBaseline) {
    writeBaseline(baselinePath, {
      tool: 'audit-health-claims',
      note: 'Initial regression baseline of known heuristic findings. These findings are known, NOT approved: they still need human review and rewriting where appropriate. Regenerate with `pnpm audit:health-claims:update-baseline` and review the diff. New findings must be fixed, not added here.',
      counts: { total: summary.total, high: summary.high, medium: summary.medium },
    }, fingerprinted.map((f) => ({
      fingerprint: f.fingerprint, severity: f.severity, rule: f.rule, file: f.file, match: f.match, excerpt: f.excerpt,
    })));
    console.log(`Baseline written: ${options.baseline} (${fingerprinted.length} finding(s))`);
    process.exit(0);
  }
  try {
    comparison = compareToBaseline(fingerprinted, readBaseline(baselinePath).entries);
  } catch (error) {
    console.error(error.message);
    process.exit(3);
  }
}

const blocking = comparison ? comparison.added.filter((f) => f.severity === 'high').length : summary.high;
const exitCode = blocking > 0 && !options.reportOnly ? 2 : 0;

if (options.json) {
  console.log(JSON.stringify({
    scannedFiles: files.length,
    policy: { blocking: 'new-high-only', ruleLanguage: 'de', englishDetection: 'not-implemented' },
    summary,
    baseline: comparison
      ? { file: options.baseline, known: comparison.known, new: comparison.added.length, newHigh: blocking, resolved: comparison.resolved.length }
      : null,
    skippedCount: skipped.length,
    findings: fingerprinted,
    skipped,
    negatedCount: negated.length,
    negated,
    excepted,
    pendingExceptions: exceptions.pending.size,
    unusedExceptions,
  }, null, 2));
  process.exit(exitCode);
}

console.log(`Health-claim wording audit\n`);
console.log(`Scanned files: ${files.length}`);
console.log(`Findings: ${summary.total} (high: ${summary.high}, medium: ${summary.medium})`);
console.log(`Skipped by allowlist/context: ${skipped.length}`);
console.log(`Skipped as negated or null result: ${negated.length} (list: --json)`);
console.log(`Skipped by reviewed exception: ${excepted.length} (awaiting human approval: ${exceptions.pending.size}, unused: ${unusedExceptions.length})`);
for (const e of unusedExceptions) console.log(`  unused exception, remove it: ${e.file}: ${clip(e.sentence, 100)}`);
console.log(POLICY_NOTE);
console.log(LANGUAGE_NOTE);
if (comparison) {
  console.log(`Baseline: ${options.baseline}`);
  console.log(`  known: ${comparison.known}, new: ${comparison.added.length} (high: ${blocking}), resolved: ${comparison.resolved.length}`);
}
console.log('');

const shown = comparison ? comparison.added : fingerprinted;
if (!findings.length) {
  console.log('No suspicious wording found by the heuristic rules.');
  process.exit(0);
}
if (comparison && !shown.length) {
  console.log('No new findings compared with the baseline.');
  if (comparison.resolved.length) {
    console.log(`${comparison.resolved.length} baseline entr${comparison.resolved.length === 1 ? 'y is' : 'ies are'} no longer reported: update the baseline.`);
  }
  process.exit(0);
}

for (const f of shown) {
  console.log(`[${f.severity.toUpperCase()}] ${f.file}:${f.line}`);
  console.log(`  rule:       ${f.rule}`);
  console.log(`  match:      ${f.match}`);
  console.log(`  why:        ${f.reason}`);
  console.log(`  text:       ${f.excerpt}`);
  console.log(`  suggestion: ${f.suggestion}`);
  console.log('');
}

console.log('How to use this output:');
console.log('- High: usually review manually and rewrite conservatively.');
console.log('- Medium: often okay in context, but check whether it reads like a claim on the rendered page.');
console.log('- Suggestions are intentionally weak rewrites, not legal guarantees.');
console.log('- Heuristics catch obvious wording, not legal nuance. Borderline cases still benefit from LLM or legal review.');
if (options.reportOnly) console.log('- Report-only mode: this run does not fail.');

process.exit(exitCode);

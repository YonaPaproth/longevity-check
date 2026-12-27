import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AUDIT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'audit-health-claims.mjs');

/** Runs the real audit on one page and returns the flagged words. */
function flagged(body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-negation-'));
  try {
    const dir = path.join(root, 'src/content/ingredients');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.mdx'), `${body}\n`);
    const r = spawnSync('node', [AUDIT, '--root', root, '--json', '--report-only'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).findings.map((f) => f.match.toLowerCase());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const NOT_FLAGGED = {
  'mood unchanged': 'Die Stimmung änderte sich nicht.',
  'list of unchanged outcomes': 'Stimmung, systolischer Blutdruck und Herzfrequenz blieben unverändert.',
  'certainty, not safety': 'Der Effekt lässt sich daher nicht sicher L-Tyrosin zuordnen.',
  'no significant effect on': 'Es gab keinen signifikanten Effekt auf Cortisol.',
  'not significantly improved': 'Die Gehstrecke wurde gegenüber Placebo nicht signifikant verbessert.',
  'verb with closing negation': 'Urolithin A verlängert die Gehstrecke nicht.',
  'not effective': 'Das Präparat war nicht wirksam.',
  'prevention not shown': 'Eine Vorbeugung von Krankheiten ist nicht belegt.',
  'negated use closing the sentence': 'efsa_notes: "Zugelassen: normaler Blutdruck (3 g/Tag). Die Angaben beschreiben den Erhalt normaler Funktionen, keine Vorbeugung von Krankheiten."',
  'untested question': 'Ob sie besser wirkt, wurde nicht geprüft.',
  'advice against a use': 'Die Autoren raten bis zu größeren Studien von Fisetin als Anti-Aging-Mittel ab.',
  'denied statement': 'Sie sagen nicht, dass Omega-3 Krankheiten verhindert oder die Denkleistung steigert.',
  'bullet under a not-proven heading': '### Nicht belegt\n- Ein längeres Leben\n- Vorbeugung von Krankheiten, Stürzen oder Gebrechlichkeit\n',
};

const STILL_FLAGGED = {
  'plain claim': ['Das Mittel verbessert die Stimmung.', 'verbessert'],
  'not only': ['Das Mittel ist nicht nur wirksam, es ist auch günstig.', 'wirksam'],
  'partial negation': ['Warum Granatapfel nicht bei allen wirkt', 'wirkt'],
  'denied negation': ['Es ist falsch, dass die Stimmung unverändert blieb.', 'stimmung'],
  'untested question followed by a claim': ['Ob es sicher ist, wurde nicht geprüft, aber es senkt den Blutdruck.', 'senkt'],
  'claim beside an open question': ['Es wirkt gut. Ob es sicher ist, ist unklar.', 'wirkt'],
  'whether-or framing': ['Ob jung oder alt: Fisetin wirkt, die Dosis ist unklar.', 'wirkt'],
  'tested question': ['Ob es wirkt, wurde geprüft.', 'wirkt'],
  'advice not against': ['Die Autoren raten nicht von Fisetin als Anti-Aging-Mittel ab.', 'anti-aging'],
  'advice against going without': ['Ärzte raten von einem Alltag ohne Anti-Aging-Mittel ab.', 'anti-aging'],
  'claim before advice against': ['Es lindert Arthrose, Ärzte raten von Schmerzmitteln ab.', 'lindert'],
  'advice in favour': ['Die Autoren raten zu Fisetin als Anti-Aging-Mittel.', 'anti-aging'],
  'neutral treatment timing is not a negation': ['Bei später Behandlung war der Score mit Fisetin besser als mit Placebo.', 'behandlung'],
  'no treatment works better': ['Laut Studien ist keine Behandlung von Arthrose so gut.', 'arthrose'],
  'no prevention without the product': ['Merke, keine Vorbeugung von Krankheiten ohne Omega-3.', 'vorbeugung'],
  'claim before a negated use': ['Es lindert Arthrose, keine Behandlung von Diabetes.', 'lindert'],
  'denied statement with a second negation': ['Das heißt nicht, dass es nicht wirkt.', 'wirkt'],
  'denied statement with a restriction': ['Das bedeutet nicht, dass es Krankheiten nur lindert.', 'krankheiten'],
  'contrast after a denied statement': ['Das bedeutet nicht, dass es Diabetes heilt, aber es senkt den Blutzucker.', 'senkt'],
  'claim before a denied statement': ['Es lindert Arthrose und das heißt nicht, dass andere Mittel schaden.', 'lindert'],
  'affirmed statement': ['Studien zeigen, dass es Krankheiten verhindert.', 'krankheiten'],
  'no doubt': ['Kein Zweifel: Das Mittel war nicht wirksam.', 'wirksam'],
  'claim next to a null result in one sentence': ['Der Blutdruck blieb unverändert, aber das Mittel senkt Stress.', 'senkt'],
  'claim coordinated with a null result': ['Das Mittel verbessert den Schlaf und der Blutdruck änderte sich nicht.', 'verbessert'],
  'mixed topic': ['Weniger Stress, der Blutdruck blieb unverändert.', 'stress'],
  'use for a topic, other outcome null': ['Gegen Depression, das Gewicht blieb unverändert.', 'depression'],
  'null result in the previous sentence': ['Der Blutdruck änderte sich nicht. Das Mittel heilt Diabetes.', 'heilt'],
  'null result on the next line': ['Das Mittel heilt Diabetes.\nDer Blutdruck änderte sich nicht.', 'heilt'],
  'no side effects is still promotional': ['Das Mittel hat keine Nebenwirkungen.', 'keine nebenwirkungen'],
  'drug comparison': ['Es ersetzt Ibuprofen nicht.', 'ersetzt'],
  'claim inside a not-proven bullet': ['### Nicht belegt\n- Vorbeugung von Krankheiten. Es heilt aber Diabetes.\n', 'heilt'],
  'verb claim under a not-proven heading': ['### Nicht belegt\n- Das Mittel heilt Diabetes\n', 'diabetes'],
  'paragraph after the not-proven list': ['### Nicht belegt\n- Ein längeres Leben\n\nVorbeugung von Krankheiten.\n', 'vorbeugung'],
  'bullet under the next heading': ['### Nicht belegt\n- Ein längeres Leben\n\n### Vorteile\n- Vorbeugung von Krankheiten\n', 'vorbeugung'],
};

for (const [name, body] of Object.entries(NOT_FLAGGED)) {
  test(`claims negation: not flagged - ${name}`, () => assert.deepEqual(flagged(body), []));
}
for (const [name, [body, match]] of Object.entries(STILL_FLAGGED)) {
  test(`claims negation: still flagged - ${name}`, () => assert.ok(flagged(body).includes(match), JSON.stringify(flagged(body))));
}

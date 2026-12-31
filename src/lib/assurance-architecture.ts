/**
 * Content of the Evidence Assurance architecture, the single place for what is in use and what is being piloted.
 * Change a status only when the practice has changed. A layer's status is derived from its parts.
 */
export type Status = 'in-use' | 'pilot';
export interface Part { title: string; note?: string; text: string; scope?: string; status: Status; outcomes?: { title: string; text: string }[] }
export interface Layer { id: string; title: string; intro?: string; parts: Part[]; next?: string; feeds?: string[] }

const de: Layer[] = [
  {
    id: 'foundation',
    title: 'Evidenzbasis',
    intro: 'Jede Art von Quelle hat ihren eigenen Prüfumfang.',
    parts: [
      { title: 'Wissenschaftliche Publikationen', text: 'Studien aus PubMed.', scope: 'KI-Prüfung der Studienzusammenfassungen in Erprobung. Dabei halten wir fest, ob Volltext oder nur Abstract vorlag.', status: 'in-use' },
      { title: 'Amtliche Bewertungen', text: 'EFSA und Bundesinstitut für Risikobewertung (BfR).', scope: 'Grundlage für Höchstmengen und zugelassene Angaben. Noch keine systematische KI-Prüfung.', status: 'in-use' },
      { title: 'Studienregister', text: 'ClinicalTrials.gov.', scope: 'Zeigt, welche Studien angemeldet sind. Eine Anmeldung ist kein Ergebnis.', status: 'in-use' },
      { title: 'Herstellerangaben', text: 'Zutaten, Dosierung und Packungsgröße.', scope: 'Nur für Produktdaten, nicht als Beleg für eine Wirkung.', status: 'in-use' },
    ],
  },
  {
    id: 'controls',
    title: 'Strukturierte Evidenz und automatische Kontrollen',
    parts: [
      { title: 'Strukturierte Quelldateien', text: 'Studien, Aussagen und Produktdaten liegen in einheitlichen Dateien. Daraus werden die Seiten erzeugt.', status: 'in-use' },
      { title: 'Feste Prüfregeln bei jeder Änderung', text: 'Software sucht defekte Verweise, neue Abweichungen zwischen Quelldateien und Seiten sowie deutsche Formulierungen, die wie ein unzulässiges Gesundheitsversprechen klingen. Ob eine Studie richtig verstanden wurde, erkennt sie nicht.', status: 'in-use' },
    ],
    next: 'Bisher gehen nur ausgewählte Studienzusammenfassungen durch die Ebenen 3 und 4. Die meisten Inhalte gehen von hier direkt zur Freigabe durch einen Menschen.',
  },
  {
    id: 'review',
    title: 'Unabhängige KI-Prüfung',
    intro: 'Kein Prüfer sieht die Antworten der anderen.',
    parts: [
      { title: 'Vorprüfer\u00a0A', note: 'Parallel zu B', text: 'Vergleicht die Aussage mit dem Text der Studie.', status: 'pilot' },
      { title: 'Vorprüfer\u00a0B', note: 'Parallel zu A', text: 'Macht dieselbe Prüfung mit einem anderen KI-Modell.', status: 'pilot' },
      { title: 'Verpflichtende Hauptprüfung', note: 'Zusätzlich für jede Aussage', text: 'Ein leistungsfähigeres Modell prüft jede Aussage noch einmal: Ist es die richtige Studie? Wer wurde untersucht, was wurde eingenommen, womit verglichen, was gemessen, und was sagen die Zahlen?', status: 'pilot' },
    ],
  },
  {
    id: 'comparison',
    title: 'Vergleich der Ergebnisse',
    intro: 'Übereinstimmung zwischen Modellen ist kein Beweis.',
    parts: [
      { title: 'Einzelne Befunde', text: 'Wer hat welchen Fehler gemeldet, und wer nicht? Ein Modell eines anderen Anbieters prüft jeden gemeldeten Fehler nach.', status: 'pilot' },
      { title: 'Belege', text: 'Die Stelle aus unserem Text steht neben der Stelle aus der Studie.', status: 'pilot' },
      { title: 'Unsicherheiten', text: 'Fehlender Volltext, Zweifel an der Studie und verschiedene Urteile bleiben sichtbar.', status: 'pilot' },
    ],
  },
  {
    id: 'decision',
    title: 'Entscheidung durch einen Menschen',
    parts: [
      {
        title: 'Entscheidung über Prüfbefunde', text: 'Ein Mensch entscheidet, ob ein gemeldeter Fehler wirklich vorliegt.', status: 'pilot',
        outcomes: [
          { title: 'Annehmen', text: 'Der Text bleibt.' },
          { title: 'Korrigieren', text: 'Der Text wird geändert. Zurück zu Ebene 2.' },
          { title: 'Weiter untersuchen', text: 'Es fehlen Belege. Zurück zu Ebene 1.' },
        ],
      },
      { title: 'Freigabe jeder Änderung', text: 'Nichts wird automatisch veröffentlicht. Eine Freigabe bedeutet nicht, dass dieser Mensch jeden Satz mit der Quelle verglichen hat.', status: 'in-use' },
    ],
  },
  {
    id: 'knowledge',
    title: 'Versionierter Wissensstand',
    parts: [
      { title: 'Versionsverlauf', text: 'Jede Änderung wird mit Datum gespeichert. Frühere Fassungen bleiben nachvollziehbar.', status: 'in-use' },
    ],
    feeds: ['Wirkstoff-Dossiers', 'Produktbewertungen', 'Wissensgraph'],
  },
  {
    id: 'feedback',
    title: 'Rückmeldung und erneute Prüfung',
    parts: [
      { title: 'Hinweise von Lesern', text: 'Jeder kann einen Fehler melden.', status: 'in-use' },
      { title: 'Erneute Prüfung nach Korrekturen', text: 'Eine neue Prüfung sucht nach Fehlern, die geblieben oder durch die Korrektur entstanden sind.', status: 'pilot' },
    ],
  },
];

const en: Layer[] = [
  {
    id: 'foundation',
    title: 'Evidence foundation',
    intro: 'Each type of source has its own scope of review.',
    parts: [
      { title: 'Scientific publications', text: 'Studies from PubMed.', scope: 'AI review of study summaries is being piloted. It records whether we had the full text or only the abstract.', status: 'in-use' },
      { title: 'Regulatory assessments', text: 'EFSA and the German Federal Institute for Risk Assessment (BfR).', scope: 'Basis for upper limits and authorised claims. No systematic AI review yet.', status: 'in-use' },
      { title: 'Clinical trial registries', text: 'ClinicalTrials.gov.', scope: 'Shows which trials are registered. A registration is not a result.', status: 'in-use' },
      { title: 'Manufacturer information', text: 'Ingredients, dose and pack size.', scope: 'For product data only, not as proof of an effect.', status: 'in-use' },
    ],
  },
  {
    id: 'controls',
    title: 'Structured evidence and automatic controls',
    parts: [
      { title: 'Structured source files', text: 'Studies, statements and product data are kept in uniform files. The pages are generated from them.', status: 'in-use' },
      { title: 'Fixed rules on every change', text: 'Software looks for broken references, new differences between source files and pages, and German wording that sounds like a forbidden health promise. It cannot tell whether a study was understood correctly.', status: 'in-use' },
    ],
    next: 'So far, only selected study summaries go through layers 3 and 4. Most content goes from here directly to release by a person.',
  },
  {
    id: 'review',
    title: 'Independent AI review',
    intro: 'No reviewer sees the answers of the others.',
    parts: [
      { title: 'Preliminary reviewer\u00a0A', note: 'In parallel with B', text: 'Compares the statement with the text of the study.', status: 'pilot' },
      { title: 'Preliminary reviewer\u00a0B', note: 'In parallel with A', text: 'Does the same check with a different AI model.', status: 'pilot' },
      { title: 'Mandatory frontier review', note: 'In addition, for every statement', text: 'A more capable model reviews every statement again: Is it the right study? Who was studied, what did they take, what was it compared with, what was measured, and what do the numbers say?', status: 'pilot' },
    ],
  },
  {
    id: 'comparison',
    title: 'Comparison of results',
    intro: 'Agreement between models is not proof.',
    parts: [
      { title: 'Individual findings', text: 'Who reported which error, and who did not? A model from another provider then checks each reported error.', status: 'pilot' },
      { title: 'Evidence', text: 'The passage from our text is shown next to the passage from the study.', status: 'pilot' },
      { title: 'Uncertainties', text: 'A missing full text, doubts about the study and different verdicts stay visible.', status: 'pilot' },
    ],
  },
  {
    id: 'decision',
    title: 'Decision by a person',
    parts: [
      {
        title: 'Decision on review findings', text: 'A person decides whether a reported error is real.', status: 'pilot',
        outcomes: [
          { title: 'Accept', text: 'The text stays.' },
          { title: 'Correct', text: 'The text is changed. Back to layer 2.' },
          { title: 'Investigate further', text: 'More evidence is needed. Back to layer 1.' },
        ],
      },
      { title: 'Release of every change', text: 'Nothing is published automatically. A release does not mean that this person compared every sentence with its source.', status: 'in-use' },
    ],
  },
  {
    id: 'knowledge',
    title: 'Version-controlled knowledge',
    parts: [
      { title: 'Version history', text: 'Every change is stored with its date. Earlier versions can be traced.', status: 'in-use' },
    ],
    feeds: ['Ingredient dossiers', 'Product reviews', 'Knowledge graph'],
  },
  {
    id: 'feedback',
    title: 'Feedback and repeat review',
    parts: [
      { title: 'Reports from readers', text: 'Anyone can report a mistake.', status: 'in-use' },
      { title: 'Repeat review after corrections', text: 'A new review looks for errors that remain or that the correction introduced.', status: 'pilot' },
    ],
  },
];

export const LAYERS = { de, en };

export const LABELS = {
  de: {
    status: { 'in-use': 'Im Einsatz', pilot: 'In Erprobung', mixed: 'Teilweise im Einsatz' },
    scope: 'Prüfumfang:',
    feeds: 'Daraus entstehen',
    loop: 'Zurück zu Ebene 2',
    caption: 'Aufbau in sieben Ebenen. Durchgezogene Rahmen zeigen Kontrollen im Einsatz, gestrichelte Rahmen Kontrollen in Erprobung. Nach einer Korrektur geht es zurück zu Ebene 2.',
  },
  en: {
    status: { 'in-use': 'In use', pilot: 'Being piloted', mixed: 'Partly in use' },
    scope: 'Review scope:',
    feeds: 'This feeds',
    loop: 'Back to layer 2',
    caption: 'Architecture in seven layers. Solid outlines show controls in use, dashed outlines show controls being piloted. After a correction, the process returns to layer 2.',
  },
};

export function layerStatus(layer: Layer): Status | 'mixed' {
  const all = new Set(layer.parts.map((part) => part.status));
  return all.size > 1 ? 'mixed' : layer.parts[0].status;
}

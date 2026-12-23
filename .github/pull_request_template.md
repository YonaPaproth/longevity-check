## Zusammenfassung

<!-- Was ändert sich und welche Akzeptanzkriterien erfüllt der PR? -->

## Übergabe

- Issue: Closes #…
- Branch: `agent/<issue>-slug`
- Erlaubte Dateien:
- Tests und Ergebnisse:
  <!-- Exakte Befehle, Fehler sowie ausgelassene Prüfungen mit Grund angeben. -->
- Verbleibende Risiken:
- Nächster Schritt:

## Vor dem Review

- [ ] Diff auf erlaubte Dateien und Secrets geprüft.
- [ ] Keine neuen Befunde in den Baselines (`pnpm validate:kg`, `validate:drift`, `audit:health-claims:baseline`); Baselines nur verkleinert, nie erweitert. Der CI-Job `Baseline guard` ist grün.
- [ ] YAML als Quelle beibehalten und generierte Änderungen geprüft, falls relevant.
- [ ] Menschliches Review angefordert. Produktionsfreigabe bleibt beim Menschen.

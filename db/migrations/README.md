# Neue Migrationen

Seit dem 02.12.2026 steht in jeder neuen SQL-Datei im ersten zusammenhängenden
Block aus `--`-Kommentarzeilen genau eine Rückweg-Zeile:

```sql
-- Zweck der Änderung
-- Umkehrbar: teilweise; Die neue Spalte kann entfallen, gelöschte Inhalte brauchen den Abzug vor der Migration.
```

Erlaubt sind `ja`, `nein` oder `teilweise`, danach ein Semikolon und eine
konkrete Erklärung. Bei `ja` steht dort der ausführbare Rückweg oder sein
versioniertes Skript. Bei `nein` oder `teilweise` stehen dort Datenverlust,
Grenzen und der nötige Abzug. Die Zeile beschreibt den Rückweg; sie führt ihn
nicht aus. Der Wächter prüft das Format, die fachliche Richtigkeit prüft der
Review.

Die Datei in `SCHEMA_FILES` in `src/setup/supabase-schema.ts` eintragen. Der
Test `tests/schema-rollback-guard.test.ts` prüft die Liste und alle neuen
Migrationen. Die Schnellprüfung wählt ihn auch bei neuen, gelöschten oder
rückdatierten SQL-Dateien unter `db/migrations/`.

Die 14 vorhandenen Dateien sind im Test einzeln als Altbestand genannt.
Ihre Inhalte bleiben unverändert. Ein früheres Datum im Namen macht eine
neue Datei nicht zum Altbestand. Nachträgliche Änderungen an bereits
eingespielten Migrationen ersetzen keine neue Migration.

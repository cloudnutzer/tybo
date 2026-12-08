# Aufgezeichnete Audit-Ausgaben

Am 5.12.2026 mit Bun 1.3.10 aufgenommen, jeweils in einem leeren temporären
Projekt ohne Einstellungen oder Zugangsdaten. Die JSON-Dateien enthalten
Exit-Code, unveränderte Standardausgabe und Fehlerausgabe des Befehls
`bun audit --json --no-env-file`.

- `clean`: einzige Abhängigkeit `is-number@7.0.0`, kein Fund.
- `vulnerable`: einzige Abhängigkeit `lodash@4.17.20`, hohe und mittlere Funde.
- `failed`: nur eine package.json, kein Lockfile; Befehl scheitert ohne JSON.

Die zugehörigen Lockfiles wurden mit `bun install --ignore-scripts
--lockfile-only` erzeugt. Die verwundbaren Pakete werden weder installiert
noch ausgeführt. Tests lesen nur diese Dateien. Ausnahmen, spätere Nächte,
kritische Schwere, Netzfehler und Zeitlimits sind ausdrücklich synthetische
Varianten dieser Aufzeichnungen. Es gibt keine Live-Pfade oder privaten Namen.

# Schlanke Claude-Hilfsaufrufe (GR1-06, Issue #937)

## CLI-Prüfung vom 1.12.2026

Im WebUI-Arbeitsordner geprüft: `claude --version` ergibt
`2.1.333 (Claude Code)`. `claude --help` belegt folgende Schalter:

| Schalter | Zweck |
|---|---|
| `--safe-mode` | Schaltet CLAUDE.md, Skills, eigene Plugins, Hooks, MCP und weitere Anpassungen ab; Anmeldung und Modellwahl bleiben. |
| `--strict-mcp-config` | Nur explizit mitgegebene MCP-Server; ohne Liste keine. |
| `--tools ""` | Keine eingebauten Werkzeuge. |
| `--disable-slash-commands` | Keine Skills und Befehle. |
| `--setting-sources ""` | Keine Nutzer-, Projekt- oder lokalen Einstellungen. |
| `--no-session-persistence` | Keine Sitzungsdatei für den Hilfsaufruf. |

Verwaltete Richtlinien und verwaltete Plugin-Hooks können laut Hilfe auch im
Safe Mode gelten. `--bare` wird bewusst nicht verwendet: Laut installierter
Hilfe liest dieser Modus weder OAuth noch Schlüsselbund und würde die
Abo-Anmeldung ausschließen. Die Auto-Memory-Abschaltung entspricht dem
bereits eingesetzten Telefonhörer; ein eigener Kontextnachweis bleibt offen.

Die CLI ersetzt `${NAME}` in `--mcp-config`: Ein künstlicher lokaler
stdio-MCP-Server bekam `env.PROBE_VALUE: "${TYBO_MCP_PROBE}"` und bestätigte
den eingesetzten Wert `issue-937-dummy`. Es wurden nur künstliche Daten
verwendet und keine Kontoeinstellungen geändert. Der Server startete und
beantwortete `initialize` sowie `tools/list`; der anschließende Modellaufruf
scheiterte an der Anmeldung.

## Kontextmessung

Ausgeführt im WebUI-Arbeitsordner, mit ausschließlich `HOME`, `PATH`,
`TMPDIR` und `LANG` aus der vorhandenen Umgebung, ohne API-Schlüssel:

```sh
claude -p 'Antworte ausschließlich mit {"ok":true}.' \
  --model haiku --output-format json \
  --safe-mode --strict-mcp-config --tools "" \
  --disable-slash-commands --setting-sources "" --no-session-persistence
```

Ergebnis mit CLI 2.1.333: Exit 1 nach 0,9 Sekunden,
`Failed to authenticate: OAuth session expired and could not be refreshed`.
`input_tokens`, `cache_creation_input_tokens` und `cache_read_input_tokens`
waren jeweils 0, weil keine Modellanfrage gelang. Das ist **kein Nachweis**
für weniger als 15.000 Tokens. Der Maintainer muss die Messung mit gültiger
Anmeldung wiederholen; dafür ist keine Änderung der Abrechnungsart nötig.
Gezählt wird die Summe dieser drei Felder aus `usage`, nicht nur
`input_tokens`. Ein Transkript entfällt wegen `--no-session-persistence`.

Eine echte Fortsetzung einer Session mit früherem Werkzeugaufruf ließ sich
damit ebenfalls nicht belegen. Destillate mit `resumeSessionId` behalten
deshalb sämtliche bisherigen Startoptionen. Das Tokenziel gilt nur für
Hilfsaufrufe ohne Resume.

Nach dem Einbau erneut mit der tatsächlichen Argumentfolge für JSON geprüft
(Prompt über stdin, dieselbe reduzierte Umgebung):

```sh
printf '%s' 'Antworte ausschließlich mit {"ok":true}.' | \
  claude -p --output-format json --verbose --model haiku \
  --disallowedTools Monitor,ScheduleWakeup,CronCreate \
  --safe-mode --strict-mcp-config --tools "" \
  --disable-slash-commands --setting-sources "" --no-session-persistence
```

Auch dieser Aufruf endete nach 0,9 Sekunden mit Exit 1 und derselben
OAuth-Meldung. Die Summe aus dem `result.usage` der Ereignisliste war
`0 + 0 + 0 = 0`, weiterhin ohne erfolgreiche Modellanfrage und ohne Nachweis
der Token-Grenze. Keine Anmeldung wurde geändert oder erneuert.

## Umsetzung und Prompt-Prüfung

`callAux` setzt den schlanken Modus nur für Claude-Aufrufe ohne Resume.
Vor dem ersten Start werden alle sechs Schalter an `claude --help` geprüft;
parallele Aufrufe teilen die Prüfung. Nicht verfügbare Schalter oder eine
gescheiterte Hilfe ergeben einmal pro Prozess eine Logmeldung und den
bisherigen Aufruf. Ein Abbruch der Prüfung startet kein Modell und erlaubt
beim nächsten Aufruf eine neue Prüfung. Abrechnung, Aux-Modellwahl,
Limit-Umleitung, Ergebnistext und JSON-Parser bleiben bestehen.

Alle acht Zwecke wurden vor dem Abschalten der Werkzeuge durchgesehen:

| Zweck | Vollständige Eingabe für den Hilfsaufruf |
|---|---|
| `judge` | Ziel, letzte Antwort und Bewertungsregeln in `goal-engine.ts`. |
| `distill` ohne Resume | Kern-Entwurf mit vorher geladenen Fakten in `memory/core-choices.ts`; Ausgabe Markdown. |
| `review` | Quelle und bereits geladener Inhalt in `learn.ts`. |
| `threads` | Nutzertext, Antwort und offene Fragen; beim Recheck vorher geladene Nachrichten, Fakten, Ziele und Job-Ergebnisse. |
| `call-summary` | Anrufprotokoll bzw. Zusammenfassung und Protokollende in `call-summary.ts`; Ausgabe Text. |
| `checkin` | Zeitpunkt, Ziele, Beiträge und vorher geladenes Profil in `routines/checkin.ts`. |
| `voice-training` | Kriterien und Protokoll in `voice-agents/training.ts`. |
| `voice-wizard` | Nutzersatz, zulässige Felder und Regeln in `voice-agents/wizard.ts`. |

Keiner dieser Aufrufe verlangt, selbst Dateien oder CLAUDE.md zu lesen.
Das Session-Destillat verweist dagegen ausdrücklich auf MEMORY im bisherigen
Kontext und bleibt deshalb beim Resume. Das Tokenziel beschreibt den Sockel
mit kurzer Prüffrage; umfangreiche übergebene Protokolle kommen hinzu.

Für Chat-Turns setzt `claudeOptionsFor` die eigene Liste aus
`config/claude-chat.json`, Schlüssel `mcpServers`. Die separate Datei hält
die Serverkonfiguration aus der allgemeinen WebUI-Einstellungsantwort heraus.
Sie wird bei jedem Turn neu gelesen und bei gesetzter Liste als eigene Datei
mit 0600 unter `data/` übergeben, ohne Platzhalter aufzulösen. Ungültige
Dateien ergeben vorsichtig eine leere Liste. Die Umgebungsfreigaben stammen
aus derselben Momentaufnahme; alte MCP-Quellen werden dabei nicht gelesen.

Hintergrund-Jobs bleiben unverändert. Die Werkzeug-Bestandsanzeigen und die
Übertragung an Codex/agy verwenden weiterhin die alten Quellen. Die neue
Chat-Liste begrenzt sie nicht. Das Chat-Ziel von 25.000 bis 30.000 Tokens ist
ohne eine passende Liste nicht zu erwarten; die Liste einzurichten bleibt
eine bewusste Betriebsentscheidung nach der Übernahme.

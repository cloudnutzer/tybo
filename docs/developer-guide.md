# Developer Guide

Für alle, die an tybo entwickeln statt es nur zu betreiben: Arbeitsumgebung,
Tests, Konfiguration, Datenbank und Git. Wie die Teile zusammenspielen,
steht in der [Architektur](architecture.md), Betrieb und Störungen in der
[README](../README.md) und unter [Störungen](troubleshooting.md).

## Arbeitsumgebung

- `bun install` im Projektordner. Bun ab der Version aus `package.json`
  (`engines`), dazu für echte Turns die Claude CLI.
- `src/bot.ts` nie starten oder importieren, solange auf demselben Rechner
  ein Bot mit demselben Telegram-Token läuft: zwei Bots stören sich.
- Zum Ausprobieren der WebUI ohne Bot und ohne Telegram:
  `WEB_ENABLED=true WEB_PORT=3199 WEB_PASSWORD=<passwort> bun run web:dev`
  (`scripts/web-dev.ts`). Antworten kommen dort von einer Attrappe, nicht
  von einem Modell. Danach mit `pkill -f scripts/web-dev.ts` beenden.
- Den laufenden Bot startet man nach einer Änderung nicht selbst neu,
  sondern mit `bun run restart:request "Grund"`, sobald die Änderung
  übernommen werden soll.

## Testen

- `bun run check:schnell` prüft Typen und die über Importketten oder Pfadleser
  betroffenen Tests. `--base master` wählt den Basis-Branch; lokale und neue,
  nicht ignorierte Dateien zählen mit. Ohne Treffer oder bei mehr als 40
  Testdateien wird mit Hinweis auf den vollen Check abgebrochen. Nach drei
  Minuten einschließlich Typprüfung endet die Schnellprüfung mit Fehler.
- Gemessene Schnellprüfung vom 22.11.2026, macOS arm64, Bun 1.4.4:
  Änderung an `src/web/demo-voice-sdk.ts`: 48,05 s gesamt, davon 28,48 s
  Typprüfung; Änderung an `src/web/public/theme.js`: 66,84 s gesamt,
  davon 38,15 s Typprüfung. Beide Läufe waren grün.
- `bun run check` führt zuerst `check:quality` (Produktcode, Tests,
  Browser-Typen und Linter), dann alle Testbereiche mit höchstens vier
  gleichzeitigen Prozessen aus (höchstens so viele wie verfügbare Kerne).
  Ablauftests laufen einzeln, PostgreSQL-Nutzer bleiben zusammen. Der Kern
  und die Ablauftests starten zuerst. Der parallele CI-Job `quick` prüft Qualität
  und öffentliche Wächter ohne Datenbank. Nur ein belegter identischer Tree
  eines grünen vollen PR-Laufs lässt den Job `test` beim master-Push als
  `skipped` entfallen; bei Unsicherheit wird voll geprüft.
  Die CI am Pull Request liefert immer den vollen Nachweis;
  er muss vor der Übernahme grün sein. Auswahlregeln und Messweg stehen in
  [CONTRIBUTING.md](../CONTRIBUTING.md#lokal-prüfen-und-ci).
- Einzelne Tests: `bun test --timeout 30000 --preload ./tests/preload-env.ts tests/<datei>.test.ts`,
  dazu `bun run typecheck`. Die Preload-Datei entfernt Betriebsvariablen und
  setzt Testzustand zurück. Beide Prüfungen müssen grün sein.
- Tests liegen in `tests/` und importieren `src/bot.ts` nie. Module nehmen
  ihre Abhängigkeiten (Dateisystem, Uhr, Netz, Motor) als Parameter, damit
  Tests ohne Telegram, ohne Datenbank und ohne Claude CLI auskommen.
- Neue Funktionen bekommen Verhaltens-Tests, die auch die Gegenprobe zeigen
  (was abgelehnt, übersprungen oder nicht gesendet wird).
- Für die Oberfläche gibt es Browser-Durchläufe mit Screenshots, etwa
  `bun run scripts/web-browser-check.ts --screenshots` und
  `bun run scripts/web-handy-check.ts --screenshots`; sie starten ihren
  eigenen Web-Server ohne Bot.
- MCP-Server prüft `bun run test:tools`.

### Typen, Linter und bestehende Ausnahmen

| Befehl | Umfang |
|---|---|
| `bun run typecheck` | Produkt-TypeScript aus `tsconfig.json`; bleibt die Prüfung für Deploy und Schnellprüfung |
| `bun run typecheck:tests` | Strenges TypeScript einschließlich aller Tests, Fixtures und Preload, nach `tsconfig.tests.json` |
| `bun run typecheck:browser` | Kleine Browser-Skripte, JSDoc und Browser-Verträge nach `tsconfig.browser.json` |
| `bun run check:lint` | TypeScript aus `src/`, `scripts/`, `setup/`, `deploy/` sowie die geprüften Browser-Skripte |
| `bun run check:quality` | Alle statischen Prüfungen; Typprüfung und Linter teilen ein TypeScript-Programm |

Der volle Testlauf bleibt Aufgabe der CI. Bei Änderungen an Prüfbefehlen oder
Konfigurationen reicht `check:schnell` nicht: Diese Dateien betreffen alle
Tests und überschreiten dessen Grenze von 40 Dateien. Lokal die betroffenen
Testdateien, `typecheck` und die passende zusätzliche Prüfung ausführen.
Die drei vollen CI-Schritte auf demselben Runner dauerten bei Einführung
11:38, 11:40 und 11:39 Minuten. Median: 11:39 Minuten, gegenüber vorher
11:18 Minuten. Die Mehrzeit von 21 Sekunden bleibt unter der Grenze von
zwei Minuten. Die statische Prüfung brauchte dabei 24,87 bis 25,29 Sekunden.
Lokale Zeiten unter wechselnder Rechnerlast sind dafür kein Ersatz.

ESLint mit typescript-eslint prüft drei Regeln, ohne Formatierung:

- `no-floating-promises` mit `ignoreVoid: false`: ein Promise abwarten,
  zurückgeben oder mit einem Fehlerhandler abschließen. Ein vorangestelltes
  `void` behandelt keinen Fehler. Gewollter Hintergrundstart etwa:
  `void task().catch(() => { console.error("Aufgabe fehlgeschlagen"); });`.
  Der Handler muss den Fehler sinnvoll behandeln, ohne Geheimnisse zu loggen.
- `no-unused-vars`: Variablen und Imports; Parameter und catch-Variablen
  bleiben erlaubt. Bei klassischen Browser-Skripten werden nur lokale
  Variablen geprüft, weil globale Funktionen andere Skripte bedienen können.
- `no-empty`: ein leerer catch-Block braucht einen Kommentar, der erklärt,
  warum der Fehler hier bewusst folgenlos bleibt.

Die Regeln verwenden die vorhandene TypeScript-Typanalyse. Die zusätzlichen
Pakete benötigen keine nativen Plattform-Binaries; auch linux-arm64 erhält
denselben JavaScript-Code. Versionen stehen fest in `package.json` und
`bun.lock`. Der lokale Installationszuwachs bei Einführung betrug rund 24 MiB.
Hintergrund: [Promise-Regel](https://typescript-eslint.io/rules/no-floating-promises/)
und [typbewusste Prüfung](https://typescript-eslint.io/getting-started/typed-linting/).

Alle Tests bleiben strikt. Der vorhandene Altbestand steht in
[`quality-exceptions.json`](../quality-exceptions.json), nach Datei und
TypeScript-Fehlercode beziehungsweise Linter-Regel. Kein ganzer Test wird
aus der Typprüfung entfernt. Die Prüfung verlangt exakte Gleichheit der
Zähler: neue Treffer scheitern, behobene Treffer verlangen das Senken des
Eintrags. Abschaltkommentare (`eslint-disable*`, `@ts-expect-error`,
`@ts-ignore`, `@ts-nocheck`) und ausgenommene Browser-Dateien zählen ebenfalls.
Optionale Ergänzungen unter `scripts/*/quality-exceptions.json` bleiben bei
ihrem jeweiligen Export-Umfang; die öffentliche Datei nennt nur öffentliche
Pfade. Entfernte Dateien brauchen keinen alten Eintrag mehr.

`tests/quality-exceptions.test.ts` prüft die Kommentare und die Obergrenzen je
Kategorie; der statische Lauf gleicht die tatsächlichen Diagnosen und
Browser-Ausnahmen ab. Ohne Git-Verlauf kann ein Test keine Änderung gegenüber
dem vorigen Commit beweisen. Eine Erhöhung der Liste wäre daher eine sichtbare,
im Review abzulehnende Änderung. Der Erstbestand unter `initial` bleibt fest;
die aktuelle Summe muss kleiner sein. Keine neuen pauschalen `as any`-Casts,
kein `@ts-nocheck` und keine abgeschwächten Test-Erwartungen zur Bereinigung.
Absichtlich ungültige Testeingaben bei Bedarf einzeln mit einem begründeten
`@ts-expect-error` kennzeichnen; auch dieser Kommentar zählt als Ausnahme.

Die Browser-Prüfung umfasst zunächst `src/web/public/theme.js`,
`src/web/public/offline.js`, `src/web/public/login.js`, `src/web/public/jobs.js`,
`src/web/public/pipelines.js` und `src/setup/public/setup-code.js`.
Neue Module tragen in der ersten
Zeile `// @ts-check` und JSDoc für Parameter, Zustand und Schnittstellen.
Die bestehenden großen Dateien folgen bei ihrer Zerlegung; sie stehen einzeln
in `tsconfig.browser.json` und in der Ausnahmeliste. Service Worker und
AudioWorklets brauchen eigene Globale und gehören nicht ins Seiten-Programm.
`vendor/` bleibt immer ausgenommen. Browser-Typen enthalten weder Bun noch
Node; `window.TYBO_BRAND` bezieht seinen Vertrag direkt aus `src/brand.ts`.
`moduleDetection: force` trennt die Namensräume der verschiedenen Seiten nur
bei der Prüfung. Es wird kein JavaScript erzeugt und kein Laufzeit-Modul
eingeführt. Gegenproben unter `tests/fixtures/quality/` tragen die Endung .txt, damit
der normale Lauf ihre absichtlichen Fehler nicht als Produktcode behandelt.

## Wo man anfängt

| Vorhaben | Einstieg |
|---|---|
| Neuer Befehl für alle Kanäle | `src/lib/commands/builtin.ts` |
| Eigener Agent ohne Code | [Eigenen Agenten anlegen](erweiterungen.md#eigenen-agenten-anlegen): WebUI oder `config/agents.json` |
| Neuer eingebauter Agent als Beitrag zum Projekt | `src/agents/custom-agent.example.ts`, mit allen Stellen für Registrierung und Tests |
| Neue Datenquelle fürs Briefing | `src/lib/sources/example.ts` |
| Neue Routine | [Routinen](routinen.md#neue-routine-anlegen) |
| Eingebautes Werkzeug | `src/lib/tools/registry.ts` |
| Neuer Motor | `src/lib/engines/types.ts`, `src/lib/engines/index.ts` |
| Oberfläche | `src/web/public/`, verbindlich ist `src/web/DESIGN.md` |

## Konfiguration

Vorrang überall: `config/settings.json` (was die WebUI schreibt) vor `.env`
vor dem Standard im Code (`src/lib/settings.ts`). Die Datei wird beim
nächsten Zugriff neu gelesen, ein Neustart ist dafür nicht nötig. Alle
Variablen der `.env` mit Erklärung stehen in `.env.example`; hier die, die
beim Entwickeln am häufigsten zählen:

| Variable | Standard | Wirkung |
|---|---|---|
| `SESSION_MODE` | aus | `resume` behält eine Session je Gespräch |
| `MEMORY_SEARCH_SCOPE` | `chat` | `own` erweitert die Prompt-Suche auf eigene Chats; nur `.env`, keine WebUI-Einstellung. [Grenzen und Einrichtung](einrichtung.md#frühere-nachrichten-in-eigenen-chats) |
| `SESSION_IDLE_HOURS` | 18 | Verfall einer Session ohne Nachricht |
| `SESSION_MAX_CONTEXT_TOKENS` | 200000 | Letzte Claude-Hauptanfrage einschließlich Cache; darüber vor dem nächsten Turn frische Session mit Verlauf. Ganze Zahl ab 0, `0` aus, fehlend oder ungültig verwendet die Vorgabe; ungültig warnt einmal ohne Wert. Nach Zeitlimit ein Fortsetzungsversuch. [Details](topic-sessions.md#kontextgrenze-und-übergabe-gr1-03) |
| `SESSION_IDLE_DISTILL` | an bei `SESSION_MODE=resume` | `false` schaltet den stündlichen Rückblick ab; bis drei Sessions nacheinander, nach Leerlauf und bis sieben Tage, 08:00 bis vor 22:00 in `USER_TIMEZONE` (sonst UTC) |
| `SESSION_DISTILL_MIN_TURNS` | 6 | Mindestzahl gespeicherter Turns; mit `refutedPathSeen` reichen zwei, ohne Merker gilt die eingestellte Grenze |
| `DISTILL_AUTO_APPLY` | aus | `true` übernimmt Vorschläge ohne Knopf |
| `CLAUDE_EFFORT` | je Modell | Effort für Claude Code |
| `AUX_MODEL_<ZWECK>` | je Zweck | Modell für Nebenaufgaben, Format `claude:`, `openrouter:` oder `ollama:` mit Modellname (`src/lib/aux-model.ts`) |
| `GOAL_MAX_TURNS` | 10 | Turns je `/goal`, danach die Frage „Weiter?“ |
| `AGENT_INVOKE_BUDGET` | 3 | Befragungen anderer Agenten je Antwort |
| `TYBO_PROFILE` | `local` | Betriebsprofil, siehe [Architektur](architecture.md#betriebsprofile) |

Der stille Rückblick startet nur über `startBackground`, nicht über `web:dev`.
Er entnimmt die Session vor dem Modellaufruf ohne eine Gesprächssperre zu
setzen; `isExecutionActive` und Entnahme sind ohne `await` dazwischen.
Zu kurze Sessions bleiben als geprüft gespeichert, alte über sieben Tage
unverändert. Verhalten bei Motorsperre, fehlendem Ziel, Neustart und
`DISTILL_AUTO_APPLY`: [Sessions, F-4](topic-sessions.md#f-4-ablauf-nach-inaktivität).

Topics ordnet `config/topics.json` Agenten zu, Vorlage
`config/topics.example.json`:

```json
{
  "*":              { "3": "research", "4": "content" },
  "-1001234567890": { "988": "research" }
}
```

Außen stehen Chat-IDs oder `"*"` für alle Chats, innen Topic-IDs. Eine
Angabe zum Chat geht vor `"*"`, beide vor der eingebauten Zuordnung in
`src/agents/base.ts`. Änderungen gelten ohne Neustart.

Laufzeitdateien (Sessions, Rückfragen, Fäden, Jobs) liegen unter `data/`,
eigene Einstellungen unter `config/`; beides ist nicht im Repo.
Das gilt auch für die optionale `config/mcp-servers.json`. Vorlagen sind
versioniert (`*.example.*` und `config/voice-agents.example/`). Fehlt die
MCP-Datei, liefert `src/lib/mcp/defaults.ts` den gemeinsamen `firecrawl`-Standard
für Ersatzmodelle und Codex. Eine vorhandene Datei ersetzt ihn vollständig,
auch bei leerer Liste oder Lesefehlern. Die Einrichtung legt sie nicht an.

## Datenbank

- Schema: `db/schema.sql`, Änderungen als neue Datei in `db/migrations/`.
  `tybo setup datenbank` spielt beides ein.
- Edge Functions in `supabase/functions/`: `store-telegram-message`
  (speichern mit Embedding), `search-memory` (semantische Suche) und
  `embed-knowledge`. Sie werden mit `--no-verify-jwt` ausgerollt
  (`supabase/config.toml`); die Prüfung des Schlüssels macht
  `supabase/functions/_shared/auth.ts`, den gemeinsamen Rahmen
  (Preflight, Pflichtfelder, Fehlerantworten)
  `supabase/functions/_shared/handler.ts`. Neue Schlüssel (`sb_…`) schickt
  der Bot nur als `apikey` (`src/lib/supabase-keys.ts`).
- Die Verträge der drei Functions halten `tests/edge-functions.test.ts` fest.
- Embeddings für ältere Fakten trägt
  `bun run scripts/backfill-fact-embeddings.ts` nach; der Lauf lässt sich
  wiederholen.

## Git-Workflow

- **Repo:** github.com/cloudnutzer/tybo (`BRAND.repo` in `src/brand.ts`).
- **Mitwirken:** Repo forken, eigenen Branch anlegen, die lokalen Prüfungen
  aus [CONTRIBUTING.md](../CONTRIBUTING.md) grün laufen lassen und einen Pull
  Request gegen `master` öffnen. Dort stehen auch das Export-Modell und die
  Regeln zur Sprache. Vorlagen für Fehler und Wünsche liegen unter
  `.github/ISSUE_TEMPLATE/`.
- **Sicherheitslücken:** privat melden, wie in
  [SECURITY.md](../SECURITY.md) beschrieben, statt ein öffentliches Issue
  anzulegen.
- **Veröffentlichen:** Das öffentliche Repo bekommt je Version genau einen
  Commit „tybo <version>“ mit Tag `v<version>`. Das Export-Werkzeug prüft
  vorher Pfade, Texte, Geheimnisse (gitleaks mit `.gitleaks.toml`) und
  `bun run check`. Auf `master` wird nicht direkt gepusht; angenommene Beiträge
  aus Pull Requests kommen mit dem nächsten Export. Die Beitragenden werden
  im [CHANGELOG.md](../CHANGELOG.md) genannt; danach wird der öffentliche Pull
  Request geschlossen, nicht als gemergt angezeigt.
- **Updates für Installationen:** Ein zweiter Lauf des Installers holt den
  neuesten Stand und installiert die Pakete neu. ZIP-Downloads, fremde Klone
  und Ordner mit lokalen Änderungen lehnt er ab; dann hilft eine frische
  Installation in einen eigenen Ordner, siehe [Einrichtung](einrichtung.md).

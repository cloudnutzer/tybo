# 0035 Bauordner: Rechte je Aufruf mit `--settings`, Befehle nur in der Sandbox

Datum: 10.12.2026. Status: vorgeschlagen, der Maintainer gibt mit dem Merge
frei. Quellen: Issue #1061, Nachweis am echten Claude Code 2.1.340 und
2.1.341 unter macOS, Test `tests/bauordner.e2e.test.ts`.

Drei Fragen aus #1061 sind nach Empfehlung festgelegt und noch nicht vom
Maintainer bestätigt: Ordner `~/tybo-projekte` (frei wählbar), Pakete
nachladen nur von npm und PyPI (abschaltbar), kein Ausliefern ins Internet.

## Entscheidung

Ein freiwilliger Bauordner, Standard aus. Ist er eingeschaltet, gibt tybo
Claude Code in Antworten im Gespräch die Rechte für genau diesen Ordner mit.
Außerhalb bleibt alles wie ohne Bauordner.

- **Weg der Rechte:** je Aufruf `claude --settings <json>`. tybo schreibt in
  keine Einstellungsdatei von Claude Code (`~/.claude/settings.json`,
  `.claude/settings*.json`). Claude Code legt Verbote aus allen Quellen
  zusammen; ein Verbot des Nutzers gilt also auch im Bauordner.
- **Dateiwerkzeuge:** `Read(//<ordner>/**)` und `Edit(//<ordner>/**)` in
  `permissions.allow`. Steht der Pfad in der `.env` über einen Symlink, kommt
  dieselbe Regel für beide Schreibweisen.
- **Befehle, Betriebsart `sandbox`:** die Sandbox von Claude Code mit
  `autoAllowBashIfSandboxed`, `allowUnsandboxedCommands: false` (kein zweiter
  Versuch ohne Sandbox) und `failIfUnavailable: true` (startet sie nicht,
  läuft kein Befehl). Schreiben nur im Bauordner; der Projektordner und, bei
  einem verlinkten Git-Arbeitsbaum, das gemeinsame `.git` sind ausdrücklich
  gesperrt. Lesen gesperrt für Home, `/Users`, `/Volumes` (unter Linux die
  vorhandenen Ordner mit Nutzerdaten) und den Projektordner; frei sind nur
  der Bauordner, `data/bauordner/` und bekannte Werkzeug-Ordner im Home
  (`~/.bun`, `~/.nvm`, `~/.cargo/bin` …). Variablen, die nach Geheimnis
  aussehen, und die der Claude-Anmeldung sind für Befehle unsichtbar
  (`sandbox.credentials.envVars`, Modus `deny`). Das Werkzeug Read darf
  `.env`, `.env.*`, Google-Tokens, `data/backups/` und ElevenLabs-Dateien
  des Projekts nicht lesen.
- **Netz aus Befehlen:** `strictAllowlist` mit `registry.npmjs.org`,
  `pypi.org` und `files.pythonhosted.org`, wenn „Pakete nachladen“ an ist
  (Vorschlag), sonst eine leere Liste.
- **Eigenes HOME für Befehle:** `<bauordner>/.tybo/home`, gesetzt über die
  Datei aus `CLAUDE_ENV_FILE` (`data/bauordner/umgebung.sh`), die Claude
  Code vor jedem Bash-Befehl einliest. Sie liegt im Projektordner, den
  Befehle nur an dieser Stelle lesen und nirgends schreiben dürfen. Ohne
  eigenes HOME scheitern git und npm am gesperrten Home.
- **Betriebsart `own`:** Hat der Nutzer in den Claude-Einstellungen selbst
  Befehle erlaubt (`Bash` oder `Bash(...)`, ein offener `defaultMode`, eigene
  Sandbox-Einstellungen) oder ist eine dieser Dateien unlesbar, gibt tybo
  nur die Regeln für die Dateiwerkzeuge mit. Die Sandbox gälte für alle
  Befehle der Session und nähme ihm Git in anderen Ordnern, Deploys und
  `bun run notify`.
- **Betriebsart `files`:** keine geprüfte Sandbox (Linux ohne ausdrücklichen
  Wunsch, Windows, `sandbox-exec` fehlt, Sonderzeichen in Home- oder
  Projektpfad) oder `TYBO_BAUORDNER_BEFEHLE=aus`. Nur die Dateiwerkzeuge;
  eine Webseite aus HTML, CSS und JavaScript entsteht auch so.
- **Kein `--add-dir`, kein `--permission-mode`.** Der Arbeitsordner bleibt
  der Projektordner (Sessions je Topic, `CLAUDE.md`, Notizen hängen daran).
- **Datei zurück in den Chat:** Der Agent schreibt `[DATEI: <absoluter
  Pfad>]`. tybo nimmt den Tag vor dem Speichern aus der Antwort, prüft den
  echten Pfad (im Bauordner, nicht in `.tybo`, gewöhnliche Datei, bis 50 MB,
  höchstens fünf je Antwort), kopiert über einen geöffneten Dateizeiger und
  schickt die Kopie über die Outbox. Der Subprozess braucht dafür weder
  Befehl noch Netz noch Zugriff auf den Projektordner.
- **Wo der Bauordner gilt:** nur, wo der Aufrufer die Dateien zustellt:
  Antworten im Gespräch (Telegram, WebUI, Terminal), `/goal`, Antworten auf
  Rückfragen. Nicht für Hilfsaufrufe, befragte Agenten, `/board`,
  Denkaufträge, Job-Berichte, Agenten mit eigener Werkzeugliste,
  Hintergrund-Jobs und Routinen. Die Freigabe muss ausdrücklich kommen
  (`EngineRequest.buildFolder`), nicht das Verbot.
- **Prompt:** ein Abschnitt `## BAUORDNER`, nur bei gültigem Ordner: Pfad,
  je Vorhaben ein Unterordner, was geht, was nicht, der Tag für Dateien.
- **Einrichtung:** Schritt `bauordner` in `tybo setup` und der
  Browser-Einrichtung. Einschalten und Pfad nur dort; die WebUI zeigt den
  Stand, die Schlüssel-Seite sperrt `TYBO_BAUORDNER*`. Der Schritt legt
  `<ordner>/.tybo` an; ohne diesen Unterordner gilt ein Pfad aus der `.env`
  nicht. Der Ordner muss neu oder leer sein.
- **Pfadprüfung:** nie `/` oder eine Ebene darunter, nie das Home oder ein
  Ordner darüber, nie der Projektordner (oder `GO_PROJECT_ROOT`), ein Ordner
  darin oder darüber, nie ein versteckter Ordner oder `Library` im Home, nie
  Sonderzeichen. Symlinks zählen mit Ziel und Schreibweise; ein Symlink ohne
  Ziel wird abgelehnt. macOS und Windows vergleichen ohne Groß- und
  Kleinschreibung.
- **Anzeige:** `tybo pruefen` (Abschnitt „Rechte“) und der Status der WebUI
  nennen Pfad, Rechte, Sandbox und Netzstufe; ein anderer Standard-Motor als
  Claude Code ergibt einen Hinweis.

## Warum

Der Nachweis (`claude -p` in Wegwerf-Ordnern, neuer Nutzer mit
`--setting-sources ""`) hat gezeigt:

- Die Standardform der Sandbox gibt den Arbeitsordner zum Schreiben frei und
  lässt Befehle das Home und die `.env` lesen. Erst der enge Zuschnitt mit
  `denyWrite`/`denyRead` für Projektordner und Home hält (Schreiben, Löschen,
  harte Links, Klone, Symlinks nach außen, Lesen von `.env` und `~/.ssh`).
- `allowUnsandboxedCommands: false` verhindert den zweiten Versuch mit
  `dangerouslyDisableSandbox`; `failIfUnavailable` beendet den Lauf, wenn die
  Sandbox nicht starten kann.
- `--resume` funktioniert in beide Richtungen: Sessions von vor dem
  Einschalten laufen mit den Schaltern weiter.
- Eigene Datei-Freigaben des Nutzers (`Edit`, `Read`,
  `additionalDirectories`) öffnen die Sandbox für Befehle nicht.
- Mit Sandbox verlöre eine Installation mit `Bash(*)` Schreibrechte und Netz
  außerhalb; ohne Sandbox, nur mit den Dateiregeln, bleibt dort alles.
- Ohne `sandbox.credentials.envVars` sehen Befehle die Geheimnisse aus der
  Umgebung des Subprozesses, mit der Sperre nicht.

## Verworfen

- **`--add-dir <bauordner>`:** Claude Code lädt dann Skills aus
  `<bauordner>/.claude/skills/`. Ein fremdes Paketskript, das dort schreiben
  darf, könnte die nächste Session beeinflussen (Skills mit `allowed-tools`).
- **`--permission-mode acceptEdits` oder `bypassPermissions`:** öffnet das
  Schreiben im ganzen Arbeitsordner, also im Projektordner von tybo.
- **Eigene `.claude/settings.json` im Bauordner:** Claude Code liest sie nur
  im Arbeitsordner; der bleibt der Projektordner. Und tybo soll nicht in
  Einstellungsdateien schreiben.
- **Bauordner als Arbeitsordner:** Sessions je Topic, `CLAUDE.md` und die
  Notizen der CLI hängen am Projektordner.
- **Sandbox auch bei eigenen Freigaben:** nähme Nutzern wie dem Maintainer
  Git in anderen Ordnern, Deploys und `bun run notify`.
- **`bun run notify` aus der Sandbox:** bräuchte Netz und Schreibrechte in
  `data/` des Projektordners.
- **Temp-Ordner der Sandbox verlegen (`CLAUDE_CODE_TMPDIR`):** Die Sandbox
  bleibt bei `/tmp/claude-<uid>` und scheitert dann am eigenen Arbeitsordner.
- **Breitere Paketquellen (GitHub, eigene Registries):** jede erlaubte
  Domain ist ein Ausgang; `github.com` warnt die Doku von Claude Code
  ausdrücklich.

## Grenzen und Restrisiken

- **Nur macOS am echten Programm geprüft.** Unter Linux gibt es Befehle nur
  mit `TYBO_BAUORDNER_BEFEHLE=sandbox` (bubblewrap und socat nötig), unter
  Windows nie. Dateiwerkzeuge gelten überall.
- **Paketquellen sind ein Ausgang.** `registry.npmjs.org` nimmt auch
  Veröffentlichungen an. Ein manipuliertes Modell könnte, was es kennt oder
  mit Read lesen darf, mit einem fremden Zugangstoken als Paket
  veröffentlichen. Fremde Paketskripte allein sehen weder Projektordner noch
  Home. Wer das nicht will, schaltet „Pakete nachladen“ aus.
- **Gemeinsamer Temp-Ordner:** Befehle dürfen `/tmp/claude-<uid>` lesen und
  beschreiben, wie andere Claude-Sitzungen desselben Nutzers.
- **Die Grenze ist die Sandbox der CLI.** Ändert eine neue Version ihre
  Vorgaben, kann sich die Grenze verschieben. `TYBO_BAUORDNER_E2E=1` prüft
  sie am echten Programm.
- **Read außerhalb:** Das Werkzeug Read darf im Arbeitsordner lesen wie
  ohne Bauordner (Vorgabe der CLI). Im Sandbox-Betrieb sind die
  Geheimnis-Dateien des Projekts zusätzlich gesperrt, weil dort Befehle mit
  Netz dazukommen; in den Betriebsarten `own` und `files` bleibt Read, wie
  es ohne Bauordner ist.
- **Andere Motoren:** Codex, OpenCode und agy bekommen in V1 nichts; der
  Prüfbericht nennt das.

## Offen (eigene Issues)

- #1063 Hintergrund-Jobs arbeiten bei Bauaufträgen im Bauordner
- #1064 Ausliefern ins Internet mit eigener Freigabe
- #1065 Kapitel auf der Webseite
- #1066 Bauordner für Codex, OpenCode und agy
- #1067 Sandbox unter Linux am echten Claude Code prüfen
- #1068 Schalten aus der WebUI, ohne Schreibrechte übers Netz zu öffnen

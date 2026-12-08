# MCP pro agy-Lauf (M15-10)

MCP steht für Model Context Protocol, die Anbindung fremder Werkzeuge.
Stand 1.12.2026: Bestandsanzeige, Setup und Oberfläche sind bis M15-17
gebaut. Der Standardadapter ist angeschlossen. Beide Anmeldearten sind seit
1.12.2026 freigegeben ([Abnahme](agy-abnahme.md)); die Laufdetails unten gelten
für beide.

`createDefaultAgyAdapter` verbindet `prepareAgyStart` und `createAgyStream` in
der Standard-Laufzeit. Ohne `rt.adapter` liefert `runAgy` weiterhin
`AGY_START_BLOCKED`; eine fehlende Freigabe hat eine eigene Meldung. Beide
Integrationsskripte verwenden denselben Adapter mit ausdrücklich begrenzter
Probelauf-Freigabe. Anmeldung und Werkzeugfreigabe sind voneinander unabhängig.
Der [Abnahmebericht](agy-abnahme.md) nennt bestandene Verträge und offene Nachweise.

## Quellen und Freigaben

Die Brücke nutzt dieselben Quellen, ihre Rangfolge und Claude-Freigaben wie
Codex: tybos `config/mcp-servers.json`, `MCP_CONFIG_PATH`, Projektbereich in
`~/.claude.json`, `.mcp.json`, globale Claude-Server. Ein früher abgelehnter
Eintrag sperrt spätere gleichen Namens. Ein Eintrag aus `.mcp.json` braucht
die Zustimmung für dieses Projekt. Abschaltungen von Claude gelten weiter.
Plugins, Konto-Konnektoren und Hooks werden nicht importiert.

Eigene Einstellungen stehen in `engine.agy.mcp`: `enabled` und `skip`.
Codex-Einstellungen gelten nicht für agy. `public` gibt es hier nicht:
Alle entfernten Einträge, auch öffentliche HTTP-Server, fehlen mit
`http_unproven`. Sichere speicherlose Header-Übergabe und ein ausgeschlossener
OAuth-Browserflow sind noch nicht belegt. Ein fehlendes oder nicht
ausführbares Programm fehlt mit `command_missing`. Unbekannte lokale
Optionen werden abgelehnt, damit keine Einschränkung still verloren geht.

Native Namen kommen aus `~/.gemini/config/mcp_config.json` und den
`mcp_config.json`-Dateien in `.agents` im Arbeitsordner und seinen Eltern.
Die dokumentierten Aliasordner `.agent`, `_agents` und `_agent` zählen mit.
Vorsorglich reserviert tybo auch Namen oberhalb der Repository-Grenze, wo
agy selbst laut Discovery-Doku nicht mehr sucht. Native Einträge gehen bei
Kollision vor, selbst wenn sie deaktiviert sind. Ist eine native Datei
unlesbar oder ungültig, entfällt die ganze Brücke mit
`agy_config_unreadable`. Gelesen werden keine agy-Anmeldetokens.

## Laufdatei und Starter

Jeder Lauf, auch ein Resume, erhält über `mkdtemp` unter dem temporären
Ordner des Nutzers einen neuen Ordner mit Rechten 0700, sofern MCP oder
zusätzliche Skills mitgegeben werden. Darin liegen bei Bedarf
`.agents/mcp_config.json` mit Rechten 0600 und die Skill-Verweise aus M15-12.
Ein einziges `--add-dir` ergänzt den
Arbeitsbereich; `cwd` bleibt das Projekt. Der Zusatzordner gehört nicht zur
Sessionbindung. Die Brücke schreibt keine globale Datei und ruft kein
`agy mcp add` auf.

Die Konfiguration nennt `process.execPath` und den absoluten Pfad von
`agy-mcp-starter.ts`, mit `--no-env-file`. Kein `bun run`, keine Suche des
Starters über PATH. Der Starter erhält Server- und Variablennamen sowie den
geprüften absoluten Serverbefehl und dessen geheimnisfreie Argumente.
Umgebungswerte stehen weder in Argumenten noch in der Konfiguration.

Werte reisen ausschließlich über `TYBO_AGY_MCP_<Servername als Hex>_<Name>`.
Die eindeutige Kodierung trennt auch `a-b`, `a_b` und `A_b`. Das ganze Präfix
ist für eingelesene Umgebungen reserviert. Die Reihenfolge beim Start ist:
gefilterte Basis, MCP-Plan mit zweiter Prüfung, zuletzt `withAgyAuth`.
Modellschlüssel, alternative Anmeldungen und agy-Variablen dürfen auch unter
anderem Namen oder als Referenz nicht aus einem Werkzeugplan stammen.

Der Starter baut die Kindumgebung aus PATH, HOME, LANG und TMPDIR sowie
genau den freigegebenen Variablen dieses Servers neu auf. Er übernimmt
keinen Modellschlüssel, kein `AGY_*`, keine allgemeine Freigabeliste und
keine Werte anderer Server. Er bleibt in seiner Prozessgruppe und leitet
SIGINT/SIGTERM an sein Kind weiter. Erst die nachweislich leere Gruppe
erlaubt `AgyLaunch.cleanup`; ohne Endnachweis bleiben die Laufdateien liegen.
Es gibt keine pauschale Bereinigung alter Ordner.

## Grenzen und Nachweise

Die Brücke ist ausschließlich für „Voller Zugriff“ vorgesehen. Sie sagt
keine Sandbox für MCP-Prozesse zu. Ein Werkzeug kann weiterhin selbst
Dateien lesen; die Umgebungsgrenze verhindert automatische Vererbung und
ersetzt keine Dateisystemrechte. Das Modell kann seine Laufkonfiguration
lesen oder verändern. Dort liegen keine Geheimnisse; eine Änderung bleibt
auf diesen Lauf begrenzt, kann dort aber weitere Prozesse auslösen.

Der MCP-Plan enthält angenommene, native und ausgelassene Einträge mit
Gründen. `tool-parity` übernimmt den MCP-Bestand und dessen Lesbarkeit.
M15-11 ergänzt Regelquellen, mögliche Regelkonflikte und den Status der
maskierten, begrenzten Notizen im Bestand. Die vollständige Anzeige über
`/motor werkzeuge` und Lückenvergleich sind seit M15-13 gebaut. Den lesenden
Skill-Bestand und seine Grenzen liefert M15-12 (unten).
`defaultMcpReader` bleibt für agy leer:
Werkzeugwerte sind keine allgemeine Umgebungsfreigabe.

Automatisierte Tests verwenden ein synthetisches HOME, ersetzte Leser,
erfundene Geheimnisse und echte lokale Kindprozesse. Sie prüfen parallele
Turns, Resume mit neuem Ordner, Gruppenabbruch, Freigaben, Sentinel-Werte
im Kindprozess und unveränderte globale Dateinamen und SHA-256-Hashes.

`bun --no-env-file scripts/agy-mcp-integration.ts --live` ist die gesonderte
kostenpflichtige Probe mit agy 1.5.18 unter macOS. Sie benötigt einen bereits
in der Prozessumgebung bereitgestellten `GEMINI_API_KEY`, liest keine
Anmeldetokens und wechselt nie ins Konto. Sie führt drei synthetische Turns
unter `/tmp` aus: Echo, Resume mit erneutem Echo und Stop eines wartenden
MCP-Werkzeugs. Sie prüft die tatsächlichen Prozessgruppen, Cleanup und die
Hashes der beiden dokumentierten echten globalen Konfigurationen. Das
Testbudget liegt bei 0,50 USD je Turn und 2 USD insgesamt; ein Abbruch
behält seine Reservierung. Die Probe gehört nicht zu `bun run check`.

Vor einer produktiven Startfreigabe muss diese echte Probe bestehen.
Insbesondere darf ein von agy in eine eigene Gruppe ausgelagerter
MCP-Prozess nicht als durch `signalTree` erfasst gelten. Ohne Nachweis
bleibt die Startfreigabe gesperrt; der Adapter müsste solche
Prozesse ausschließen oder eigens verfolgen.

## Skills (M15-12)

`prepareAgyStart` prüft neben MCP auch die Skills frisch für `request.cwd`.
Der Bestand liest ausschließlich die ersten 8 KiB einer `SKILL.md` und
dokumentierte Konfigurationsdateien. Er startet kein Programm, liest keine
Anmeldetokens und führt weder Skripte noch Modellproben aus.

Native Suchorte sind die vier Ordnernamen `.agents`, `.agent`, `_agents`
und `_agent`, jeweils mit `skills/`, von cwd bis einschließlich der nächsten
Repository-Wurzel. Ohne Repository zählt nur cwd. Hinzu kommen
`~/.gemini/antigravity-cli/skills`, `~/.gemini/skills` und
`~/.gemini/config/skills`. Der normale Scan geht eine Ebene tief.
`skills.json` in diesen Projektordnern und unter `~/.gemini/config` ergänzt
`entries`, `include_only`, `exclude` und `inherits`. Ausdrücklich genannte
verschachtelte Skills zählen mit. `personal_customization_dir` aus der
Projektdatei `.gemini/config.json` wird einschließlich `{user}` ausgewertet.
Die relativen Pfade folgen der
[Discovery-Dokumentation](https://antigravity.google/docs/customization-discovery/).

Der Vorrang ist CLI-Home, persönlicher Projektordner, Workspace, globale
Konfiguration, gemeinsame Claude-Projektquelle, gemeinsame Claude-Home-Quelle.
Ein Konflikt wird ohne Groß-/Kleinschreibung über den Namen im Kopf geprüft;
ohne Namen gilt der Ordnername. Verschiedene Inhalte gleichen Namens werden
vorsichtig als Konflikt gemeldet, auch wenn agy selbst einen Vorrang kennt.
Es entsteht kein zusätzlicher Link. Ausschlüsse gelten auch für die Brücke;
die beiden CLI-Home-Orte sind laut Discovery davon ausgenommen.
Unlesbare, zyklische oder unbekannt aufgebaute Manifeste ergeben `unknown`:
keine Verfügbarkeitszusage und keine temporären Links. Inhalte, Beschreibungen
und absolute Pfade gelangen nicht in `inventory()`.

Gemeinsame Quellen sind `<root>/.claude/skills` und `~/.claude/skills`.
Vorhandene native Links auf denselben realen Skill werden bevorzugt. Der
agy-Pfad schreibt und löscht niemals in `<root>/.agents` und übernimmt
keinen Besitz aus `data/codex-skill-links.json`. Die Codex-Ablage bleibt
unberührt. Liegt cwd außerhalb dieses Repository, sind dessen Codex-Links
für agy nicht nativ. Schaltet man `engine.codex.skills` aus, entfernt der
nächste Codex-Abgleich seine Links; die nächste agy-Prüfung erkennt das neu.

Zusätzliche Links liegen ausschließlich im vorhandenen privaten MCP-Laufordner
unter `.agents/skills/<name>`, auch ohne freigegebenen MCP-Server. Es entstehen
keine Hooks, Regeln oder Manifeste. Parallele Turns und Resume erhalten eigene
Ordner. Aufgeräumt wird erst nach bestätigtem Ende der Prozessgruppe; ohne
Endnachweis bleiben die Laufdateien erhalten. Fremde Projektdateien, Symlinks
und Codex-Ablagen werden auch beim Cleanup nicht angefasst.

`inventory().skills` ergänzt für agy `status` und `reason`:

| Status | Bedeutung |
| --- | --- |
| `found` (gefunden) | Quelle gefunden, noch kein Lauf-Link; bei `config_unreadable` ist die Einbindung unklar. |
| `bound` (eingebunden) | Nativ sichtbar oder im vorbereiteten Lauf verlinkt; Version oder Plattform nicht durch die Probe gedeckt. |
| `verified` (geprüft) | Gültiger Kopf mit Beschreibung, eindeutiger Name, Einbindung und mit agy 1.5.18 unter macOS belegter Lademechanismus. |
| `not_transferable` (nicht übertragbar) | Beispielsweise Konflikt, Ausschluss, fehlendes Ziel, ungültiger Kopf oder Plugin; der Grund steht separat dabei. |

„Geprüft“ ist kein Test des einzelnen Skill-Inhalts und keine Sandboxzusage.
Native Skills können im Bestand geprüft erscheinen, temporäre erst nach
erfolgreicher Vorbereitung in `AgyLaunch.skills`. Die Versionsangabe kommt
nur aus der bereits durchgeführten, noch frischen Versionsprüfung. Ohne sie
und bei jeder anderen Version gilt höchstens „eingebunden“. Ein Bestandsabruf
startet dafür kein `agy --version`.

`skillLimits` nennt Plugins und kontoabhängige Verbindungen als eigene,
separat freizugebende Fähigkeiten; Claude-Hooks werden nicht übertragen.
Claude-Plugins werden nur anhand von `installed_plugins.json` und
`enabledPlugins` gelesen. Ihre Skills bleiben auch aktiviert nicht übertragbar;
deaktivierte tragen `plugin_disabled`. Plugin-Skills heißen `<plugin>:<skill>`
und kollidieren nicht mit einfachen Skill-Namen. agy-Plugins bleiben unter
der festen Plugin-Grenze, ohne `agy plugin list` oder Installation. Ein
Plugin-Skill wird auch durch einen gemeinsamen Symlink nicht freigegeben.
Codex- und OpenCode-Antworten behalten ihren bisherigen Vertrag. `gaps("agy")`
liefert seit M15-13 die Lücken mit Gründen; die Anzeige unterscheidet
Werkzeugbestand und Startbereitschaft.

### Gesonderte Live-Probe

`bun --no-env-file scripts/agy-skills-integration.ts --live` benötigt einen
bereits in der Prozessumgebung gesetzten `GEMINI_API_KEY`. Sie verwendet nur
`apiKey`, 0,50 USD je Turn, 1 USD insgesamt und 45 Sekunden je Turn, ohne
Wiederholungen. Ohne `--live` startet nichts. Ein abweichendes Binary kann
über `TYBO_AGY_PATH` angegeben werden; es wird ausschließlich in einen
privaten, gegen Änderung geschützten Testordner kopiert. Eine andere Version
wird abgelehnt, die globale Installation wird nicht geändert.

Zwei getrennte Modellläufe nutzen denselben Standardadapter: ein temporäres
Git-Repository mit `.agents/skills`, dann ein anderes Repository mit
Zusatzordner und Symlink auf eine gemeinsame Quelle außerhalb des Workspace.
Ein zufälliger, nur im Skill-Inhalt enthaltener Marker muss exakt in der
Antwort stehen. Der Aufruf nutzt `--input-format stream-json` mit einer
einzelnen Nutzernachricht über stdin. Ein leerer `-p`-Aufruf mit bloßem
Text auf stdin wurde von 1.5.18 als leerer Prompt abgelehnt. Der Standardadapter
nutzt deshalb gerahmte Eingabe; `runAgy` übernimmt die Rahmung zentral. Das
Skript reicht nur den Prompt ein. Ein eigener Text-stdin-Adapter ist nicht belegt.

Vorher/nachher werden Dateibestand und SHA-256-Hashes unter dem echten
`~/.gemini` verglichen, ohne Links nach außen zu verfolgen. Erkennbare
Anmeldedateien würden ausschließlich über Metadaten verglichen, damit die
Regel gegen das Lesen von Tokens weiter gilt. Die Probe meldet diese Anzahl.
Der eigentliche Lauf hat ein leeres temporäres HOME. Der Nachweis vom
29.11.2026 mit 1.5.18 bestätigte beide Mechanismen, exakte Marker,
Gruppenende und Cleanup; der echte Baum blieb unverändert und enthielt
keine nur per Metadaten verglichenen Anmeldedateien.

Die Probe gehört nicht zu `bun run check`. Skills mit Skripten laufen im
Adapter unter „Voller Zugriff“. Eine Nachricht mit
`/<skill>` am Anfang kann agy selbst in einen Skill-Aufruf verwandeln;
tybo setzt bisher kein `disableSlashCommands`. Die produktive Startfreigabe
erfolgte am 1.12.2026 (M15-20); die Oberfläche ist mit M15-17 gebaut.

Die Umstellung beider Skripte auf den Standardadapter ist mit Tests geprüft,
aber noch keine erneute Live-Probe. Ein kostenpflichtiger Lauf braucht einen
ausdrücklichen Auftrag und wird vom Maintainer außerhalb des Bots ausgeführt.
Die bestehenden historischen Ergebnisse ersetzen diese Freigabebedingung nicht.

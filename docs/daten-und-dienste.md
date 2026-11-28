# Daten und Dienste

Stand der Wege in tybo: 22.11.2026.

Zum Antworten erhält das gewählte Modell deine Nachricht und den passenden
Kontext: etwa Gedächtnis, Verlauf, gelesene Dateien und Werkzeugergebnisse.
Weitere Dienste kommen für Suche, Sprache, Nachrichten und Fernzugang dazu.
Welche davon genutzt werden, hängt von deiner Einrichtung ab. Auch ein
Ersatzmotor kann den Gesprächsverlauf erhalten.

Diese Liste beschreibt die Wege im Code. Sie ist kein Bericht über deine
Installation: Neben `.env` zählen `config/settings.json`, die Anmeldungen
der Motoren, eigene Werkzeuge und die Einstellungen der Supabase Edge
Functions. Einstellungen aus der WebUI gehen den entsprechenden `.env`-Werten
vor. Änderungen an `.env` greifen im laufenden Dienst erst nach dessen
Neustart; bereits übertragene Inhalte werden dadurch nicht gelöscht.

**Lokal gespeichertes Gedächtnis bedeutet nicht, dass kein Inhalt den Rechner
verlässt.** Auch „Nur offline“ (`FALLBACK_OFFLINE_ONLY=true` beziehungsweise
`fallback.offlineOnly`) betrifft die Ersatzmodell-Kette, nicht sämtliche
Motoren, Werkzeuge, Embeddings oder Sprache.

„Geprüft“ bei einem Link nennt das Abrufdatum der Anbieterseite. Sitz,
Verarbeitungsorte und Speicherfristen sind hier ausdrücklich nicht geprüft;
aus einem Anbieter-Link folgt keine Zusage dazu. Die Ablagen und Löschregeln
von tybo stehen getrennt unter [Was liegt wo, wie lange](aufbewahrung.md).
Anleitung zum Einrichten und Umstellen: [Einrichtung](einrichtung.md) und
[Erweiterungen](erweiterungen.md).

## Anthropic: Claude Code und API

- **Inhalte:** Nachrichten, passendes Gedächtnis, Verlauf und Werkzeugergebnisse;
  gelesene Dateien und Bilder können Teil des Modellauftrags werden.
  Nebenaufgaben erhalten ihren jeweiligen Textausschnitt. Die direkte
  Bildbeschreibung sendet Bild, Begleittext und gegebenenfalls letzten Kontext.
  Sprach-Brücke und Telefonhörer senden Text aus dem Gespräch und Kontext.
- **Wann:** Bei jedem Aufruf über Claude Code oder den Motor `api`, bei
  entsprechend gewählten Nebenmodellen und Sprachmodellen sowie bei der
  direkten Bildbeschreibung. Claude Code kann auch als Ersatzmotor oder
  zweite Ersatzmodell-Stufe einspringen. Routinen und Jobs haben eigene Aufrufe.
- **Abschalten:** Claude und `api` aus Motorwahl und Ersatzmotoren nehmen;
  Nebenmodelle (`aux.*`, `AUX_MODEL_*`) und Telefonhörer (`speech.call.model`)
  getrennt umstellen. „Nur offline“ schaltet die Claude-CLI-Stufe der
  Ersatzmodell-Kette ab. `ANTHROPIC_API_KEY` und `VOICE_ANTHROPIC_API_KEY`
  entfernen, Claude-Aufträge und Claude-Routinen nicht mehr ausführen.
  Offene Fäden lassen sich mit `threads.enabled=false` beziehungsweise
  `THREADS=off` abschalten; das stoppt nur diese Nebenaufgabe.
  Entfernen des API-Schlüssels beendet keine Abo-Anmeldung. `CLAUDE_AUTH`
  wählt nur zwischen `subscription` und `apiKey`, es schaltet nichts ab.
- **Anbieter und Bedingungen:** Anthropic, getrennt nach
  [persönlichem Claude-Abo](https://www.anthropic.com/legal/consumer-terms)
  (geprüft 22.11.2026) und
  [API-Zugang und kommerziellen Angeboten](https://www.anthropic.com/legal/commercial-terms)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## OpenAI: Codex

- **Inhalte:** Nachrichten, Gedächtnis und Verlauf im Prompt; je Auftrag auch
  gelesene Dateien, Bilder, Projektnotizen und Werkzeugergebnisse.
- **Wann:** Wenn Codex als Motor gewählt ist, als Ersatzmotor einspringt oder
  ein Job ausdrücklich auf Codex läuft. Die ChatGPT-Anmeldung kommt aus
  `codex login`, unabhängig von `OPENAI_API_KEY` im Schlüssel-Katalog.
- **Abschalten:** Codex aus Standard, Agentenwahl, Gesprächswahl und
  `engine.backups` entfernen und keine Codex-Jobs starten. `TYBO_ENGINE`
  allein überschreibt die WebUI-Einstellungen nicht. Auch eigene
  Motor-Konfigurationen und Anmeldungen berücksichtigen.
- **Anbieter und Bedingungen:** OpenAI,
  [ChatGPT-Bedingungen für Europa](https://openai.com/policies/eu-terms-of-use/)
  (geprüft 22.11.2026), bei entsprechenden Konten
  [Geschäfts- und API-Bedingungen](https://openai.com/policies/services-agreement/)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## OpenAI: Embeddings

- **Inhalte:** Texte für die Bedeutungssuche: Nachrichten und deren Abschnitte,
  Fakten, Wissen, Bildbeschreibungen und Suchanfragen. Daraus entstehen
  Zahlenreihen, die zusammen mit den Daten in Supabase liegen.
- **Wann:** Bei eingerichteter semantischer Suche mit `EMBEDDING_PROVIDER=openai`
  und `OPENAI_API_KEY`; ohne Anbieterwahl ist OpenAI der Standard. Aufrufe
  entstehen sowohl im Bot als auch in den Supabase Edge Functions. Im zweiten
  Fall geht Text von Supabase aus an OpenAI. Einrichtung und Prüfungen können
  außerdem Probetexte senden.
- **Abschalten:** Für reine Textsuche den Zugang sowohl in der Bot-Umgebung
  als auch in den Geheimnissen der Edge Functions entfernen. Für lokale
  Embeddings `EMBEDDING_PROVIDER=ollama` mit lokalem Ziel einrichten.
  Ein Anbieterwechsel braucht den Abgleich und gegebenenfalls die
  Neuberechnung über `tybo setup suche`, siehe [Einrichtung](einrichtung.md).
  Nur die `.env` zu ändern schaltet die Functions nicht um.
- **Anbieter und Bedingungen:** OpenAI,
  [API-Bedingungen](https://openai.com/policies/services-agreement/)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Google: Gemini

- **Inhalte:** Embedding-Texte wie bei OpenAI, Sprachaufnahmen zur Erkennung
  und Antworttexte zur Sprachausgabe. Werden Gemini-Modelle über einen
  anderen Motor oder OpenRouter gewählt, kommt dessen Modellkontext dazu.
- **Wann:** Embeddings mit `EMBEDDING_PROVIDER=gemini` und `GEMINI_API_KEY`,
  auch aus Supabase Edge Functions. Sprache bei fester Gemini-Wahl oder
  wenn die automatische Sprachkette bis Gemini gelangt.
- **Abschalten:** `GEMINI_API_KEY` in Bot und gegebenenfalls Edge Functions
  entfernen; Embeddings auf einen anderen Anbieter umstellen. Hören und
  Sprechen fest lokal wählen (`SPEECH_STT`, `SPEECH_TTS` beziehungsweise
  `speech.stt`, `speech.tts`). `auto` ist keine Zusage für lokale Sprache.
  Eine Gemini-Wahl in anderen Motoren getrennt entfernen.
- **Anbieter und Bedingungen:** Google,
  [Gemini-API-Bedingungen](https://ai.google.dev/gemini-api/terms)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Google: Kalender und Gmail

- **Inhalte:** Anmeldung und Token-Erneuerung bei Google; Abfragen nach
  Terminen und ungelesenen Mails. Der Kalender liefert Titel und Zeiten,
  Gmail für das Briefing Absender und Betreff. Diese Ergebnisse können im
  Briefing an dessen Modell und über den gewählten Nachrichtenkanal gehen.
- **Wann:** Nur mit eingerichtetem Google-Zugang (`GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`), bei Einrichtung und beim
  Abruf der Quellen, etwa im Morgenbriefing. Diese Quellen lesen nur.
- **Abschalten:** Die drei Google-Zugangswerte entfernen; die erteilte
  Freigabe lässt sich zusätzlich im Google-Konto widerrufen. Selbst
  eingerichtete Gmail- oder Kalender-Konnektoren getrennt entfernen.
- **Anbieter und Bedingungen:** Google,
  [Nutzungsbedingungen](https://policies.google.com/terms)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Supabase

- **Inhalte:** Gesprächsnachrichten, Fakten und Ziele, Wissen, Suchvektoren,
  Aufgaben, Anruftranskripte und Metadaten; Bilder und Dateien im
  Asset-Speicher. Gespeichert wird im Projekt aus `SUPABASE_URL`, in der
  Cloud oder auf dem selbst gewählten Rechner. Für die Suche können die
  Edge Functions Texte an OpenAI, Gemini oder das Ollama-Ziel weitersenden.
- **Wann:** Während des Betriebs mit `SUPABASE_URL` und
  `SUPABASE_SERVICE_ROLE_KEY`. `SUPABASE_ANON_KEY` gehört ebenfalls zur
  Einrichtung; `SUPABASE_ACCESS_TOKEN` dient der Verwaltung über die CLI.
  Der Assistent spricht für Cloud-Projekte auch die Management-API an.
- **Abschalten:** Für lokale Speicherung Supabase auf dem eigenen Rechner
  einrichten oder `SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` entfernen.
  Ohne Datenbank nutzt tybo seine lokalen Ablagen; das ist kein Rückumzug
  vorhandener Cloud-Daten. Verwaltungszugänge entfernen und die
  Embedding-Wege gesondert prüfen. Bestände und Grenzen:
  [Aufbewahrung](aufbewahrung.md).
- **Anbieter und Bedingungen:** Supabase,
  [Nutzungsbedingungen](https://supabase.com/terms)
  (geprüft 22.11.2026); bei eigener Infrastruktur zusätzlich deren Betreiber,
  nicht geprüft. Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Telegram

- **Inhalte:** Nachrichten, Antworten, Sprachdateien, Bilder und sonstige
  Anhänge sowie Meldungen und Rückfragen mit Chat- und Topic-Kennungen.
  Telegram-Gespräche werden auch beim Schreiben aus WebUI oder Terminal
  nach Telegram gespiegelt. Reine Web-Gespräche haben diesen Spiegel nicht.
- **Wann:** Bei eingerichtetem Telegram-Kanal und dessen Nutzung; auch bei
  Hintergrundmeldungen an Telegram. Eigene Agentenbots nutzen denselben Dienst.
- **Abschalten:** `TELEGRAM_BOT_TOKEN` und die Agentenbot-Tokens
  `TELEGRAM_BOT_TOKEN_<KENNUNG>` entfernen und Telegram-Versand in eigenen
  Skripten beenden. Die WebUI kann allein betrieben werden.
  `TELEGRAM_USER_ID` ist eine lokale Zugangsprüfung, kein eigener Dienst.
- **Anbieter und Bedingungen:** Telegram,
  [Nutzungsbedingungen](https://telegram.org/tos)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## OpenRouter, Kimi K3 und Fireworks

- **Inhalte:** Je Aufruf Nachrichten, Gedächtnis, Verlauf, Werkzeugergebnisse
  oder Bilder an OpenRouter und den ausführenden Modellanbieter. Die News-Quelle
  sendet einen festen Rechercheauftrag. Nebenmodelle und Telefonhörer
  schicken den für ihre Aufgabe zusammengestellten Text.
- **Wann:** Mit `OPENROUTER_API_KEY` in der Ersatzmodell-Kette; daneben bei
  gewählten OpenRouter-Nebenmodellen, `NEWS_PROVIDER=openrouter`,
  Telefonhörer und beim Ausweichweg der Bildbeschreibung. OpenCode kann
  OpenRouter über seine eigene Anmeldung nutzen. Kimi K3 ist die erste
  Ersatzmodell-Stufe, standardmäßig `moonshotai/kimi-k3`, bevorzugt über
  Fireworks. Der Code erlaubt OpenRouter ausdrücklich andere Unteranbieter.
- **Abschalten:** `fallback.k3=false` oder, ohne vorrangige Einstellung,
  `FALLBACK_K3=false` schaltet nur Kimi K3 ab. „Nur offline“ überspringt die
  Cloud-Stufen dieser Ersatzkette. Für die übrigen Wege
  `OPENROUTER_API_KEY` entfernen, `aux.*`, `speech.call.model` und
  `NEWS_PROVIDER` umstellen sowie die OpenCode-Anmeldung berücksichtigen.
  Eine eigene Modellauswahl kann Kimi K3 weiterhin an anderer Stelle aufrufen.
- **Anbieter und Bedingungen:**
  [OpenRouter](https://openrouter.ai/terms) (geprüft 22.11.2026),
  [Fireworks](https://fireworks.ai/terms-of-service) (nicht geprüft).
  Modellkennung und bevorzugter Unteranbieter stammen aus tybos Code;
  Bedingungen weiterer Unteranbieter: nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Ollama

- **Inhalte:** Nachrichten und Kontext für lokale Modellaufrufe, bei der
  Bedeutungssuche die Embedding-Texte. Chat-Ersatzmodelle, Nebenmodelle und
  Telefonhörer sprechen im Code `localhost:11434` an. Für Embeddings kann
  `OLLAMA_URL` auch auf einen fremden Rechner zeigen; dann geht der Text dorthin.
- **Wann:** Als letzte Ersatzmodell-Stufe oder bei ausdrücklicher Wahl für
  Nebenmodelle, Telefonhörer und `EMBEDDING_PROVIDER=ollama`. Nur mit einem
  tatsächlich lokalen Modell und Ziel bleibt dessen Verarbeitung lokal;
  eine lokale Adresse allein belegt das nicht für die Konfiguration von Ollama.
- **Abschalten:** Ollama nicht als Nebenmodell, Sprachmodell oder
  Embedding-Anbieter wählen und den Ollama-Dienst beenden, wenn auch die
  letzte Ersatzstufe nicht antworten soll. `OLLAMA_URL` steuert nur den
  Embedding-Weg, nicht die festen localhost-Adressen der Chat-Wege.
- **Anbieter und Bedingungen:**
  [Ollama](https://ollama.com/terms) (geprüft 22.11.2026); Bedingungen des
  gewählten Modells oder eines fremden Servers: nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## OpenCode und models.dev

- **Inhalte:** Nachrichten, Kontext, gelesene Dateien und Werkzeugergebnisse
  gehen über OpenCode an den dort angemeldeten Modellanbieter. Die Modellliste
  wird über `opencode models` abgefragt; models.dev ist eine zusätzliche
  Quelle für Modell- und Anbieterinformationen, keine feste Wahl des Chat-Anbieters.
- **Wann:** Bei gewähltem OpenCode-Motor, beim Einspringen als Ersatzmotor
  und beim Abrufen seiner Modellliste. Seine Anmeldung ist unabhängig vom
  Schlüssel-Katalog; zusätzlich freigegebene Anbieter-Variablen können gelten.
- **Abschalten:** OpenCode aus Motorwahl und `engine.backups` entfernen und
  seine Modellliste nicht abrufen. Eigene Anmeldung, Konfiguration und
  `TYBO_SUBPROCESS_ENV_ALLOW` berücksichtigen. tybo hat keinen eigenen
  Schalter nur für models.dev.
- **Anbieter und Bedingungen:**
  [OpenCode](https://opencode.ai/legal/terms-of-service) (geprüft 22.11.2026);
  Bedingungen von models.dev und des tatsächlich gewählten Modellanbieters:
  nicht geprüft. Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## ElevenLabs

- **Inhalte:** Aufnahmen zur Spracherkennung, Texte zum Vorlesen und Ton bei
  Sprachgesprächen. Sprachagenten erhalten je Einrichtung Anweisungen,
  Themenwissen und Kontext; Anrufaufträge enthalten Rufnummer, Begrüßung
  und Gesprächsvariablen. Der Nachlauf holt Gesprächstranskripte zurück.
- **Wann:** Mit `ELEVENLABS_API_KEY`: bei gewählter oder automatisch erreichter
  Cloud-Sprache, bei Sprachagenten und Anrufen. `ELEVENLABS_VOICE_ID` wählt
  die Stimme; `ELEVENLABS_AGENT_ID` und `ELEVENLABS_PHONE_NUMBER_ID` den
  Anrufweg. `ELEVENLABS_WEBHOOK_SECRET` prüft eingehende Webhooks lokal.
  Der Telefonhörer nutzt ElevenLabs nur bei entsprechender eigener Auswahl.
- **Abschalten:** Hören und Sprechen fest lokal wählen (`SPEECH_STT`,
  `SPEECH_TTS`, vorrangig `speech.stt` und `speech.tts`); im Telefonhörer
  zusätzlich `speech.call.stt` und `speech.call.tts` umstellen.
  `ELEVENLABS_API_KEY` entfernen, Anrufe und Sprachagenten beenden. Für
  eingehende Anrufe auch die Telefonnummer beim Anbieter vom Agenten lösen;
  ein entfernter lokaler Schlüssel beendet keine bereits eingerichtete Nummer.
- **Anbieter und Bedingungen:** ElevenLabs,
  [Bedingungen für Europa](https://elevenlabs.io/terms-of-use-eu)
  (geprüft 22.11.2026). Ein beim Anbieter gewähltes Sprachmodell kann einen
  weiteren Anbieter einbeziehen; dessen Bedingungen: nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Twilio als Telefonweg

- **Inhalte:** Rufnummern und Sprachverkehr bei Telefonaten über eine bei
  ElevenLabs eingerichtete Twilio-Nummer.
- **Wann:** Telefonanrufe laufen über ElevenLabs;
  `ELEVENLABS_PHONE_PROVIDER` ist ohne Wert `twilio`.
- **Abschalten:** Telefonanrufe über die ElevenLabs-Einrichtung abschalten
  oder ausdrücklich auf einen eingerichteten SIP-Anschluss umstellen.
  Für eingehende Anrufe auch die Telefonnummer beim Anbieter vom Agenten lösen.
- **Anbieter und Bedingungen:**
  [Twilio](https://www.twilio.com/en-us/legal/tos) (geprüft 22.11.2026).
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Eigener SIP-Anbieter

- **Inhalte:** Rufnummern und Sprachverkehr über den selbst eingerichteten
  Telefonanbieter und gegebenenfalls die eigene SIP-Vermittlung. ElevenLabs
  bleibt Teil dieses Telefonwegs.
- **Wann:** Nur mit eingerichteter SIP-Nummer, etwa bei
  `ELEVENLABS_PHONE_PROVIDER=sip_trunk`, oder einer entsprechenden
  eingehenden Nummer eines Sprachagenten.
- **Abschalten:** Anrufweg und Nummernzuordnung beim Anbieter beenden.
  Die lokale Zustandsprüfung (`SIP_VERMITTLUNG_SSH`) auszuschalten trennt
  keine Telefonverbindung.
- **Anbieter und Bedingungen:** Vom selbst gewählten Anschluss und
  Serverbetreiber abhängig, nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## xAI

- **Inhalte:** Ein fester Auftrag zur Suche nach aktuellen KI-Nachrichten
  mit Web- und X-Suche. Die eingebaute News-Quelle sendet dabei keinen
  persönlichen Gesprächsverlauf.
- **Wann:** Beim Nachrichtenabruf für das Morgenbriefing mit `XAI_API_KEY`
  und `NEWS_PROVIDER=xai`; ohne Anbieterwahl ist xAI der Standard dieser Quelle.
- **Abschalten:** `XAI_API_KEY` entfernen oder `NEWS_PROVIDER` auf einen
  anderen eingerichteten Anbieter stellen. Eigene xAI-Modellwahlen in
  OpenCode oder OpenRouter sind davon unabhängig.
- **Anbieter und Bedingungen:** xAI-API,
  [Bedingungen für API und Unternehmen](https://x.ai/legal/terms-of-service-enterprise)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Notion

- **Inhalte:** Datenbankkennung und Abfrage nach fälligen, unerledigten
  Aufgaben an Notion. Aufgabentitel, Fälligkeiten und Links kommen zurück
  und können im Briefing an dessen Modell und Nachrichtenkanal gehen.
- **Wann:** Bei Quellenabruf mit `NOTION_TOKEN` und `NOTION_DATABASE_ID`,
  etwa im Morgenbriefing.
- **Abschalten:** `NOTION_TOKEN` oder `NOTION_DATABASE_ID` entfernen;
  gegebenenfalls die Integration in Notion widerrufen. Eigene Konnektoren
  bleiben ein getrennter Zugang.
- **Anbieter und Bedingungen:**
  [Notion](https://www.notion.com/terms) (nicht geprüft).
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Firecrawl

- **Inhalte:** Webseitenadressen, Suchbegriffe und Aufträge zum Lesen oder
  Durchsuchen von Webseiten; deren Ergebnisse gehen zurück an das Modell.
- **Wann:** Bei Werkzeugaufrufen mit `FIRECRAWL_API_KEY`. Neben dem
  REST-Werkzeug ist Firecrawl der mitgelieferte MCP-Standard für
  Ersatzmodelle und die Werkzeugübergabe an Codex; dessen Verbindung kann
  schon beim Laden der Werkzeuge entstehen.
- **Abschalten:** `FIRECRAWL_API_KEY` entfernen, auch aus alten
  MCP-Einträgen in `~/.claude.json`. Eigene MCP-Konfigurationen prüfen;
  eine eigene `config/mcp-servers.json` ersetzt den mitgelieferten Standard.
  Die leere Serverliste `{"servers": {}}` enthält keinen Firecrawl-Standard.
- **Anbieter und Bedingungen:**
  [Firecrawl](https://www.firecrawl.dev/terms-of-service) (geprüft 22.11.2026).
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Apify

- **Inhalte:** Kennung eines Scrapers (Actor) und dessen Eingaben, zum
  Beispiel Suchbegriffe oder Zieladressen. Die Ergebnisse werden vom
  erzeugten Dataset gelesen und an das Modell zurückgegeben.
- **Wann:** Bei einem Apify-Werkzeugaufruf mit `APIFY_API_KEY`.
- **Abschalten:** `APIFY_API_KEY` entfernen, auch aus einer alten
  MCP-Schlüsselquelle. Bereits gestartete Actors beim Anbieter getrennt
  beenden; ein Zeitlimit des Werkzeugs stoppt den Actor nicht.
- **Anbieter und Bedingungen:**
  [Apify](https://docs.apify.com/legal/general-terms-and-conditions)
  (geprüft 22.11.2026); zusätzliche Bedingungen des gewählten Actors:
  nicht geprüft. Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Cloudflare: Deploy-Werkzeuge

- **Inhalte:** Konto- und Projektnamen für Statusabfragen. Das eingebaute
  Werkzeug liest nur Pages-Projekte und Deployments. Bei Veröffentlichungen
  über zusätzlich genutzte Werkzeuge oder CLI gehen die ausgewählten
  Dateien und Konfigurationen an Cloudflare.
- **Wann:** Bei entsprechendem Werkzeugauftrag mit `CLOUDFLARE_API_TOKEN`
  und `CLOUDFLARE_ACCOUNT_ID`; diese Werte richten keinen Tunnel ein.
- **Abschalten:** Beide Werte entfernen, auch aus alten MCP-Schlüsselquellen;
  eigene CLI-Anmeldungen und Deploy-Aufträge getrennt beenden.
- **Anbieter und Bedingungen:**
  [Cloudflare](https://www.cloudflare.com/terms/) (geprüft 22.11.2026).
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Cloudflare: Tunnel und Access

- **Inhalte:** Beim Zugriff über den eingerichteten Tunnel läuft der
  Web-Verkehr durch diesen Zugang: Anmeldung, Chat, Anhänge und je Nutzung
  Sprache. Access ist eine vorgeschaltete Anmeldung; tybo prüft deren
  Nachweis und ruft dazu die öffentlichen Zertifikate des Access-Teams ab.
- **Wann:** Nur beim eingerichteten Fernzugang über Cloudflare mit
  `WEB_PUBLIC_ORIGIN`, `WEB_ACCESS_TEAM`, `WEB_ACCESS_AUD` und laufendem Tunnel.
- **Abschalten:** Den Tunnel und seine Weiterleitung beenden, dann den
  Fernzugang umstellen. Nicht nur die Access-Schutzwerte löschen.
  `CLOUDFLARE_API_TOKEN` aus den Deploy-Werkzeugen ist kein Tunnel-Abschalter.
  Anleitung: [Fernzugang](webui/fernzugang.md).
- **Anbieter und Bedingungen:**
  [Cloudflare](https://www.cloudflare.com/terms/) (geprüft 22.11.2026).
  Einsicht des Anbieters in Inhalte sowie Sitz, Verarbeitungsorte und
  Speicherfristen: nicht geprüft.

## Tailscale

- **Inhalte:** Web-Verkehr zwischen deinen Geräten und der WebUI über den
  eingerichteten Tailscale-Zugang, einschließlich Chat, Anhängen und Sprache
  bei deren Nutzung. Im Hybrid-Betrieb kann auch die Verbindung zwischen
  eigenen tybo-Rechnern diesen Weg nutzen.
- **Wann:** Nur nach Einrichtung von Tailscale und `tailscale serve` oder
  einer eigenen Hybrid-Verbindung. tybo merkt sich die Web-Adresse in
  `WEB_PUBLIC_ORIGIN`.
- **Abschalten:** Die Serve-Weiterleitung beziehungsweise die eingerichtete
  Tailscale-Verbindung beenden und den Zugang umstellen. Nur
  `WEB_PUBLIC_ORIGIN` zu löschen beendet Tailscale nicht.
  Anleitung: [Fernzugang](webui/fernzugang.md).
- **Anbieter und Bedingungen:**
  [Tailscale](https://tailscale.com/terms) (geprüft 22.11.2026).
  Welche Verbindungsdaten der Anbieter verarbeitet sowie Sitz,
  Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Push-Dienste der Browser

- **Inhalte:** tybo verschlüsselt die Nutzlast vor dem Versand mit
  `aes128gcm`. Sie enthält Gesprächskennung, Titel und Meldung, bei
  eingeschalteter Vorschau auch einen Textausschnitt oder Dateinamen.
  Die Push-Zieladresse, der öffentliche VAPID-Schlüssel und der Kontakt aus
  `WEB_PUSH_SUBJECT` gehören zur Zustellung. `WEB_PUSH_PRIVATE_KEY` bleibt
  zum Signieren lokal.
- **Wann:** Nach Aktivierung von Benachrichtigungen je Gerät, für gewählte
  Kategorien und Testmeldungen. Sichtbar offene Gespräche werden bei
  normalen Ereignissen ausgelassen. Der Code erlaubt Push-Ziele von Apple,
  Google, Mozilla und Microsoft; das Browser-Abo bestimmt den Dienst.
- **Abschalten:** Benachrichtigungen für dieses Gerät ausschalten oder das
  Gerät in der Push-Geräteliste entfernen; für alle Geräte jedes Abo
  entfernen. Löschen von `WEB_PUSH_PUBLIC_KEY` und `WEB_PUSH_PRIVATE_KEY`
  allein genügt nicht, denn fehlende Schlüssel erzeugt tybo neu.
- **Anbieter und Bedingungen:** Je Browser Apple, Google, Mozilla oder
  Microsoft. Die konkret geltenden Push-Bedingungen: nicht geprüft.
  [Firefox-Datenschutzhinweise](https://www.mozilla.org/en-US/privacy/firefox/)
  (geprüft 22.11.2026),
  [Microsoft-Dienstbedingungen](https://www.microsoft.com/en-us/servicesagreement)
  (geprüft 22.11.2026),
  [Google-Bedingungen](https://policies.google.com/terms) (geprüft 22.11.2026),
  [Apple-Vertragsübersicht](https://www.apple.com/legal/) (geprüft 22.11.2026).
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Browser-Stimme

- **Inhalte:** Vorlesetext an die Sprachfunktion des Browsers und die
  ausgewählte Systemstimme. Ob diese Stimme extern verarbeitet, ist im
  tybo-Code nicht festgelegt.
- **Wann:** Bei `speech.tts=browser` oder `auto` im Sprechmodus sowie beim
  Browser-Rückfall des Telefonhörers. Das ist unabhängig von Cloud-Schlüsseln.
- **Abschalten:** Vorlesen beenden oder eine eingerichtete lokale
  Server-Stimme wählen. Im Telefonhörer kann die Browser-Stimme auch als
  Rückfall sprechen; wer sie dort ausschließen will, beendet das Gespräch.
- **Anbieter und Bedingungen:** Vom Browser, Betriebssystem und der
  gewählten Stimme abhängig, nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## GitHub: Repositories und Werkzeuge

- **Inhalte:** Je Auftrag Repository-Namen, Suchanfragen, Quelltexte,
  Dateien, Issues und Kommentare über eingerichtete Werkzeuge oder Skripte.
- **Wann:** `GITHUB_TOKEN` ermöglicht den eingerichteten Zugriff, etwa auf
  private Repositories. CLI-Anmeldungen und MCP-Server können eigene
  Zugänge besitzen. Es gibt keinen allgemeinen Chat-Upload nach GitHub.
- **Abschalten:** `GITHUB_TOKEN` entfernen und eigene GitHub-Anmeldungen,
  MCP-Zugänge und Skripte getrennt abschalten.
- **Anbieter und Bedingungen:**
  [GitHub](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)
  (geprüft 22.11.2026). Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## GitHub: Updates und Sprach-Downloads

- **Inhalte:** Release- und Download-Anfragen, etwa nach der neuesten
  Bun-Version sowie Parakeet-Modell und Laufzeit. Diese Aufrufe enthalten
  keine Gesprächsnachrichten oder Sprachaufnahmen.
- **Wann:** Bei Software-Prüfung und Updates sowie beim Einrichten lokaler
  Sprache; auch ohne `GITHUB_TOKEN`. Die freiwillige Routine
  `software-update` ruft außerdem die Updater von Claude Code, Codex und
  Homebrew auf; diese bestimmen ihre eigenen Download-Quellen.
- **Abschalten:** Die Update-Routine unter Routinen pausieren und Updates
  beziehungsweise Sprach-Downloads nicht ausführen. Entfernen von
  `GITHUB_TOKEN` schaltet öffentliche Release-Abfragen nicht ab.
- **Anbieter und Bedingungen:**
  [GitHub](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)
  (geprüft 22.11.2026); weitere Quellen der Updater: nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Hugging Face

- **Inhalte:** Anfragen nach Modell- und Stimmdateien für lokale Sprache,
  etwa Pocket TTS, Piper und Qwen3-TTS. Für freizugebende Klon-Gewichte kann
  ein Hugging-Face-Token im Download-Prozess nötig sein. Diese Downloads
  laden keine eigene Sprachaufnahme hoch.
- **Wann:** Beim Einrichten beziehungsweise Nachladen der gewählten lokalen
  Sprachmodelle. Der Token für die Klon-Einrichtung gilt nur für diesen Lauf.
- **Abschalten:** Den betreffenden Modell-Download nicht ausführen. Fertig
  eingerichtete lokale Sprachmodelle benötigen diesen Einrichtungsdownload
  nicht bei jeder Äußerung.
- **Anbieter und Bedingungen:**
  [Hugging Face](https://huggingface.co/terms-of-service) (geprüft 22.11.2026);
  zusätzliche Bedingungen der einzelnen Modelle: nicht geprüft.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## PyTorch und weitere Paketquellen

- **Inhalte:** Anfragen nach Softwarepaketen und Versionsinformationen.
  Die lokale Spracheinrichtung ruft Python-Paketinstallation auf; unter
  Linux nutzt Pocket TTS zusätzlich den CPU-Paketindex von PyTorch.
  Diese Installationsaufrufe übergeben keine Gesprächsinhalte.
- **Wann:** Beim Einrichten der lokalen Sprachlaufzeiten. Allgemeine
  Installation und Updates rufen außerdem Paketmanager auf, etwa Bun,
  Python/pip und Homebrew. Deren Konfiguration bestimmt weitere Quellen.
- **Abschalten:** Die betreffenden Installationen und Updates nicht ausführen,
  automatische Update-Routinen pausieren. Es gibt keinen gemeinsamen
  tybo-Schlüssel für diese Download-Dienste.
- **Anbieter und Bedingungen:** PyTorch,
  [Bedingungen der Linux Foundation](https://www.linuxfoundation.org/legal/terms)
  (geprüft 22.11.2026); weitere Paketquellen und deren Bedingungen:
  nicht geprüft. Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

## Eigene MCP-Server und Konnektoren

- **Inhalte:** Die Argumente der aufgerufenen Werkzeuge, etwa Suchtexte,
  Dateien oder Anweisungen an einen verbundenen Dienst. Ergebnisse können
  anschließend in den Modellkontext gelangen. Der Umfang hängt vom Werkzeug ab.
- **Wann:** Wenn selbst eingerichtete Server oder Kontoverbindungen geladen
  und genutzt werden. Quellen sind unter anderem `config/mcp-servers.json`,
  `MCP_CONFIG_PATH`, `.mcp.json`, `~/.claude.json` und die eigene Konfiguration
  der Motoren. Manche Verbindungen entstehen schon beim Laden der Werkzeuge.
- **Abschalten:** Den jeweiligen Server oder Konnektor in seiner
  Konfiguration entfernen oder seine Freigabe widerrufen. `engine.codex.mcp`
  schaltet nur die Übergabe durch tybo an Codex ab; selbst in Codex
  eingerichtete Server und Konnektoren anderer Motoren bleiben getrennt.
  `TYBO_SUBPROCESS_ENV_ALLOW` beschränkt die vererbten Schlüssel, nicht
  grundsätzlich den Netzzugang oder das Lesen von Dateien.
- **Anbieter und Bedingungen:** Vom selbst eingerichteten Dienst abhängig,
  nicht geprüft. Für jeden zusätzlichen Dienst dessen Bedingungen prüfen.
  Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.

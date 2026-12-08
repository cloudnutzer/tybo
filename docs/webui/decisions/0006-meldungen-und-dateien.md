# 0006 Hintergrundmeldungen und Dateien erscheinen in der WebUI

Datum: 24.09.2026. Entschieden von: Maintainer.

Bisher schicken mehrere Absender direkt über die Telegram-Bot-API, am Bot
vorbei: die WebUI-Pipeline, Morgen-Briefing, Check-ins, Watchdog, Watcher und
Claude-Subprozesse, die gebaute Dateien per `curl sendDocument` verschicken.
Nichts davon landet im Nachrichten-Speicher, die WebUI zeigt es nicht, und ein
Bot kann seine eigenen gesendeten Nachrichten über die API nicht zurücklesen.

Entscheidung:

- Ein gemeinsamer Weg „senden und festhalten" (`src/lib/outbox.ts` plus CLI
  `bun run notify`) schickt die Nachricht oder Datei an Telegram und speichert
  sie im Nachrichten-Speicher des passenden Gesprächs (Direktchat oder Topic).
- Solche Einträge sind **nur zur Anzeige** (`metadata.display_only = true`,
  `metadata.source` z.B. `pipeline`, `briefing`, `checkin`, `watchdog`,
  `watcher`, `datei`). Sie gehen nie in den Gesprächskontext, die semantische
  Suche, `history_search`, Destillat oder Feedback-Loop. Sonst redet tybo beim
  nächsten Mal über Pipeline-Stände.
- Dateien werden beim Senden nach `data/outbox/` kopiert (höchstens 50 MB wie
  das Telegram-Limit) und in der WebUI nur angemeldet ausgeliefert, standardmäßig
  als Download (`Content-Disposition: attachment`, `nosniff`); Vorschau für
  PNG, JPEG, WebP und GIF. SVG wird nie im Browser der WebUI geöffnet, weil es
  sonst unter derselben Adresse Skripte ausführen könnte.
- Seit 30.10.2026 lassen sich Audio und Video im Chat abspielen (Endung, Typ und
  erste Bytes müssen passen) und HTML in einem eigenen Tab öffnen. HTML kommt dann
  mit `Content-Security-Policy: sandbox` ohne `allow-same-origin`: Die Seite hat
  keinen eigenen Ursprung, kommt also nicht an Sitzung oder API.
- Seit 18.11.2026 (Issue #708): In der installierten App auf iPhone oder iPad
  ersetzt ein Download-Link oder ein eigener Tab die einzige Ansicht, und nichts
  führt zurück (im Simulator mit iOS 26.4 nachgestellt). Dort ist
  „Herunterladen" deshalb ein Knopf, der die Datei über dieselbe Route lädt und
  an den Teilen-Dialog des Systems gibt, und „Öffnen" zeigt HTML im Betrachter
  der Seite, einem `<dialog>` mit iframe. Dafür trägt nur die HTML-Antwort
  `frame-ancestors 'self'` und `X-Frame-Options: SAMEORIGIN`; alle anderen
  Antworten bleiben bei `'none'` und `DENY`. Die Sandbox ohne Ursprung gilt im
  iframe unverändert, das iframe selbst erlaubt dazu weder Downloads noch den
  Wechsel der äußeren Seite. In allen anderen Browsern und installierten Apps
  bleiben die Links. Die Vorschau eines Bildes öffnet überall den Betrachter.
- Seit 4.12.2026 (Issue #1013): PDFs aus Meldungen haben „Öffnen“, ein Link
  mit `target="_blank"` auf `?inline=1`. Inline kommt eine PDF nur, wenn
  Endung, festgehaltener Typ und die ersten Bytes (`%PDF-`) passen, dann mit
  `Content-Security-Policy: sandbox; default-src 'none'; …; frame-ancestors
  'none'` und `DENY`. Chrome, Firefox, Safari auf iOS 27.1 und WKWebView zeigen
  damit alle Seiten. Die native iPhone-App öffnet den Link als Blatt mit
  „Fertig“. Kein iframe-Betrachter: iOS zeigt eine PDF im iframe nur mit der
  ersten Seite. In der installierten Web-App auf iPhone oder iPad fehlt
  „Öffnen“, weil der Tab dort die App ohne Rückweg ersetzt (Simulator, iOS
  27.1); „Herunterladen“ gibt die PDF an den Teilen-Dialog. Anhänge des
  Nutzers bleiben Anhang.
- Seit 5.12.2026 (Issue #1016): Bilder aus Meldungen (PNG, JPEG, WebP, GIF
  mit passendem Typ) haben „Öffnen“. In Browsern und in der installierten
  Web-App öffnet es denselben Betrachter wie die Vorschau, kein Tab: So
  verhält es sich überall gleich, und in der Web-App würde ein Tab die App
  ohne Rückweg ersetzen. Der Betrachter vergrößert selbst (zwei Finger, Tipp,
  Knopf, Strg/Cmd + Mausrad), die Seite zoomt nicht mit (`touch-action:
  pan-x pan-y`), damit „Schließen“ an seinem Platz bleibt. Die native
  iPhone-App bekommt einen Link mit `target="_blank"` auf `?inline=1` und
  zeigt das Bild als Blatt mit „Fertig“, in dem iOS selbst vergrößert.
- Der Bot-Prozess holt neue Einträge anderer Prozesse selbst ab (kurzes
  Abfrageintervall) und meldet sie live an offene Browser; die Absender
  brauchen keinen Zugang zur WebUI.
- Scheitert das Festhalten, wird trotzdem gesendet (Telegram geht vor), der
  Fehler landet im Log.

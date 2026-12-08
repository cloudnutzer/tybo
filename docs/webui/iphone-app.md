# Vertrag mit der iPhone-App

Die native iPhone-App bettet die WebUI in ein WKWebView ein. Sie ergänzt die
installierbare Web-App; Safari und die Web-App auf dem Home-Bildschirm
behalten ihr Verhalten. Dieser Vertrag beschreibt die Erkennung aus Issue
#642 und die Aufnahmelinks aus #886. Die [nativen API-Aufrufe](fernzugang.md#aufrufe-der-iphone-app) und
[Gerätetokens](geraetetokens.md) sind getrennte Verträge.

## Was die Hülle mitgibt

Die App setzt ihre Angaben mit einem `WKUserScript` zu Dokumentbeginn, vor
den Skripten der Seite, nur im Hauptrahmen und am Ursprung des konfigurierten Servers.
Die Attribute stehen am `<html>`:

| Angabe | Bedeutung | Nutzung in der WebUI |
| --- | --- | --- |
| `data-tybo-shell="ios"` | Die Seite läuft in der nativen iPhone-Hülle. | Einzige Grundlage der Hüllen-Erkennung. |
| `data-tybo-posture` | Haltung: `kompakt`, `offen`, `buch` oder `laptop`. | Noch keine Auswertung; Teil 2 mit App-Meilenstein M6. |
| `data-tybo-wide` | Vorhanden mit leerem Wert bei breiter Ansicht, sonst entfernt. | Noch keine Auswertung; Teil 2. |
| `--tybo-fold-left`, `--tybo-fold-top`, `--tybo-fold-width`, `--tybo-fold-height`, `--tybo-fold-right`, `--tybo-fold-bottom` | Position und Größe des aktiven Knicks in CSS-Pixeln; ohne Knick entfernt. `right` und `bottom` sind die Koordinaten der rechten und unteren Kante. | Noch keine Auswertung; Teil 2. |
| Ereignis `tybo-shell` am `window` | `CustomEvent` nach dem Setzen der Angaben, mit dem Zustand in `detail`. | Noch kein Ereignis-Listener; Teil 2. |
| User-Agent-Zusatz `tyboiOS/<Version>` | Kennung und Version der App. | Keine Erkennung darüber. |

Die Hülle muss das Attribut bei jeder Navigation, auch auf der Login-Seite,
vor deren Skripten setzen. `shell.js` wird auf Login und Chat synchron im
Kopf geladen und ist auch ohne WebUI-Sitzung erreichbar. `isIosShell(win)`
liest das genaue Attribut bei jedem Aufruf neu. Fehlende Dokumente,
fehlende Attribute, andere Werte und gesperrte Zugriffe ergeben `false`.
Weder `navigator.standalone` noch eine Media-Abfrage oder der User-Agent
ersetzen das Attribut. Die Erkennung erteilt keine Zugangsrechte.

## Was die WebUI daraus macht

- Unter **Einstellungen → Benachrichtigungen** steht:
  „Mitteilungen laufen in der iPhone-App über Apple, sobald die App gekoppelt
  ist. Bis dahin erhältst du sie über Telegram.“ Das gilt auch über HTTP im
  Heimnetz und ohne Web-Push-Schlüssel. Die Seite kennt den Kopplungsstand
  dieser App nicht: Das WebView nutzt das Browser-Cookie, keinen Geräte-Bearer.
- Auf diesem Gerät werden weder Web Push noch die Installation auf dem
  Home-Bildschirm angeboten. **Andere Geräte** bleibt sichtbar, einschließlich
  der APNs-Geräte und ihrer Schalter. Deren Bedienung folgt dem
  [APNs-Vertrag](apns.md).
- Der Hinweis des Telefonhörers zur Mikrofon-Nachfrage einer installierten
  Web-App entfällt. Sein Merker `iosHintSeen` wird dabei nicht gesetzt.
- Bilder und HTML-Dateien öffnen im vorhandenen Betrachter der WebUI.
  **Herunterladen** bleibt ein normaler Link mit `download` zur bestehenden
  Datei-Route. Die native Download-Behandlung aus M0 übernimmt das Sichern
  oder Teilen. Der Teilen-Knopf der installierten Web-App aus #708 und sein
  Hinweis zum Öffnen in Safari erscheinen hier nie, auch bei gemeldetem
  `standalone`. Die WebUI baut keine eigene native Teilen-Brücke.
- Login und Chat registrieren keinen Service Worker. Der Chat hört nicht auf
  Worker-Nachrichten und gleicht kein Web-Push-Abo ab. Auch der
  Benachrichtigungsreiter liest kein solches Abo. Vorhandene Worker oder Abos
  werden nicht abgemeldet und ihre gespeicherten Kennungen nicht geändert.
- Der Versionsvergleich mit dem Server bleibt erhalten. **Neu laden**
  sichert wie bisher Entwürfe und fragt bei möglichen Verlusten nach, lädt
  in der Hülle aber direkt neu, ohne auf einen Worker zu warten.

Die tatsächliche Übergabe eines Downloads an das Teilen-Blatt muss auf dem
iPhone mit der nativen App geprüft werden. Ein Browser-Test belegt den
Link und den Erhalt der WebUI beim Öffnen der Vorschau, nicht das native
Teilen-Blatt. Duo-Regeln, Auswertung der Haltungen und Knick-Variablen sowie
Reaktionen auf `tybo-shell` gehören zu #887 und werden hier nicht gebaut.

## Direktlinks für Sprachaufnahmen

Die App öffnet diese Adressen im sichtbaren, bereits angemeldeten WebView.
Sie gelten auch im Browser und brauchen weder eine native Mikrofon-Brücke
noch einen Geräte-Bearer. Der Hash gehört hinter die Serveradresse, etwa
`https://tybo.example/#/aufnahme`.

| Form | Wirkung |
| --- | --- |
| `#/gespraech/<id>` | Öffnet wie bisher nur das vorhandene Gespräch (#226). |
| `#/gespraech/<id>/aufnahme` | Öffnet das vorhandene Gespräch und startet dort die Sprachaufnahme. |
| `#/aufnahme` | Mit Telegram: Direktchat aus `telegram.dm`. Ohne Telegram: erstes vorhandenes Web-Gespräch in der Server-Liste, wie die normale Startauswahl ohne Telegram; fehlt es, deren Rückfall auf den vorhandenen Web-Direktchat. |

`<id>` ist `dm`, `topic-<positive Zahl>` oder die UUID eines Web-Gesprächs,
nie die interne Chat-ID `web`. Die Kennung darf einmal mit
`encodeURIComponent` kodiert sein, etwa `topic%2D9`. Weitere Pfadteile oder
Parameter gehören nicht zum Vertrag. Ein Aufruf legt niemals ein Gespräch
oder Topic an. Gibt es für `#/aufnahme` kein vorhandenes Ziel, bleibt es bei
einem sichtbaren Hinweis ohne Aufnahme.

Unbekannte, gelöschte oder beschädigt kodierte Kennungen behalten den
Rückfall aus #226: Direktchat bzw. bisherige Startauswahl, mit dem Hinweis
„Dieses Gespräch gibt es nicht mehr. Hier ist der Direktchat.“ Dabei beginnt
keine Aufnahme. Ohne vorhandenes Gespräch bleibt die Ansicht leer.

Aufnahmelinks werden sofort mit `history.replaceState` aus der Adresse
entfernt, noch vor Gesprächsabruf und Mikrofonfreigabe, auch bei Ablehnung.
Neuladen wiederholt sie deshalb nicht. Die App darf denselben Hash später
erneut setzen, dann kommt wieder ein `hashchange`. Kommt ein Aufnahmelink
während des Seitenstarts, verfällt dieser neue Auftrag mit „Die Seite lädt
noch. Öffne den Aufnahmelink danach erneut.“ Es gibt keine Warteschlange
und keinen verzögerten Neustart der Aufnahme.

Vor einem Gesprächswechsel werden laufende Aufnahmen einschließlich einer
offenen Mikrofonfreigabe, Senden, Sprechmodus und Telefonhörer geprüft. Sie
bleiben erhalten, das Ziel wird dann nicht geöffnet; ein Hinweis über der
Eingabe nennt den Grund. Nach dem Öffnen wird der Zustand des Zielgesprächs
geladen. Bei laufender Antwort startet keine Aufnahme, ebenso wenig bei
fehlgeschlagenem Abgleich. Geschlossene Topics und volle Anhangslisten
zeigen dieselben Hinweise wie der Mikrofonknopf.

Grenzen und Anmeldung:

- Nur auf einer sichtbaren Seite. Wird sie vor der Mikrofonfreigabe
  verborgen, verfällt der Link-Start; eine späte Freigabe gibt das Mikrofon
  sofort wieder frei. Es gibt keinen Start im Hintergrund.
- Es gelten die bisherigen Browserfähigkeiten: sicherer Kontext (HTTPS
  oder Loopback wie `127.0.0.1`), `getUserMedia` und `MediaRecorder`.
  Über `http://<Mac-IP>:3100` im Heimnetz, auch in der nativen Hülle, bleibt
  der Hinweis „Dieser Browser kann hier keine Sprache aufnehmen.
  Sprachdateien gehen weiter über die Büroklammer.“
- Verweigerte Freigabe (`NotAllowedError`) zeigt „Kein Zugriff auf das
  Mikrofon … Nichts gesendet.“ Es gibt keinen Ersatzknopf: Dieser
  Aufnahmeweg nutzt keinen `AudioContext`; ein reproduzierbarer Bedarf
  für eine zusätzliche Nutzergeste liegt nicht vor.
- Bei nötiger Anmeldung verfällt der Aufnahmeauftrag. Ein konkretes
  Gespräch bleibt als `#/gespraech/<id>` erhalten. Die Kurzform
  `#/aufnahme` führt ohne Hash durch die Anmeldung zur normalen
  Startauswahl. Danach den Link erneut öffnen oder aufs Mikrofon tippen.
- Stopp erzeugt wie bisher nur einen Audio-Anhang. Erst **Senden** schickt
  ihn ab; **Verwerfen**, Zeitgrenze und der übrige Aufnahmeablauf bleiben
  erhalten.

### Demo-Nachweis für die App

Der reine Web-Server benötigt ein gesetztes `WEB_PASSWORD`. Mit bestehender
Entwicklungsumgebung:

```sh
WEB_DEV_DEMO=1 WEB_ENABLED=true WEB_HOST=127.0.0.1 WEB_PORT=3199 bun run web:dev
```

Adresse: `http://127.0.0.1:3199/#/aufnahme`. Chrome kann mit
`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` ein
künstliches Mikrofon bereitstellen. Erwartet: Direktchat, sichtbare
Aufnahmeleiste mit laufender Uhr, leerer Hash; nach Neuladen keine Aufnahme.
Der Browser-Durchlauf `bun run scripts/web-recording-link-check.mjs --screenshots`
prüft dies mit Chrome und dem lokal verfügbaren `puppeteer-core`
(alternativ `PUPPETEER_MODULE`). Danach den Entwicklungsserver mit
`pkill -f scripts/web-dev.ts` beenden. Die Demo schickt nichts an Telegram.

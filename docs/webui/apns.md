# Mitteilungen an die iPhone-App: APNs-Vertrag

Stand: Issue #636, Voraussetzung [Gerätetokens](geraetetokens.md) aus #634.
APNs ergänzt Web Push für native Apps und WKWebView. Beide Wege verwenden
`createPushNotifier`, dieselben Ereignisse, Kategorien und Einstellungen.
Keine laufenden Anzeigen, kein Zähler am App-Symbol.

## Einrichtung des Servers

Vier optionale Variablen, siehe `.env.example`:

| Variable | Bedeutung |
| --- | --- |
| `APNS_KEY_FILE` | Pfad zur privaten `.p8`-Schlüsseldatei, relativ zum Projekt oder absolut |
| `APNS_KEY_ID` | Kennung des APNs-Schlüssels |
| `APNS_TEAM_ID` | Apple-Team-Kennung |
| `APNS_TOPIC` | Bundle-ID der App, `ai.tybo.app` |
| `APNS_ENV` | Vorgabe `production`; alternativ `sandbox` |

Ohne vollständige Einrichtung bleibt APNs aus und die WebUI startet normal.
Auch eine nicht lesbare oder ungültige Schlüsseldatei schaltet nur APNs aus;
das Log nennt den Fehler ohne Werte. Web Push benötigt weiterhin seine
eigenen VAPID-Schlüssel und funktioniert unabhängig von APNs.

Die Schlüsseldatei gehört außerhalb des Repositories in einen geschützten
Ordner und braucht Rechte `0600`. `tybo pruefen` meldet „APNs eingerichtet“
mit Ja oder Nein, ohne Werte. Es prüft die vier Variablen auf Vorhandensein,
die Datei auf Existenz und Rechte, liest aber keinen Schlüssel und führt
keine Zustellprüfung durch. Ein Ja bestätigt deshalb weder Gültigkeit bei
Apple noch die zum Build passende Umgebung.

Der Versand nutzt `node:http2` mit TLS-Prüfung. Je Umgebung bleibt eine eigene
Verbindung offen. GOAWAY, Verbindungsfehler und Schließen verwerfen sie; der
nächste Versand baut sie neu auf. Aufbau und einzelne Anfragen haben jeweils
zehn Sekunden Zeit. Beim Serverstopp werden alle Verbindungen geschlossen.
HTTP/2 mit einer zur Laufzeit erzeugten, ausdrücklich vertrauten Test-CA ist
auch mit der CI-Version Bun 1.3.10 geprüft. Im Produkt gibt es weder eine
abschaltbare Zertifikatsprüfung noch einen konfigurierbaren Ersatzhost.

Das ES256-Anmelde-JWT wird nach 50 Minuten erneuert und für beide Hosts
wiederverwendet, auch bei gleichzeitigem Versand. Die Signatur ist roh
`r||s`, nicht DER. Apple verlangt Erneuerung zwischen 20 und 60 Minuten:
[Token-Verbindung zu APNs](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns).

## Anmelden und abmelden

`POST /api/push/apns` braucht genau den Geräte-Bearer aus #634, kein
Browser-Cookie und keinen Terminal-Schlüssel. Der JSON-Body enthält:

```json
{
  "token": "<APNs-Zustelladresse als Hex>",
  "environment": "sandbox",
  "name": "Meine App",
  "appVersion": "1.0 (1)"
}
```

`token` bezeichnet hier die APNs-Zustelladresse, **nicht** das Gerätetoken für
tybo. Erlaubt sind ganze Hex-Bytes mit 2 bis 200 Zeichen, ohne feste Länge.
Der Name folgt den Regeln für gekoppelte Apps (1 bis 40 Zeichen). Die
App-Version ist 1 bis 40 Zeichen lang und besteht aus ASCII-Buchstaben,
Ziffern, Leerzeichen oder `. + ( ) _ -`. Unbekannte Felder werden abgelehnt.

Die App sendet die Umgebung bei jeder Anmeldung: Simulator und Debug-Builds
`sandbox`, TestFlight und App Store `production`. Fehlt sie, gilt `APNS_ENV`
bzw. `production`. Maßgeblich ist die zum APNs-Token gehörende Build-Umgebung,
nicht eine vom Server erratene Umgebung.

| Umgebung | Host |
| --- | --- |
| `sandbox` | `api.sandbox.push.apple.com` |
| `production` | `api.push.apple.com` |

Die erste Anmeldung liefert `201`, Erneuerung `200`, jeweils `{ device }`.
`device` enthält `id`, `kind: "apns"`, `name`, `createdAt`, `lastOkAt` und
`settings`; niemals die Zustelladresse oder das Geräte-Bearer. Die Kennung
ist die Gerätekennung aus #634. Erneutes Anmelden erhält die Einstellungen
und erzeugt keinen doppelten Eintrag. Dieselbe Zustelladresse unter einer
anderen Gerätekennung ersetzt die vorige Anmeldung.

`DELETE /api/push/apns` entfernt nur die eigene APNs-Anmeldung und liefert
`200` mit `{ removed: true }`, ohne vorhandene Anmeldung `404`. Die App bleibt
gekoppelt. Erneutes POST kann die Mitteilungen wieder anmelden. Die App soll
eine bewusste Abmeldung deshalb lokal berücksichtigen.

Weitere Antworten: `400` für ungültige Angaben, `401` für ungültige oder
widerrufene Geräte-Bearer, `403` für Cookie oder Terminal-Schlüssel, `405`
für andere Methoden, `409` bei voller Liste bzw. zwischenzeitlichem Widerruf,
`503` wenn APNs nicht eingerichtet ist. Die Geräte- und Tunnel-Prüfungen
bleiben bestehen, siehe [nativer Fernzugang](fernzugang.md#aufrufe-der-iphone-app).

## Liste, Einstellungen und Widerruf

Die Browser-API `GET /api/push` enthält beide Arten (`webpush`, `apns`).
`available` beschreibt weiterhin ausschließlich Web Push. Auch bei `false`
können App-Geräte in `devices` stehen. PATCH und DELETE unter
`/api/push/subscriptions/<id>` verwalten beide Arten, weiterhin nur per Cookie.
Geräte-Bearer dürfen diese Web-Push-Verwaltung nicht nutzen.

Unter **Einstellungen → Benachrichtigungen → Andere Geräte** stehen Apps als
„iPhone-App“, auch wenn der Browser kein Web Push unterstützt. Die vier
Schalter gelten pro App: Antworten, Rückfragen, Meldungen, Inhalt zeigen.
Antworten und Rückfragen sind zunächst an, Inhalt zeigen aus; Meldungen sind
mit Telegram zunächst aus, ohne Telegram an. „Entfernen“ beendet nur die
Mitteilungen. „Test senden“ bleibt dem eigenen Browser-Abo vorbehalten.

Die Datei `data/web/apns-subscriptions.json` liegt neben den Web-Push-Abos,
mit atomarem Schreiben und Rechten `0600` im Ordner mit `0700`. Laden und
jeder Versand prüfen die zugehörige Gerätekennung gegen `DeviceStore.has()`.
Widerruf der App, „Alle Geräte abmelden“, Passwortwechsel beim Start und
`tybo web abmelden` entfernen auch die APNs-Anmeldungen. Ein bereits an Apple
übergebener Versand lässt sich durch einen späteren Widerruf nicht zurückholen.

`Unregistered` (410) und `BadDeviceToken` (400) entfernen nur die tatsächlich
verwendete Adresse mit derselben Umgebung. Eine während des Versands erneuerte
Anmeldung bleibt erhalten. Eine falsche Umgebung meldet Apple ebenfalls als
`BadDeviceToken`; die App muss mit der richtigen Umgebung neu anmelden. Es
gibt keinen automatischen Wechsel zum anderen Host. `DeviceTokenNotForTopic`,
Anmeldefehler, Zeitüberschreitungen und 429/5xx behalten die Anmeldung. Ein
Versandfehler blockiert keine Antwort. Es gibt keine neue Wiederholungswarteschlange.

## Auslöser und Nutzlast

Fertige Antworten auf Nachrichten aus Browser oder Terminal, neue Rückfragen
und Meldungen mit Absender verwenden dieselben Regeln wie Web Push. Für
Antworten auf Telegram-Nachrichten gibt es keinen zusätzlichen Push. Eine
Antwort-Mitteilung pro Gerät und Gespräch höchstens alle 30 Sekunden;
`apns-collapse-id` ist der Gesprächs-Tag `c-<id>`, begrenzt auf 64 UTF-8-Bytes.
Alle Kategorien desselben Gesprächs teilen diesen Tag. Pflichtköpfe:
`apns-push-type: alert`, `apns-topic: APNS_TOPIC`, `apns-priority: 10` und
`apns-expiration` eine Stunde nach Versand.

Ein irgendwo sichtbar offenes Gespräch unterdrückt beide Versandwege. Die
App meldet Präsenz über das **Cookie des WKWebView**, nicht über den Geräte-
Bearer. Beim Wechsel in den Hintergrund muss sie `visibilitychange` bzw.
`gone` über die vorhandene Präsenz-Anbindung senden. Hält iOS den WebView
vorher an, kann dessen Eintrag die Mitteilung noch bis zu 70 Sekunden
unterdrücken (`PRESENCE_TTL_MS`).

Beispiel einer Rückfrage mit eingeschaltetem „Inhalt zeigen“:

```json
{
  "aps": {
    "alert": { "title": "tybo fragt nach", "body": "Werkzeug-Freigabe · Projekt" },
    "category": "choice",
    "mutable-content": 1
  },
  "url": "/#/gespraech/dm",
  "category": "choice",
  "conversationId": "dm",
  "choiceId": "example",
  "buttons": [{ "key": "ok", "label": "Erlauben" }, { "key": "no", "label": "Ablehnen" }],
  "requiresUnlock": true
}
```

- `url` stammt aus `conversationUrl()` und ist relativ zum tybo-Server. Ein
  Tipp öffnet genau dieses Gespräch. `category` ist `reply`, `choice` oder
  `notice`; `aps.category` trägt denselben Wert.
- Titel und Text folgen Web Push. Ohne Vorschau enthalten sie nur Gespräch
  und Agent bzw. Absender sowie die feste Art der Rückfrage. Kein Antwort-,
  Meldungs- oder Dateitext und **keine Knopfbeschriftungen**. `choiceId` und
  `conversationId` bleiben für das Öffnen erhalten.
- Nur Rückfragen haben `choiceId`, `buttons` und `requiresUnlock`. Ein bis
  vier Optionen werden mit `key` und `label` geliefert; bei mehr Optionen
  gibt es gar keine Knöpfe. Ohne Vorschau entfallen `buttons` vollständig.
  Knöpfe bekommen keinen Antwortwert aus ihrer Position, sondern aus `key`.
- Vorsichtige Vorgabe: jede Knopfantwort verlangt Entsperren
  (`requiresUnlock: true`), insbesondere Werkzeug- und Geheimnis-Freigaben.
- Die App registriert ihre `UNNotificationCategory` selbst. iOS erzeugt
  keine Knöpfe aus diesen benutzerdefinierten JSON-Feldern. Für dynamische
  Beschriftungen muss die App deren Umsetzung einschließlich Notification
  Service Extension lösen (#59 der iPhone-App). Nur mit Knöpfen setzt der
  Server `mutable-content: 1`; ohne passende App-Unterstützung bleibt das
  Öffnen des Gesprächs der verfügbare Weg.
- Fäden und Erinnerungen mit `choiceId` bleiben Meldungen ohne Knöpfe, wie
  beim Web Push. Es wird kein zweiter Rückfragen-Push erzeugt.

Titel werden auf 240 UTF-8-Bytes, Texte auf 600 und Knopfbeschriftungen auf
120 begrenzt; die vorgelagerte Klartext-Vorschau ist höchstens 120 Zeichen,
Knopftexte höchstens 60 Zeichen. Die fertige JSON-Nutzlast darf höchstens
4096 Bytes haben, sonst wird sie vor der Netz-Anfrage abgelehnt. Keine
abgeschnittenen UTF-8-Zeichen und kein `aps.badge`.
[Apple: Anforderungen an Anfragen](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns).

## Antwort auf einen Knopf

Mit dem Geräte-Bearer die bestehende Route aufrufen:

`POST /api/conversations/<conversationId>/choices/<choiceId>` mit
`{ "option": "<key>" }`.

Sie entscheidet genau einmal, auch bei gleichzeitigen Antworten. `200`
liefert die entschiedene Frage; bei bereits beantworteter oder abgelaufener
Frage kommt wie im Browser `409` mit deren aktuellem Zustand. Eine erledigte
Frage liefert `already: true`. Falsches Gespräch oder unbekannte Frage:
`404`; unbekannte Option: `400`; widerrufenes Gerät: `401`. Die App zeigt
bei `409` den vorhandenen Zustand an und löst keine zweite Aktion aus.

## Demo und Schutz der Daten

`startDemoServer` stellt automatisch eine APNs-Attrappe bereit, ausschließlich
auf `127.0.0.1` (`DEMO_HOST`). Keine Apple-Schlüssel und kein Netzversand.
Nach Koppeln und APNs-Anmeldung sind unter `GET /api/demo/apns` die letzten
100 Mitteilungen als `{ messages: [{ at, environment, payload }] }` lesbar,
per Demo-Sitzung oder gültigem Geräte-Bearer. `payload` zeigt den vollständigen
Vertrag einschließlich Vorschau und Knöpfen für erfundene Demo-Daten, aber
keine Zustelladresse. Im normalen Server gibt es diese Route nicht (`404`
bei angemeldetem Zugriff). Beim Stopp verschwinden Speicher und Demo-Dateien.
Der Entwicklungsstart steht im [Gerätetoken-Vertrag](geraetetokens.md#netzwege-und-demo).

APNs-Logs enthalten nur Kategorie, Ergebnis und einen bekannten APNs-Grund,
keine Nutzlast, Adressen, Schlüssel oder freien Fehlertexte. Auch frei
gewählte Gerätenamen werden dort nicht protokolliert, da sie eine Adresse
enthalten könnten. Sämtliche `APNS_`-Variablen werden aus der Umgebung der
Motor-Subprozesse entfernt, auch gegen Freigabeliste und MCP-Verweise.
Das ist keine Dateisystem-Sandbox: Ein Subprozess mit denselben Benutzerrechten
kann die `.p8`-Datei weiterhin von der Platte lesen. Zustelladressen liegen
nur im geschützten APNs-Speicher und werden weder als Prozessargumente noch
über Subprozess-Umgebungen weitergereicht.

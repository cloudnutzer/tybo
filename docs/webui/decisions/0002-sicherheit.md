# 0002 Sicherheit: immer Passwort, Heimnetz nur auf Wunsch

Datum: 23.09.2026. Entschieden von: Plan-Session (Vorschlag, vom Maintainer bestätigt bei der Abnahme von M1).

Der Web-Chat startet Claude Code mit allen Werkzeugen (Bash, Dateien, MCP).
Wer die WebUI bedienen kann, kann also Befehle auf dem Mac ausführen.

- Ohne `WEB_PASSWORD` startet die WebUI nicht, auch nicht auf `127.0.0.1`.
  Grund: Jede Webseite im Browser kann Anfragen an localhost schicken.
- `WEB_HOST` ist standardmäßig `127.0.0.1`. Heimnetz nur mit `WEB_HOST=0.0.0.0`
  oder einer festen LAN-IP.
- Session-Cookie `HttpOnly`, `SameSite=Strict`, 30 Tage, serverseitig
  zufälliges Token. Schreibende Anfragen prüfen zusätzlich den `Origin`-Header.
- `Host`-Header muss localhost, 127.0.0.1, eine IP des Rechners oder ein
  Eintrag aus `WEB_ALLOWED_HOSTS` sein (Schutz gegen DNS-Rebinding).
- Login: höchstens 10 Fehlversuche pro IP und 15 Minuten, danach 429.
- Strenge `Content-Security-Policy` ohne Inline-Skripte; Markdown der Antworten
  wird auf dem Server gerendert, rohes HTML darin wird escaped.

Bekannte Grenze: Im Heimnetz läuft HTTP unverschlüsselt. Wer im selben WLAN
mitschneidet, sieht Passwort und Chat. Für mehr ist Tailscale der Weg (später).

## Nachtrag: Sitzungen widerrufen (Issue #584)

Datum: 20.11.2026. Entschieden von: Maintainer.

Die Laufzeit bleibt bei 30 Tagen. Die Sitzungsdatei enthält zusätzlich einen
scrypt-Fingerabdruck des Passworts mit zufälligem Salz. Bei abweichendem
Passwort verwirft die WebUI beim Start alle Sitzungen und speichert das
Ergebnis sofort. Eine alte Datei ohne Fingerabdruck wird einmal übernommen
und sofort ergänzt; das Dateiformat bleibt `version: 1`.

In den Einstellungen beendet „Alle Geräte abmelden“ nach einer Rückfrage
alle anderen Browser-Sitzungen, auf Wunsch auch die eigene. Der Befehl
`tybo web abmelden` beendet alle Browser-Sitzungen, bei laufendem Bot über
den lokalen Terminal-Schlüssel, sonst direkt in der Datei. Widerruf schließt
auch offene Verbindungen und Telefonhörer-Gespräche. Terminal-Zugang und
Demo-Sitzung bleiben erhalten. Push-Abos sind unabhängig und müssen bei
einem verlorenen Gerät zusätzlich entfernt werden. Übergang, Rückfall auf
ältere Fassungen und Bedienung stehen in der
[WebUI-Anleitung](../README.md#passwort-ändern-und-geräte-abmelden).


## Nachtrag: begrenzte Sitzungen und Werkzeug-Zugang (Issue #950)

Datum: 05.12.2026. Entschieden von: Maintainer.

Dieser Nachtrag ersetzt die uneingeschränkte 30-Tage-Laufzeit aus #584:
Browser-Sitzungen enden nach sieben Tagen ohne Nutzung und spätestens nach
30 Tagen. Insgesamt höchstens 20; bei einer neuen Browser-Anmeldung werden
zuerst Werkzeug-Sitzungen, sonst die am längsten unbenutzte Sitzung entfernt.
Werkzeuge nutzen höchstens fünf freie Plätze innerhalb dieser Grenze und
verdrängen keine Browser. Sind alle Plätze belegt, wird ihre Anmeldung
abgelehnt. Die Demo-Sitzung bleibt vor Verdrängung geschützt.

Jede Sitzung trägt eine zufällige öffentliche Kennung, Herkunft, Anlegezeit,
letzte Nutzung und die absolute Grenze `expires`. Der Token-Hash bleibt
intern. Die Status-Einstellungen zeigen die Liste mit eigener Markierung
und Einzelabmeldung; diese beendet auch Hubs, Telefonhörer und Präsenz.
Gerätetokens dürfen die Liste nicht verwalten. Ihre eigene Laufzeit bleibt
außerhalb dieses Issues.

Alte Einträge mit nur `hash` und `expires` werden vorsichtig übernommen:
Anlegen = Ablauf minus 30 Tage, letzte Nutzung = Anlegen, Herkunft unbekannt.
Abgelaufene Einträge entfallen, beim Laden bleiben die 20 jüngsten.
`version: 1` und `expires` bleiben für Rückweg und Sicherung erhalten.
Auch Laden und Speichern ohne Passwort bewahren die neuen Felder.
Nutzung ist im Speicher sofort genau, Schreibvorgänge dafür sind auf
höchstens einen pro Stunde gedrosselt; Bestandsänderungen speichern mit.

API-Werkzeuge nutzen den bestehenden Terminal-Bearer ohne Browser-Sitzung.
`POST /api/login` mit gültigem Terminal-Bearer erzeugt nur auf echtem
Loopback ohne Weiterleitungskopfzeilen eine Werkzeug-Sitzung für 24 Stunden,
auch im Cookie. Cloudflare, Tailscale und Heimnetz erhalten keinen solchen
Zugang. Ein falscher Schlüssel zählt als Fehlversuch je Adresse.

50 Passwort-Fehlversuche über alle Adressen in 15 Minuten sperren den
Passwort-Login für 15 Minuten. Der Nutzer bekommt einmal je Sperrfenster eine
Outbox-Meldung; im Entwicklungsserver nur ein Log. Geräte- und Werkzeug-
Fehlversuche zählen nicht global. Bestehende Sitzungen, Werkzeug-Anmeldung
und Bearer-Wege bleiben von dieser Gesamtsperre ausgenommen. Der
Einrichtungsmodus aktiviert die optionale Gesamtsperre nicht.

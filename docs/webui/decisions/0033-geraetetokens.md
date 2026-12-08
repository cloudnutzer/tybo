# 0033 Gerätetokens für native Apps neben dem Browser-Cookie

Datum: 28.11.2026. Status: angenommen. Entschieden von: Maintainer.

Issue #634 ergänzt die Anmeldung aus [0002](0002-sicherheit.md) und ändert
die Aussage „keine eigenen iOS- oder Android-Apps“ aus
[0021](0021-webui-als-app.md): Eine native iPhone-App darf die WebUI ergänzen.
Die installierbare Web-App bleibt erhalten. Diese Entscheidung liefert nur
den Serververtrag für den nativen Zugang, keine App und keinen neuen Kanal.

- Native Erweiterungen teilen das Cookie der eingebetteten WebUI nicht.
  Eine angemeldete Browser-Sitzung kann deshalb ein Gerätetoken ausgeben.
  Es ersetzt weder das Cookie noch den lokalen Terminal-Schlüssel.
- Bewusste Ausnahme von der SPEC-Leitplanke „keine Zugangsdaten in
  API-Antworten“: Nur `POST /api/devices` liefert das neu erzeugte Token
  genau einmal. Alle anderen Antworten und die Liste enthalten keinen
  Tokenwert oder Prüfwert. Die App bewahrt Token und Kennung im Schlüsselbund.
- Ein Token besteht aus `tybo_dev_` und 32 kryptographisch zufälligen Bytes
  als base64url ohne Padding. Seine zufällige Gerätekennung ist unabhängig
  davon. Gespeichert werden nur SHA-256-Prüfwert, Kennung, Name und Zeitpunkte,
  höchstens 20 Geräte, atomar in `data/web-devices.json` mit Modus `0600`.
- **Kein Ablaufdatum:** Der Zugang endet durch Widerruf, „Alle Geräte
  abmelden“, `tybo web abmelden` oder einen Passwortwechsel. Der Speicher
  bindet Geräte wie Cookies an einen gesalzenen scrypt-Fingerabdruck.
  Ein geändertes Passwort widerruft beim nächsten Start alle Geräte und
  speichert das sofort. Ohne gültigen Fingerabdruck gibt es keine Übernahme
  alter Geräte. Offline-Abmeldung leert beide Dateien unter `bot.lock`.
- Geräte können nur sich selbst widerrufen. Anlegen, Liste und Widerruf
  anderer Geräte brauchen das Browser-Cookie; die lokale Demo-Sitzung zählt
  dafür ebenfalls. Der Terminal-Schlüssel erhält diese Rechte nicht.
  `/api/logout` und `/api/logout-all` sind für Gerätetokens ausdrücklich
  verboten. Der lokale Terminal-Befehl darf weiterhin alle Zugänge abmelden.
- Geräte-Bearer haben Vorrang vor Cookie und Demo. Ungültige Geräte-Bearer
  fallen niemals auf diese zurück. Sie teilen die Fehlversuchsgrenze mit
  dem Passwort-Login derselben Adresse: zehn Fehlversuche in 15 Minuten,
  danach vor der Tokenprüfung `429`. Tunnel und lokal zählen getrennt.
  Falsche Terminal-Schlüssel erhöhen diesen Zähler nicht.
- Die Herkunftsprüfung entfällt nur für gültige Geräte-Bearer. Host-Prüfung
  und Cloudflare Access bleiben davor bestehen. Ohne Access-Nachweis ist
  über Cloudflare weiterhin kein Zugang möglich; dessen nativer Zugang
  gehört zu #635. Tailscale ist bereits möglich.
- `RequestAuth.source` ist für Geräte `device`, die Live-Sitzung
  `device:<id>`. Die Berechtigung wird gegen den aktuellen Speicher geprüft;
  Widerruf schließt offene Verbindungen und räumt Präsenz auf. Nachrichten,
  Befehle und Entscheidungen gehen bewusst weiter über den vorhandenen
  Kanal `web`; `MessageSource` und die übrigen Kanaltypen wachsen nicht.
- Browser-Sonderrechte bleiben getrennt: kein Telefonhörer, keine Web-Push-
  oder Präsenzverwaltung, keine Aufnahme einer eigenen Stimme und keine
  schreibenden Wizard-, Sprachagentenverwaltungs- oder Gesprächsaufrufe.
  API-Schlüssel sind auch im Heimnetz nur lesbar: Für diese bestehende
  Schutzprüfung gilt bei Gerätezugang `tunneled: true`. Das ist keine
  Behauptung über den tatsächlichen Netzwerkweg.
- Die sofort sichtbare letzte Nutzung wird je Gerät höchstens einmal pro
  Minute auf die Platte geschrieben. Logs enthalten keine Tokenwerte;
  die Geheimnis-Erkennung maskiert auch in Chattext eingefügte Gerätetokens.

Routen, Fehlerfälle und Entwicklungsbetrieb stehen im
[Vertrag für Gerätetokens](../geraetetokens.md).

## Ergänzung vom 28.11.2026: APNs (Issue #636)

Entschieden von: Maintainer.

Geräte-Bearer erhalten genau eine Ausnahme bei der Push-Verwaltung:
`POST/DELETE /api/push/apns` verwaltet nur die eigene native Zustelladresse.
Cookie und Terminal-Schlüssel dürfen diese Route nicht benutzen. Die
Web-Push-Verwaltung und Präsenz bleiben Browsern vorbehalten. Die bestehende
Rückfragen-Route nimmt Knopfantworten mit Geräte-Bearer unverändert an.

APNs-Anmeldungen liegen getrennt von Web Push, gebunden an die Gerätekennung.
Jeder Widerrufsweg entfernt sie ebenfalls; Laden und Versand prüfen zusätzlich
den aktuellen Gerätebestand. Die Browser-Liste unter Benachrichtigungen
verwaltet beide Arten. „Entfernen“ löscht dort ausschließlich die APNs-
Anmeldung, nicht den Zugang der App. Ohne Vorschau keine Knopfbeschriftungen;
jede Knopfantwort verlangt Entsperren. Der vollständige Vertrag steht unter
[APNs](../apns.md).

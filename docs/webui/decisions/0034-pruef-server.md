# 0034 Eigener Prüf-Server für die iPhone-App

Datum: 28.11.2026. Status: angenommen. Entschieden von: Maintainer.

Issue #888 erlaubt für Apples App-Prüfung einen eigenen öffentlichen Server
mit ausschließlich erfundenen Daten. Dies ist eine eng begrenzte Ausnahme
von „Zugriff aus dem Internet“ unter „Nicht im Umfang“ in SPEC.md und den
„Zwei Schlössern“ aus [0014](0014-zugang-von-unterwegs.md). Die SPEC bleibt
unverändert. Normale Installationen brauchen hinter Cloudflare weiterhin
Access und das WebUI-Passwort.

- Eigener Einstieg `scripts/web-review.ts`, ausschließlich Demo-Attrappen,
  kein Bot, Modell, Telegram oder Werkzeug. Kein Zugriff auf die Ablagen
  einer echten Installation. Nicht über `WEB_DEV_DEMO=review` starten.
- Nur `127.0.0.1`, hinter einem eigenen Cloudflare Tunnel auf demselben
  Rechner, mit festem `WEB_PUBLIC_ORIGIN`, etwa `https://review.example`.
  Den Betrieb richtet der Maintainer auf einem eigenen Server ohne echte
  Daten ein. Hostname, DNS, Tunnel und Dienst sind keine Wirkung des Bau-PRs.
- Der explizite Server-Schalter `review: true` ist nur mit `demo: true`
  zulässig. Er entfällt im Bot. Passwort mit mindestens 24 Zeichen auch
  lokal, keine automatische Demo-Sitzung und kein Terminal-Schlüssel.
  Die vorhandene Login-Bremse, Host- und Origin-Prüfung bleiben erhalten.
- Vor dem Laden der Demo verweigert der Einstieg fremde Zugangsdaten in
  `process.env` sowie `.env` und `.env.*` im Arbeits- und Projektordner,
  auch Vorlagen. Zugangsdaten kommen ausschließlich aus einer gesonderten
  EnvironmentFile außerhalb dieser Ordner. Echte Sprache und Push aus
  `web:dev` sind gesperrt.
- Gerätetoken, Teilen und Fragen nutzen die vorhandenen Demo-Wege. APNs
  bleibt ausgeschaltet; die Anmeldung dafür erhält 503. Auch der lokale
  APNs-Demo-Mitschnitt wird nicht öffentlich angeboten. Es wird kein
  echter APNs-Schlüssel eingerichtet.
- Deutsche und englische Beispielgespräche, feste als Demo erkennbare
  Antworten und ein Auslöser für „läuft“. Die WebUI selbst bleibt deutsch.
  Jeder Neustart verwirft Gespräche, Uploads, Inbox, Sitzungen und
  Gerätetoken. Nach 401 muss die App erneut koppeln.
- Kein öffentliches Werbe-Demo und keine echte KI. Logs enthalten weder
  Inhalte noch Zugangsdaten. Betriebsgrenzen und Hinweise für Prüfer stehen
  in der Dokumentation des Prüf-Servers.

# 0028 Aufbewahrung von Verlauf und Ablagen

Datum: 19.11.2026. Entschieden von: Maintainer, mit
Issue #579
und der „Prüfung vor dem Bau“.

## Entscheidung

Die WebUI ergänzt unter Einstellungen → Routinen „Verlauf behalten“:
unbegrenzt (Standard), 12 Monate (feste 365 Tage), 90 Tage. Sie schreibt nur
`retention.history` in `config/settings.json`. Die neue Löschwirkung ist
damit ausdrücklich beauftragt; `SPEC.md` bleibt unverändert.

Die freiwillige Wartung liest die Einstellung frisch unter ihrem
Projektordner. Unlesbare oder ungültige Einstellungen geben keine Löschung
von Verlauf und Uploads frei. Ein Stichtag gilt für den ganzen Lauf.
Die neuen Posten nutzen Probelauf, Sperre, Ergebnis und einmalige Meldung
der vorhandenen Wartung. Sie laufen nie im Bot oder Web-Server.

Die Frist betrifft Datenbanknachrichten samt Abschnitten, Vektoren und
Warteschlange, erledigte einmalige Aufgaben, Upload-Arbeitskopien und
gesendete Web-Anhänge. Fakten und Ziele bleiben. Outbox und vollständig
beendete Job-Ordner bekommen unabhängig davon feste 90 Tage, einschließlich
des ersten echten Laufs ohne Rückfrage. Vorher ist ein Probelauf möglich.
Fehlende Dateien werden im Verlauf als „Datei abgelaufen“ dargestellt.

## Vorsichtige Grenzen

- `data/web` ist Gesprächsspeicher, keine Dateiablage. Seine JSONL-Dateien
  bleiben, weil Wartung und Bot keine gemeinsame Dateisperre besitzen.
- Eine Frist ohne bestätigten aktiven Wartungsdienst erzeugt einen Hinweis
  neben der Einstellung und eine Warnung im Nachtcheck. Die Oberfläche
  verwendet dafür die vorhandene Routinenübersicht; bei unbekanntem Stand
  verspricht sie keine aktive Aufbewahrung. Der Nachtcheck prüft auch cron.
- Der Nachtcheck warnt ab 2 GiB lokalem Platz für `data/`, `logs/` und
  `uploads/` zusammen; diese feste Schwelle konkretisiert das Issue.
- Es gibt keine neue Löschregel für Assets, Wissen, CLI-Sitzungen oder
  Telegram selbst. Alle Bestände und Ausnahmen stehen in
  [Was liegt wo, wie lange](../../aufbewahrung.md).
- Die Wartung liegt bereits in `webui`. Eine Übernahme nach `master` und
  die außerhalb des Repos liegende Seite tybo.ai sind nicht Teil dieses Baus.

# 0012 Dateien im Web-Chat: Büroklammer, Ziehen, Zwischenablage, /b64

Datum: 24.09.2026. Entschieden von: Maintainer.

- Bilder, PDFs und Sprachdateien kommen über Büroklammer, Drag-and-drop und
  **Einfügen aus der Zwischenablage** (Strg/Cmd+V mit einem Screenshot) in den
  Chat. Vor dem Senden stehen sie als kleine Vorschau über dem Eingabefeld und
  lassen sich wieder entfernen; dazu kann Text geschrieben werden.
- **`/b64`** für Geräte, auf denen Bild-Uploads blockiert sind (etwa verwaltete
  Firmengeräte, Konverter `docs/screenshot-to-base64.html`): `/b64` gefolgt vom
  Base64-Code, mit oder ohne `data:image/…;base64,`-Anfang. Der Browser wandelt
  den Code selbst in ein Bild um und behandelt es wie ein eingefügtes Bild. Der
  Base64-Text wird nie als Nachricht gesendet, deshalb gilt die Grenze von
  20.000 Zeichen pro Nachricht dafür nicht, sondern die Größengrenze für Bilder.
  Eingefügter Text, der mit `data:image/` beginnt, wird ebenso erkannt.
- Verarbeitung wie in Telegram (Bildbeschreibung und Asset-Speicher, PDF-Text,
  Transkription), herausgelöst aus den Telegram-Handlern. In Telegram erscheint
  der Anhang gespiegelt im selben Gespräch wie „Du (Web): …".
- Sprachaufnahme direkt im Browser braucht einen sicheren Kontext (HTTPS oder
  localhost). Im Heimnetz über `http://<IP>` geht das nicht; dort nur
  Sprachdateien hochladen. Aufnahme kommt, sobald ein HTTPS-Zugang existiert.

Nachtrag 25.09.2026: Seit Z1 (HTTPS über app.tybo.ai) wird die Aufnahme im Browser gebaut (M4b), mit Knopf nur im sicheren Kontext.

Nachtrag 25.09.2026 (M9): Anhänge und Aufnahme auch in reinen Web-Gesprächen, gleiche Verarbeitung, keine Spiegelung nach Telegram.

Nachtrag 21.11.2026 (Issue #596). Entschieden von: Maintainer.

- Der Browser nimmt zusätzlich DOCX, XLSX, PPTX, CSV und TXT an, auch über
  das Android-Teilen-Ziel. Wie bei PDF gilt die Grenze von 20 MB. Die neuen
  Formate brauchen eine passende Dateiendung; der vom Browser gemeldete
  MIME-Typ genügt nicht. Upload und Medien-Kern prüfen mit demselben Namen.
- Office-Dateien brauchen einen ZIP-Kopf am Dateianfang, ein vollständiges
  Verzeichnis und passende lokale Einträge. `[Content_Types].xml` und genau
  der zur Endung gehörige Hauptteil müssen vorhanden und nicht leer sein.
  Die Prüfung liest nur die ZIP-Struktur, entpackt nichts und führt keine
  XML-Inhaltsprüfung aus. Mehrdeutige oder widersprüchliche Archive, Makros
  (`vbaProject.bin`), verschlüsselte Archive und ZIP64 bleiben gesperrt.
- CSV und TXT haben keine eindeutige Inhaltskennung. Deshalb gilt als Text:
  passende Endung, nicht leer, keine andere bekannte Mediensignatur, kein
  MZ-Kopf, keine NUL-Bytes oder Binärsteuerzeichen außer TAB, CR und LF.
  Windows-1252 bleibt für CSV aus deutschem Excel erlaubt. UTF-16 wird vor
  der MP3-Erkennung abgelehnt, mit Hinweis auf erneutes Speichern als UTF-8.
  HTML- und SVG-Dateien mit ihren eigenen Endungen bleiben gesperrt;
  umbenannter HTML-Quelltext kann diese Textregel erfüllen. Dokumente werden
  ausschließlich als Anhang mit `application/octet-stream` und `nosniff`
  ausgeliefert, auch bei einer angeforderten Inline-Ansicht.
- Die Signaturerkennung für bisherige Bilder, PDF, Audio und Video bleibt
  erhalten, auch ohne Dateinamen. Namenlose Office- und Textdateien werden
  abgelehnt. Der bestehende Namensschutz kürzt auf 120 Zeichen; geht die
  Endung verloren, muss der Nutzer die Datei kürzer benennen. Der Hinweis
  bei einem abgelehnten Typ nennt das Speichern als PDF und nur bei
  eingerichtetem Telegram auch das Senden über Telegram.
- Der Motor erhält wie bei Telegram den Pfad zur unveränderten Datei und
  die Kennzeichnung als fremder Inhalt für das Merk-Tor. Ob er Office lesen
  kann, hängt von seinen Werkzeugen ab; Ersatzmodelle mit eingeschränkten
  Werkzeugen können das nicht. Keine Umwandlung durch tybo und keine
  Office-Vorschau im Verlauf, nur Name und Download.

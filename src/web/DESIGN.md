---
name: tybo WebUI
description: Browser-Zugang zu tybo, vertraut wie ChatGPT und Telegram Desktop, ruhig, hell und dunkel nach Geräteeinstellung oder eigener Wahl.
colors:
  accent: "#1f6fd6"
  accent-ink: "#ffffff"
  bg: "#ffffff"
  sidebar: "#f5f6f8"
  raised: "#ffffff"
  ink: "#1a1c20"
  muted: "#5c626c"
  placeholder: "#6b717b"
  line: "#e4e6ea"
  hover: "#eceef1"
  active: "#e2e9f5"
  bubble: "#e8effb"
  bubble-ink: "#14233a"
  code: "#f4f5f7"
  error: "#b42318"
  error-bg: "#fdf1f0"
  error-line: "#f3c9c4"
  agent-general: "#cf6a2e"
  agent-research: "#0f8b7f"
  agent-cto: "#7357c6"
  agent-coo: "#9a7a14"
  agent-finance: "#3b8540"
  agent-strategy: "#b0409f"
  agent-content: "#0e7490"
  agent-critic: "#c0392b"
  accent-dark: "#5b9bf0"
  accent-ink-dark: "#0d1726"
  bg-dark: "#1f2023"
  sidebar-dark: "#18191b"
  raised-dark: "#27292d"
  ink-dark: "#e7e8eb"
  muted-dark: "#a2a7b0"
  placeholder-dark: "#8c929c"
  line-dark: "#303237"
  hover-dark: "#2a2c30"
  active-dark: "#25324a"
  bubble-dark: "#283548"
  bubble-ink-dark: "#e6eefb"
  code-dark: "#17181a"
  error-dark: "#f2877d"
  error-bg-dark: "#3a2220"
  error-line-dark: "#5a302c"
  agent-general-dark: "#f0a070"
  agent-research-dark: "#3cc2b3"
  agent-cto-dark: "#a28cf0"
  agent-coo-dark: "#d8b64a"
  agent-finance-dark: "#74c07a"
  agent-strategy-dark: "#e08ad4"
  agent-content-dark: "#4cc3dc"
  agent-critic-dark: "#ef7b6f"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.01em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
  content-h1:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.375rem"
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  content-h2:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.1875rem"
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  content-h3:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.0625rem"
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  body-reading:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.65
  body-small:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.5
  meta:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
  wordmark:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
    letterSpacing: "-0.01em"
  mono:
    fontFamily: "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.875em"
    lineHeight: 1.5
rounded:
  code: "0.3rem"
  sm: "0.6rem"
  md: "0.75rem"
  bubble: "1.15rem"
  composer: "1.5rem"
  pill: "999px"
  round: "50%"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  xl: "1.5rem"
  message-gap: "1.75rem"
  column: "47.5rem"
  sidebar-width: "17.5rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    padding: "0.75rem 1rem"
  button-send:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.round}"
    size: "2.25rem"
  button-send-disabled:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.placeholder}"
    rounded: "{rounded.round}"
    size: "2.25rem"
  button-stop:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.bg}"
    rounded: "{rounded.round}"
    size: "2.25rem"
  button-new-chat:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body-small}"
    rounded: "{rounded.sm}"
    padding: "0.6rem 0.65rem"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.body-small}"
    rounded: "{rounded.sm}"
    padding: "0.55rem 0.6rem"
  button-quiet-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.ink}"
  button-choice-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.body-small}"
    rounded: "{rounded.sm}"
    padding: "0.55rem 0.6rem"
  button-icon:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    size: "2.5rem"
  input-text:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0.75rem 0.9rem"
  composer-box:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.composer}"
    padding: "0.35rem 0.35rem 0.35rem 1rem"
  conversation-item:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body-small}"
    rounded: "{rounded.sm}"
    padding: "0.5rem 0.6rem"
  conversation-item-hover:
    backgroundColor: "{colors.hover}"
  conversation-item-active:
    backgroundColor: "{colors.active}"
  agent-chip:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.15rem 0.6rem 0.15rem 0.5rem"
  bubble-user:
    backgroundColor: "{colors.bubble}"
    textColor: "{colors.bubble-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "0.6rem 0.95rem"
  message-error:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error}"
    rounded: "{rounded.md}"
    padding: "0.6rem 0.9rem"
  message-note:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "0.3rem 0.75rem"
  activity-line:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "0.35rem 0.7rem 0.35rem 0.6rem"
  code-block:
    backgroundColor: "{colors.code}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.md}"
    padding: "0.8rem 1rem"
---

# Design System: tybo WebUI

## Overview

**Creative North Star: "Der vertraute Schreibtisch"**

Die WebUI sieht absichtlich aus wie ein Werkzeug, das man schon kennt: links die Gesprächsliste wie in Telegram Desktop, rechts der Chat wie in ChatGPT. Das System verweigert eine eigene Effekt-Welt. Es besteht aus neutralem Grau, einer einzigen ruhigen blauen Akzentfarbe, der Systemschrift des Geräts, feinen 1-px-Linien und einer runden Eingabebox. Der Dunkelmodus ist ein gleichwertiges Anthrazit, kein invertiertes Hell; standardmäßig folgen beide Modi `prefers-color-scheme`, der Schalter System / Hell / Dunkel unter Einstellungen → Gerät legt einen Modus pro Browser fest.

Charakter trägt nur, was Information trägt: die Agentenfarben (ein Punkt pro Agent), die einklappbare Statuszeile eines laufenden Turns und kleine Details wie der Senden-Knopf, der zum Stopp wird. Die Dichte ist die eines Chat-Werkzeugs, nicht die einer Landingpage: 16 px Grundschrift, eine Lesespalte von 760 px, großzügige 1.75rem Abstand zwischen Nachrichten, sonst kompakt.

Bewegung gibt es genau zweimal: Nachrichten blenden ein, die Schublade gleitet. Alles andere (Chevron, Hover, Senden/Stopp) wechselt sofort ohne Übergang. Unter `prefers-reduced-motion: reduce` entfallen auch die beiden Bewegungen.

**Key Characteristics:**
- Eine Akzentfarbe (ruhiges Blau), alles andere neutral grau bzw. anthrazit
- Agentenfarben als einziger Farbcharakter, immer als 0.5rem-Punkt neben dem Namen
- Systemschrift, keine Webfonts, kein Display-Schnitt
- Flach: Tiefe über Tonflächen und 1-px-Linien, nur zwei Schatten im ganzen System
- Hell und dunkel vollwertig, Standard nach Geräteeinstellung, unter Einstellungen → Gerät umschaltbar
- Zustand sichtbar: Statuszeile, Verbindungsbalken, Senden/Stopp am selben Ort

## Colors

Neutrales Grau mit einem einzigen ruhigen Blau als Handlungsfarbe; die acht Agentenfarben sind Kennzeichen, keine Dekoration. Jeder Farbtoken existiert zweimal (hell und `-dark`); im Code heißen sie gleich. Die dunklen Werte stehen in `style.css` zweimal: auf `:root[data-theme="dark"]` (Wahl „Dunkel") und im `@media (prefers-color-scheme: dark)`-Block auf `:root:not([data-theme="light"])` (System dunkel, solange nicht „Hell" gewählt ist). `tests/web-theme-css.test.ts` prüft, dass beide Blöcke gleich sind; neue dunkle Werte gehören in beide. `data-theme` setzt `public/theme.js` im `<head>` vor dem ersten Zeichnen, samt `color-scheme` und `theme-color`.

### Primary
- **Ruhiges Arbeitsblau** (accent / accent-dark): Primärknopf beim Login, Senden-Knopf, Fokusring (2 px, Abstand 2 px), Links, Textcursor, Punkt der Statuszeile, Textauswahl (24 % gemischt) und der Rahmen der Eingabebox bei Fokus (55 % in die Linienfarbe gemischt). Text darauf ist `accent-ink`: weiß im Hellen, fast schwarzes Blau im Dunkeln.

### Secondary
- **Agentenpalette** (agent-general Orange, agent-research Petrol, agent-cto Violett, agent-coo Ocker, agent-finance Grün, agent-strategy Magenta, agent-content Cyan, agent-critic Rot; jeweils mit aufgehellter `-dark`-Variante): kennzeichnet, welcher Agent spricht bzw. ein Gespräch besitzt. Zugeordnet über das Attribut `data-agent`, das die Variable `--agent` setzt; unbekannte Agenten fallen auf General zurück, fehlt `--agent` ganz, auf `muted`.

### Neutral
- **Papierweiß / Anthrazit** (bg / bg-dark): Hauptfläche mit Verlauf und Kopfzeile. Auch `theme-color` der Browserleiste (bei System je nach Media-Abfrage, bei fester Wahl beide Tags auf denselben Wert).
- **Leisegrau der Seitenleiste** (sidebar / sidebar-dark): eine Stufe vom Hauptbereich abgesetzt; im Dunkeln dunkler als der Hauptbereich.
- **Erhabene Fläche** (raised / raised-dark): Eingabebox, Passwortfeld, Knopf "Neues Gespräch".
- **Tinte** (ink / ink-dark): Fließtext, Titel; zugleich Fläche des Stopp-Knopfs.
- **Gedämpft** (muted / muted-dark): Agentennamen, Metazeilen, Gruppenlabels, Icons in Ruhe, Statuszeile, Fortschrittsliste, Tabellenkopf-Linie.
- **Platzhalter** (placeholder / placeholder-dark): nur Platzhaltertext und das Pfeil-Icon des deaktivierten Senden-Knopfs.
- **Haarlinie** (line / line-dark): alle Trennlinien und Rahmen, 1 px.
- **Schwebeton** (hover / hover-dark): Hover-Fläche, außerdem Hintergrund von Agent-Chip, Verbindungsbalken, Hinweis-Schritt und deaktiviertem Senden.
- **Auswahlblau** (active / active-dark): nur das aktuell geöffnete Gespräch in der Liste.
- **Blasenblau** (bubble, bubble-ink und ihre `-dark`-Varianten): ausschließlich die Nutzerblase.
- **Codegrau** (code / code-dark): Inline-Code, Codeblöcke, Zitate.
- **Fehlerrot** (error, error-bg, error-line und `-dark`): Fehlernachricht im Verlauf und Login-Fehlertext, Meldungen im Menü. Einzige Fläche in Rot: der Knopf „Endgültig löschen" für Topics (Issue #30). Einziger roter Punkt: das offene Mikrofon, also die laufende Sprachaufnahme (Issue #109) „Hört zu" im Sprechmodus (Issue #250) und das offene Mikrofon am Telefonhörer (Issue #258). Nie für den Stopp auf eigenen Wunsch.

### Farbpaletten (Issue #1055)
Die Werte oben sind die Standardpalette. Im Reiter „Farben“ der Einstellungen wählt der Nutzer „Automatisch“ (Standard) oder eine von neun Paletten: Standard, tybo Orange, Wald und Rot, Orchidee, Poseidon, Mitternacht und Gold, Aubergine, Nachtgrün, Hoher Kontrast. Die Wahl liegt beim Server (`GET/PUT /api/appearance`, Datei `<dataDir>/appearance.json`) und gilt so auf allen Geräten; `localStorage` (`tybo-palette`) hält eine Kopie, damit die Palette vor dem ersten Zeichnen steht. `public/theme.js` gleicht beim Laden und beim Sichtbarwerden ab.
- **Ableitung statt Handarbeit:** Jede Palette hat drei Grundfarben (dunkel: Grund im Dunkelmodus und Tinte im Hellmodus; hell: Papier im Hellmodus und Text im Dunkelmodus; Akzent), manche eine Zweitfarbe für Flächen. `theme.js` leitet daraus für hell und dunkel `bg`, `sidebar`, `raised`, `hover`, `active`, `bubble`, `bubble-ink`, `line`, `code`, `ink`, `muted`, `placeholder`, `accent`, `accent-ink`, `accent-text`, `accent-text-raised` und `error` ab und hebt Schrift so weit an, bis WCAG AA reicht (Text 4,5:1, Fokus und Symbole 3:1, Hoher Kontrast 7:1). Helle Akzente (Gold, Pink, Mandarine) bekommen dunkle Schrift auf Knöpfen und im Hellen eine dunklere Stufe als Schriftfarbe.
- Die Werte setzt `theme.js` als Eigenschaften direkt an `<html>` (CSSOM, mit der Content-Security-Policy verträglich), dazu `data-palette="<kennung>"`, und zieht sie beim Wechsel von Hell/Dunkel und der Geräteeinstellung nach. Die Standardpalette setzt nichts an `<html>`, dort gilt `style.css` unverändert.
- `accent-text` ist Akzent als Schrift, Fokusring, Textcursor und kleine Marke; im Standard gleich `accent`. Auf Flächen über dem Grund (Seitenleiste, Nutzerblase, Eingabe, Karten) gilt die angehobene Stufe `accent-text-raised` (Regel `:root[data-palette] :is(...)` in `style.css`).
- **Saisonpalette:** Bei „Automatisch“ gilt bis 15.1.2027 einschließlich (23:59 Uhr Berlin) „Wald und Rot“ (Issue #1052), danach von selbst wieder der Standard, ohne Deploy und ohne Neustart (beim Laden, beim Sichtbarwerden und per Zeitgeber). Eine ausdrückliche Wahl gilt unabhängig von der Saison. „Wald und Rot“ behält die Werte aus #1052: Kaminrot `#b3121e` nur als Fläche mit weißer Schrift, als Schrift `#e5484d` auf dem Grund und `#f17377` auf Waldgrün.
- **Favicon:** je Palette eine Kachel in der Akzentfarbe, Winkel und t in Creme oder Fast-Schwarz, je nachdem, was mindestens 3:1 erreicht (`scripts/web-icons.ts`, `favicon-<kennung>.svg`). Ausnahme „Wald und Rot“: wie auf tybo.ai und in der iPhone-App rote Kachel, Winkel Creme, t Fast-Schwarz, auch im dunklen System (Entscheidung vom 9.12.2026, das t liegt bewusst unter 3:1). Standard und tybo Orange nutzen `favicon.svg`. Manifest-Symbole und `apple-touch-icon` bleiben orange.
- Mit einer Palette gilt die Eine-Stimme-Regel mit deren Akzent statt Blau; Fehlerrot bleibt (angehoben, wo es auf dem Grund nicht reicht).
- `tests/web-palette.test.ts` prüft Saison, Wahl, Ableitung und die Kontraste jeder Palette; eine Palette, die dort nicht besteht, gehört nicht in die Auswahl.

### Named Rules
**Die Eine-Stimme-Regel.** Blau heißt "hier handelst du" oder "hier ist Fokus". Keine blauen Flächen, Überschriften oder Dekorationen; die einzige blaue Fläche in Ruhe ist der Senden-Knopf.

**Die Punkt-Regel.** Agentenfarben erscheinen nur als 0.5rem-Kreis neben einem Agentennamen (Antwortkopf, Gesprächsliste, Kopfzeilen-Chip). Der Name selbst bleibt `muted`; Agentenfarbe wird nie Textfarbe, Fläche oder Rahmen. So trägt die Farbe keine Lesbarkeitslast.

**Die Kein-Rot-für-Absicht-Regel.** Rot ist Fehlern vorbehalten. Ein vom Nutzer ausgelöster Stopp ("Abgebrochen.") wird als ruhige graue Pillen-Notiz gezeigt. Ausnahmen: das endgültige Löschen eines Telegram-Topics (Issue #30), weil es nicht umkehrbar ist, und der stehende 0.625rem-Punkt für ein offenes Mikrofon: während einer laufenden Sprachaufnahme (Issue #109) und im Sprechmodus, solange er zuhört (Issue #250; mit der Kopfhörer-Einstellung auch während der Antwort, weil das Mikrofon dann offen bleibt) und am Telefonhörer, solange das Mikrofon offen und nicht stumm ist, auch während tybo spricht (Issue #258). Rot zeigt dort ein offenes Mikrofon an, wie überall auf Geräten üblich; der Punkt steht still, er blinkt nicht und hat keine Bewegung, damit `prefers-reduced-motion` nichts abschalten muss. In allen anderen Zuständen des Sprechmodus ist der Punkt grau (`placeholder`).

## Typography

**Body Font:** Systemschrift (`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif`)
**Mono Font:** `ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace`

**Character:** Die Schrift des Geräts, damit die Oberfläche sich wie eine native App anfühlt. Hierarchie entsteht über Gewicht (400, 500, 600, 650, 700) und wenige Größenstufen, nicht über eine zweite Familie.

### Hierarchy
- **Wortmarke** (700, 1.0625rem, -0.01em; auf dem Login 1.75rem): der Produktname (tybo, aus `src/brand.ts`) oben in der Seitenleiste und als Login-Überschrift. Reiner Text, kein Logo in der Oberfläche; das Zeichen von tybo.ai („Prompt-t“: Quadrat in Orange `#EA5B1C`, links ein Eingabezeichen `>` in Creme `#ECE8DE`, rechts ein kleines t in Fast-Schwarz `#141311`, beide in derselben Strichstärke mit runden Enden) erscheint nur als Tab-Symbol `/favicon.svg` (Kleinschnitt mit fetterem Strich, Stamm, Querstrich und Fuß auf ganzen Pixeln bei 16 und 32 px; im dunklen System Quadrat Creme, Winkel Orange, t unverändert), als Home-Bildschirm-Symbol `/apple-touch-icon.png` (180 px, randlos, ohne durchsichtige Pixel) und als App-Symbol der installierbaren Web-App (Issue #224): `/icon-192.png` und `/icon-512.png` im Standardschnitt (abgerundetes Quadrat, Ecken durchsichtig), `/icon-maskable-512.png` randlos mit dem orangen Quadrat als Fläche; in den randlosen Symbolen ist das Zeichen auf gut 91 % verkleinert, damit es in der sicheren Zone liegt (Kreis mit 80 % Durchmesser). Das Zeichen nutzt die Farben der Oberfläche (Akzent, Creme, Grund), bringt aber keine neuen Tokens mit. Alle fünf Dateien rechnet `scripts/web-icons.ts`; nie von Hand bearbeiten.
- **Headline** (600, 1.5rem, -0.01em): nur der Leerzustand "Womit kann ich helfen?".
- **Title** (600, 1rem): Gesprächstitel in der Kopfzeile, einzeilig mit Auslassung.
- **Antwort-Überschriften** (h1 1.375rem, h2 1.1875rem, h3 1.0625rem, h4 1rem; Zeilenhöhe 1.3, -0.01em, `text-wrap: balance`): nur innerhalb gerenderter Antworten.
- **Body** (400, 1rem, 1.5): Grundschrift, Nutzerblase, Eingabe.
- **Lesetext** (400, 1rem, 1.65): Antwortinhalt; Absätze und Listen mit 0.9rem Abstand, `strong` in 650.
- **Body small** (0.9375rem): Gesprächstitel in der Liste, Seitenleisten-Knöpfe, Tabellen, Leerzustandstext.
- **Label** (600, 0.8125rem): Agentenname im Antwortkopf; der Agent-Chip nutzt dieselbe Größe in 500.
- **Meta** (0.75rem): Agentenzeile unter Gesprächstiteln; in 600 als Gruppenlabel ("Web-Gespräche").
- **Mono** (0.875em relativ): Inline-Code und Codeblöcke.

### Named Rules
**Die Lesespalten-Regel.** Lange Antworten stehen in 1.65 Zeilenhöhe in einer Spalte von höchstens 47.5rem. Tabellen nutzen `tabular-nums`; Codeblöcke und breite Tabellen scrollen in sich, nie die Seite.

## Layout

Zwei Spalten ab 56rem: feste Seitenleiste (17.5rem) links, Hauptbereich rechts mit Kopfzeile, Verlauf und Eingabe. Verlauf und Eingabebox sind auf dieselbe zentrierte Spalte (`--column`, 47.5rem) begrenzt, damit Text und Eingabe fluchten.

Unter 56rem wird die Seitenleiste zur Schublade (höchstens 86vw breit), die mit 220 ms von links gleitet und einen Scrim darüber legt. Geschlossen ist sie `visibility: hidden`, also für Tastatur und Screenreader unerreichbar. Das Menü-Icon in der Kopfzeile und das Schließen-Icon in der Schublade tragen `mobile-only` und verschwinden am Desktop.

Die Seite scrollt nie als Ganzes (`body.app` ist fest positioniert, `100dvh` hoch, `overflow: hidden`); nur der Verlauf und die Gesprächsliste scrollen. Safe-Area-Insets werden oben (Kopfzeile, Seitenleiste), unten (Eingabe, Seitenleiste, Einstellungen) und seit Issue #229 auch links und rechts (Querformat mit Kamera-Aussparung: Kopfzeile, Seitenleiste, Verlauf, Eingabe, Einstellungen, Menü der Kopfzeile, Login und Offline-Seite) respektiert.

**Handy als App (Issue #229).** Bildschirmtastatur: `interactive-widget=resizes-content` im Viewport lässt Chrome auf Android das Layout verkleinern; auf iOS setzt `app.js` aus `visualViewport` die Variablen `--app-height` und `--app-top`, solange die Tastatur offen ist, und begrenzt damit `body.app` auf den sichtbaren Bereich. Stand der Verlauf unten, bleibt er unten, sonst bleibt die Leseposition; keine eigene Bewegung. Unter 56rem hat die Schublade Verlaufseinträge: Zurück schließt die offene Schublade, aus einem Gespräch führt Zurück in die Gesprächsliste (offene Schublade), erst danach verlässt Zurück die App. Wischen vom linken Rand (erste 20 px, mindestens 60 px weit, vor allem waagrecht) öffnet die Schublade, Wischen nach links schließt sie; es gibt kein Mitziehen, die Schublade gleitet wie beim Tipp auf das Menü (mit `prefers-reduced-motion` ohne Gleiten). Auf Code-Blöcken, Tabellen und Eingaben beginnt kein Wisch, der Verlauf selbst reagiert nicht auf Wischen.

Abstände laufen in rem auf einer lockeren Leiter: 0.25, 0.5, 0.75, 1, 1.5rem, dazu 1.75rem zwischen Nachrichten und 1.5rem vor der Statuszeile. Spaltenpolster: 1.25rem/1rem am Handy, 1.75rem/1.5rem am Desktop.

**Die Daumen-Regel.** Unter 56rem wachsen Senden, Stopp und Statuszeile auf 2.75rem Zielgröße; Icon-Knöpfe sind überall 2.5rem.
Alle runden Knöpfe der Eingabebox behalten am Handy ihre 2.75rem Tippfläche.
Beim Tippen entsteht mehr Breite durch das Ausblenden der Sprach-Startknöpfe,
ohne kleinere Tippflächen (Issue #593).

## Elevation & Depth

Das System ist flach. Tiefe entsteht über Tonflächen (Seitenleiste eine Stufe abgesetzt, `raised` für Bedienflächen) und 1-px-Haarlinien. Es gibt genau zwei Schatten: einen weichen unter der Eingabebox und einen breiten unter der geöffneten Schublade, der am Desktop entfällt.

### Shadow Vocabulary
- **Eingabe-Schwebe** (`box-shadow: 0 2px 10px rgba(20, 24, 31, 0.07)`; dunkel `0 2px 12px rgba(0, 0, 0, 0.35)`): nur die Eingabebox, als Token `--shadow`.
- **Schubladen-Schatten** (`box-shadow: 0 0 40px rgba(0, 0, 0, 0.2)`): nur die geöffnete Seitenleiste am Handy, zusammen mit dem Scrim (`--scrim`).

### Named Rules
**Die Linie-statt-Schatten-Regel.** Karten, Listen, Blasen und Knöpfe haben keinen Schatten. Wer eine Fläche absetzen will, nimmt `line`, `hover` oder `raised`.

## Shapes

Weich, aber nicht verspielt. Die Radien wachsen mit der Größe der Form: 0.3rem für Inline-Code, 0.6rem für Listeneinträge, Icon-Knöpfe, Zitate und Hinweise, 0.75rem für Felder, Primärknopf, Codeblöcke und Fehlerkästen, 1.15rem für die Nutzerblase, 1.5rem für die Eingabebox. Der Build streut diese Mittelstufe leicht (0.55rem Gesprächseintrag und leiser Knopf, 0.6rem Icon-Knopf, 0.65rem "Neues Gespräch"); normativ ist 0.6rem, neue Komponenten nehmen diesen Wert. Pillen (999px) für alles, was ein Zustand ist: Agent-Chip, Statuszeile, Stopp-Notiz. Kreise (50 %) für Senden, Stopp und alle Punkte.

Die Nutzerblase hat eine kleinere Ecke unten rechts (`1.15rem 1.15rem 0.35rem 1.15rem`), der Ansatz zeigt zum Absender. Antworten haben keine Blase und keinen Rahmen.

Icons sind inline SVG im 24er-Raster, Kontur 1.8 (in runden Knöpfen 2.2), runde Enden, 1.25rem Standardgröße, Farbe per `currentColor`. Das Stopp-Icon ist das einzige gefüllte.

## Components

### Buttons
Zurückhaltend und vertraut; nur der Handlungsknopf bekommt Farbe.
- **Primär** (Login "Anmelden"): Akzentfläche, Radius 0.75rem, 600. Hover hellt per `filter: brightness(1.08)` auf, sofort ohne Übergang; deaktiviert 60 % Deckkraft.
- **Senden / Stopp:** ein runder Knopf von 2.25rem (Handy 2.75rem) rechts in der Eingabebox. Während ein Turn läuft, wird Senden ausgeblendet und Stopp an derselben Stelle gezeigt: Tintenfläche mit gefülltem Quadrat. Wartet der Turn auf die Antwort zu einer Freigabe-Frage, stehen beide nebeneinander: Senden für die Antwort, Stopp zum Abbrechen. Senden ohne Text ist `hover`-grau mit Platzhalter-Icon.
- **Neues Gespräch:** Rahmen `line`, Fläche `raised`, Stift-Icon in `muted`, 500.
- **Leise Knöpfe** (Abmelden) und **Icon-Knöpfe** (Menü, Schließen): ohne Fläche, `muted`; Hover füllt `hover` und färbt auf `ink`.
- **Fokus:** überall derselbe 2-px-Akzentring mit 2 px Abstand (`:focus-visible`), im Passwortfeld 1 px Abstand. Ausnahme Gesprächstitel: Der Ring liegt mit `outline-offset: -2px` vollständig im Titelknopf, damit die kürzende Überschrift keine Seite abschneidet.

### Chips
- **Agent-Chip** (Kopfzeile, neben dem Gesprächstitel): Pille in `hover`, Text `muted` 0.8125rem/500, davor der Agentenpunkt. Leer wird er ausgeblendet.
- **Motor-Pille** (Issues #675/#676, Kopfzeile rechts neben dem Agent-Chip): immer sichtbar, Pille mit Haarlinie `line`, ohne Fläche und ohne Punkt, Text `muted` 0.8125rem/500, kein Umbruch. Sie zeigt die nächste antwortende Stufe, bei Ersatz mit „· springt ein“, bei fehlender Stufe „Kein Motor frei“. Ohne Vorschau steht der eingestellte Motor da. `data-engine` nennt den antwortenden Motor, bei keiner freien Stufe ist es leer. `title` und eine versteckte Live-Zeile (`role="status"`, auch `aria-describedby`) erklären Zustand, Grund und Zeit in der Zeitzone des Bots. Die Pille ist ein Knopf mit `aria-haspopup="menu"` und `aria-expanded`; ihr zugänglicher Name bleibt der sichtbare Text. Die Trefferfläche ist mindestens 44 px hoch, ohne die Kopfzeile zu erhöhen. Das Menü sitzt direkt darunter: Fläche `raised`, Haarlinie `line`, kein Schatten und keine Bewegung. Oben steht der Zustandssatz, darunter mindestens 44 px hohe `menuitemradio`-Zeilen (Name links, Zustand rechts, Hinweise darunter), unten „Reihenfolge und Limits“. Gesperrte Motoren bleiben neutral und wählbar, nicht bereite sind `aria-disabled`. Escape, Klick daneben und Auswahl schließen das Menü und geben den Fokus an die Pille zurück; Pfeile, Pos1 und Ende bewegen den Fokus. Beim Aktualisieren bleibt er in derselben Zeile. Unter 40rem stehen Agent und Motor gemeinsam in einer zweiten Kopfzeilen-Reihe; das Claude-Modell bleibt dann im vollständigen Zustandstext, Name und Zusatz werden nie abgeschnitten. Der Titel hat mindestens 4rem Platz und wird gekürzt. Sperren sind neutral, ohne Rot, neue Farbe oder Bewegung. Das Ereignis `engine` aktualisiert die Anzeige ohne Neuladen.

### Inputs / Fields
- **Passwortfeld:** Rahmen `line`, Fläche `raised`, Radius 0.75rem, 1rem Schrift; Fokus über den Akzentring.
- **Eingabebox:** Pillenform mit Radius 1.5rem, Rahmen `line`, Fläche `raised`, Eingabe-Schwebe. Die Textarea selbst ist randlos und wächst bis 8 Zeilen. Fokus färbt den Rahmen der Box leicht blau, kein Ring.
- **Eingabe am Handy (Issue #593):** Unter 56rem heißt der Platzhalter „Nachricht“, auch ohne gewähltes Gespräch. Enthält das Feld mehr als Leerraum, verschwinden Mikrofon, „Sprechen“ und „Telefonhörer“ sofort per `hidden`, auch aus Tabfolge und Zugänglichkeitsbaum. Büroklammer und Senden bleiben im normalen Schreibzustand, bei laufender Antwort gilt weiter die Regel für Senden/Stopp. Nach dem Leeren kehren die verfügbaren Startknöpfe zurück. Aufnahmezeile und laufende Sprachbereiche bleiben bedienbar. Fokus im Feld bleibt dort; wird ein fokussierter Startknopf durch einen eingesetzten Entwurf oder einen Fensterwechsel ausgeblendet, geht der Fokus ins Feld. Erst nach dem Sichtbarkeitswechsel wird die Feldhöhe gemessen. Kein Übergang; am Desktop bleiben Startknöpfe und Platzhalter wie bisher.
- **Büroklammer am Handy** (Issue #229): Auf Touch-Geräten (`pointer: coarse`) öffnet die Büroklammer ein kleines Menü über sich, gebaut wie das Menü der Kopfzeile (Fläche `raised`, Haarlinie `line`, Radius 0.75rem, 0.25rem Innenabstand, kein Schatten), links an der Eingabebox ausgerichtet. Zwei leise Knöpfe in `ink` mit Symbol (Kamera, Büroklammer), je 2.75rem hoch: „Foto aufnehmen" (Feld mit `capture="environment"`, öffnet die Kamera) und „Datei wählen" (wie bisher). Escape, Tipp daneben oder eine Wahl schließt es. Am Rechner öffnet die Büroklammer direkt die Dateiwahl. Keine Bewegung.
- **Geteilt** (Issue #229): Kommen Inhalte aus dem Teilen-Menü (Android), steht über den Anhängen eine leise Zeile in 0.8125rem `muted` („Geteilt: 1 Bild, Text"), rechts der leise Knopf „Anderes Gespräch" (am Handy 2.75rem hoch). Nach dem Tipp ergänzt die Zeile „Gespräch in der Liste wählen." und die Liste öffnet sich. Liegt der Inhalt noch in keinem Gespräch, heißt es „Noch in keinem Gespräch." und der Knopf „Gespräch wählen". Abgewiesene Dateien nennt der Hinweis über den Anhängen im Fehlerstil. Nach dem Senden ist die Zeile weg. Keine neue Farbe, keine Bewegung.
- **Sprachaufnahme** (Issue #109): Mikrofon als runder Knopf wie die Büroklammer (`muted`, Hover `hover`/`ink`), rechts vor Senden. Nur im sicheren Kontext (HTTPS, localhost) mit Mikrofon und MediaRecorder und nur, wo Anhänge gehen; sonst gibt es ihn nicht. Während der Aufnahme ersetzt eine Zeile Feld, Büroklammer, Mikrofon und Senden: stehender roter Punkt (0.625rem, `error`, siehe Kein-Rot-für-Absicht-Regel), „Aufnahme" in 0.875rem `muted`, die Zeit mm:ss in `ink` mit `tabular-nums`, rechts „Verwerfen" als leise Pille und „Stopp" als Pille in `ink` mit Text `bg` (wie der Stopp-Knopf). Am Handy alles 2.75rem hoch. Nach dem Stopp wird die Aufnahme ein Anhang-Chip mit Noten-Symbol, Dauer und Größe, dazu ein Icon-Knopf „Aufnahme abspielen"/„Pause" in der Größe von Entfernen. Keine Bewegung.

### Sprechmodus (Issue #250)
Nur vorhandene Farben und Bausteine, keine Bewegung. Der Zustand steht immer als Text da, nie nur als Farbe.
- **Knopf „Sprechen":** runder Knopf wie das Mikrofon der Aufnahme (`muted`, Hover `hover`/`ink`), rechts daneben und vor Senden. Inline SVG aus fünf senkrechten Strichen (Tonspur), Kontur 1.9; Name für Screenreader „Mit <Name> sprechen". Am Handy 2.75rem. Es gibt ihn nur, wenn ein Sprechmodus bereit ist (`GET /api/voice`) und der Browser ihn kann (sicherer Kontext, Mikrofon, AudioContext mit AudioWorklet, zum Vorlesen speechSynthesis bzw. ein Audio-Element); sonst fehlt er ganz. Gesperrt (halbe Deckkraft) ohne Gespräch, im geschlossenen Topic, beim Senden und während einer Aufnahme; während der Aufnahmezeile steht er nicht da. Läuft der Sprechmodus, ist umgekehrt die Aufnahme gesperrt.
- **Bereich:** Solange der Modus läuft, ersetzt ein Bereich die Eingabebox (gleiche Spaltenbreite, Haarlinie, Fläche `raised`, Radius 1.4rem, der Schatten der Eingabebox; er steht an ihrer Stelle, kein weiterer Schatten). Der Verlauf darüber bleibt sichtbar und bedienbar; erkannter Text und Antwort erscheinen dort als normale Nachrichten. Aufbau von oben: eine Zeile mit Punkt (0.625rem), Zustand in 0.9375rem/600 `ink`, beim Denken daneben der jüngste Schritt der Statuszeile in 0.875rem `muted` (eine Zeile, abgeschnitten), rechts der Pegel. Darunter der Hinweis in 0.875rem `ink` (`role="status"`), dann höchstens zwei Zeilen „Du: …" (zuletzt Erkanntes) und „<Name>: …" (Anfang der Antwort) in 0.875rem `muted`, je auf zwei Zeilen begrenzt. Unten rechts die Knöpfe als Pillen wie in der Aufnahmezeile: „Pause" bzw. „Weiter" leise, „Auflegen" in `ink` mit Text `bg`. Der Bereich ist fokussierbar (`role="group"`, Name „Sprechmodus") und bekommt beim Start den Fokus.
- **Zustände als Text:** „Mikrofon wird freigegeben …", „Hört zu", „Verstehe …", „Denkt …", „Spricht", „Nichts verstanden", „Wartet", „Pausiert", „Fehler". Hinweise darunter in ganzen Sätzen, etwa „In diesem Gespräch läuft schon eine Antwort. Nichts gesendet.", „Wieder frei. Sprich noch einmal.", „Längste Äußerung erreicht, gesendet.", „Keine Antwort zum Vorlesen. Siehe Verlauf.", „Das kann je nach Motor dauern.", „Vorlesen fehlgeschlagen. Die Antwort steht im Verlauf.", „Tippe, um die Antwort zu hören.".
- **Punkt:** rot (`error`) nur, solange das Mikrofon offen ist (siehe Kein-Rot-für-Absicht-Regel), sonst `placeholder`. Er steht still.
- **Pegel:** stehender Balken (4.5rem breit, 0.3rem hoch, Fläche `hover`, Füllung `muted`, bei erkannter Sprache `ink`), nur solange das Mikrofon offen ist. Die Breite springt etwa zehnmal je Sekunde auf den neuen Wert, ohne Übergang. Unter `prefers-reduced-motion: reduce` gibt es ihn nicht, dann steht nur der Text.
- **Antippen:** Während „Spricht" unterbricht ein Tipp auf den Bereich (nicht auf einen Knopf) oder die Leertaste die Antwort; der Zeiger zeigt es (`cursor: pointer`). Während „Denkt …" fragt derselbe Tipp im Hinweis „Antwort abbrechen?", dazu links die Pillen „Ja, abbrechen" und „Nein"; „Pause" tritt solange zurück. Kein Rot: Abbrechen ist eine Absicht.
- **Fehler:** Zustand „Fehler", der Satz darunter in `error`, einziger Knopf „Schließen" (wie „Auflegen"). Mikrofon, Ausgabe und Bildschirmsperre sind dann schon frei; Schließen bringt die Eingabebox zurück.
- **Abschnitt „Sprechmodus auf diesem Gerät"** im Reiter „Sprechen", unter „Hören und Sprechen", gebaut wie „Benachrichtigungen auf diesem Gerät": oben „Gilt nur für diesen Browser auf diesem Gerät und wird nur hier gespeichert." in `.actions-hint`. Darunter „Pause bis zum Senden" als Segment-Steuerung Kurz / Normal / Lang, „Stimme" als Auswahlfeld (Vorauswahl, dann die deutschen Stimmen des Browsers, auf dem Gerät gespeicherte zuerst, Online-Stimmen mit „online" gekennzeichnet), „Tempo" als Auswahlfeld 0,8- bis 1,4-fach mit dem leisen Knopf „Probe" darunter, und „Mit Kopfhörer: per Stimme unterbrechen" als Segment-Steuerung An / Aus mit einem Satz, dass das nur mit Kopfhörer taugt. Kein Speichern-Knopf: jede Änderung gilt sofort. Ohne deutsche Stimme, ohne eingebaute Stimme, ohne Speicher im Browser und bei einer Server-Stimme steht je ein Satz in `.actions-hint`; ohne Speicher sind die Felder gesperrt.
- **Neuladen:** Läuft der Sprechmodus, nennt die Rückfrage vor dem Neuladen „Der Sprechmodus läuft und wird beendet."
- **Abschnitt „Eigene Stimme"** (Issue #253) im Reiter „Sprechen", unter „Sprechmodus auf diesem Gerät", gebaut wie „Benachrichtigungen": oben zwei Sätze in `.actions-hint`, was eine eigene Stimme ist und dass die Aufnahme nur auf diesem Rechner bleibt; darunter die Klon-Engine in einem Satz (eingerichtet mit Name und Lizenzhinweis, sonst der Weg über `tybo setup sprache`). Gespeicherte Stimmen als Liste wie „Andere Geräte" (`.settings-devices`): links „<Name> (KI-Stimme)", darunter Datum und Dauer in 0.75rem `muted`, bei der gewählten „Liest im Sprechmodus vor"; rechts leise Knöpfe „Probe anhören", „Als Stimme verwenden", „Löschen" (fragt in derselben Zeile neutral nach, kein Rot). Ohne Engine sind Probe und Verwenden gesperrt. Eine Probe hängt einen Abspieler (`audio controls`, volle Zeile, höchstens 24rem) an die Zeile.
- **Neue Stimme aufnehmen:** Zuerst nur das Pflicht-Häkchen wie in der Einrichtung (`.setup-check`, Akzentfarbe des Systems) mit dem Wortlaut der Einwilligung und darunter „Ohne dieses Häkchen öffnet tybo das Mikrofon nicht und speichert nichts." Erst mit Häkchen erscheinen Name (Feld wie überall), der Text zum Vorlesen als Zitat mit Haarlinie links (0.9375rem `ink`, Zeilenhöhe 1.55) und „Aufnahme starten" als Primärknopf. Während der Aufnahme dieselbe Zeile wie bei der Sprachaufnahme (M4b): stehender roter Punkt, „Aufnahme", Zeit mm:ss, Pillen „Verwerfen" und „Stopp". Danach „Anhören:" mit Abspieler, „Speichern" als Primärknopf und „Wiederholen" leise; unter 5 Sekunden ist Speichern gesperrt mit Satz. Kein Datei-Feld, kein Ziehen. Keine neue Farbe, keine Bewegung.

### Telefonhörer (Issue #258)
Ein flüssiges Gespräch über den WebSocket `/api/call`. Baut auf den Teilen des Sprechmodus auf: nur vorhandene Farben und Bausteine, keine Bewegung, der Zustand steht immer als Text da.
- **Knopf „Telefonhörer":** runder Knopf wie „Sprechen" (`muted`, Hover `hover`/`ink`), rechts neben „Sprechen" und vor Senden. Inline SVG eines Telefonhörers, Kontur 1.8; Name für Screenreader „Mit <Name> telefonieren". Am Handy 2.75rem. Es gibt ihn nur, wenn `modes.call.ready` aus `GET /api/voice` stimmt und der Browser ihn kann (sicherer Kontext, Mikrofon, AudioContext mit AudioWorklet, WebSocket, mit der Browser-Stimme speechSynthesis); sonst fehlt er ganz, der Grund steht im Reiter „Sprechen" (#260). Aufnahme, Sprechmodus und Telefonhörer schließen sich aus: läuft einer, sind die anderen beiden gesperrt (halbe Deckkraft).
- **Ansicht:** an der Stelle des Sprechmodus, also statt der Eingabebox unter dem Verlauf, gleicher Bereich (`.talk-panel`: Spaltenbreite, Haarlinie, `raised`, Radius 1.4rem, Schatten der Eingabebox), kein Modal. Von oben: Kopfzeile in 0.8125rem mit „Telefonhörer" (`ink`, 600), dem Agenten (`muted`, abgeschnitten) und rechts der Dauer mm:ss in `tabular-nums` (nach dem Ende „nach mm:ss"); die Zustandszeile des Sprechmodus mit Punkt, Zustand, beim Denken dem Schritt („schaut nach …") und dem Pegel; die Erwartung aus `modes.call.expectation` in 0.8125rem `muted` („Erster Satz nach rund 1,5 Sekunden"), vom Verbinden bis zur ersten erkannten Äußerung; der Hinweis in 0.875rem `ink` (`role="status"`); höchstens vier Zeilen des Gesprächs, „Du: …" in `ink`, „<Name>: …" in `muted`, je auf zwei Zeilen begrenzt; unten rechts die Pillen „Stumm" (leise, gedrückt mit Fläche `hover` und `aria-pressed`), „Auflegen" in `ink` mit Text `bg`, nach dem Ende „Noch einmal" (leise) und „Schließen" (`ink`). Die Ansicht ist fokussierbar (`role="group"`, Name „Telefonhörer") und bekommt beim Start den Fokus.
- **Zustände als Text:** „Verbindet …", „Hört zu", „Versteht …", „Denkt …", „Spricht", „Stumm" (statt „Hört zu", tybo spricht weiter), „Verbindung weg" (ein neuer Versuch läuft), „Aufgelegt" (mit Dauer und Grund, etwa „Zwei Minuten nichts gehört."), „Fehler" (Satz in `error` und „Noch einmal"). Tybos Sätze erscheinen erst, wenn sie gespielt werden, nicht beim Empfang.
- **Punkt und Pegel:** rot (`error`) und stehend, solange das Mikrofon offen und nicht stumm ist, auch während tybo spricht (der Strom bleibt bis zum Auflegen offen). Pegel wie im Sprechmodus, beim Zuhören und Sprechen; unter `prefers-reduced-motion` nur der Text.
- **Antippen:** Während „Versteht …", „Denkt …" und „Spricht" unterbricht ein Tipp auf die Ansicht (nicht auf einen Knopf) oder die Leertaste sofort; der Zeiger zeigt es. Per Stimme nur während „Spricht", mit Ton aus dem Server und der Geräte-Einstellung „Per Stimme und Antippen". Unterbricht tybo sich zweimal hintereinander selbst (zweimal „nichts verstanden" nach Unterbrechen per Stimme), steht „Ins Wort fallen per Stimme ist für dieses Gespräch aus, <Name> hat sich wohl selbst gehört. Tippe zum Unterbrechen." als Hinweis da.
- **Hinweis einmal pro Gerät:** „Mit Kopfhörern kannst du <Name> ins Wort fallen. Über Lautsprecher tippe zum Unterbrechen." in einem Kasten mit Haarlinie (Radius 0.8rem) und der leisen Pille „Verstanden". Auf dem iPhone (installierte App) einmal unter „Verbindet …": „Auf dem iPhone fragt die installierte App bei jedem Gespräch nach dem Mikrofon. Einfach erlauben."
- **Abschnitt „Telefonhörer auf diesem Gerät"** im Reiter „Sprechen", nach „Sprechmodus auf diesem Gerät", nur wenn der Server den Telefonhörer kennt: „Ins Wort fallen" als Segment-Steuerung „Per Stimme und Antippen" / „Nur Antippen" mit einem Satz zu Kopfhörer und Echo-Unterdrückung. Kein Speichern-Knopf, eigene Ablage in localStorage.
- **Neuladen:** Läuft ein Gespräch, nennt die Rückfrage vor dem Neuladen „Ein Gespräch am Telefonhörer läuft und wird aufgelegt."

### Sprachagenten (Issue #495)
Eigene Seite `/sprachagenten` hinter dem Login, das Gespräch selbst bleibt auf `/sa/<kennung>` (nur dort erlaubt die CSP die Verbindung zum Anbieter). Nur vorhandene Farben und Bausteine, keine Bewegung.
- **Einstieg:** Symbol-Link „Sprachagenten“ mit dem Tonspur-Symbol des Sprechmodus im Seitenleisten-Fuß zwischen „Pipelines“ und „Einstellungen“, immer da (ohne Verwaltung sagt die Seite selbst „Sprachagenten gibt es in diesem tybo nicht.“). Unterstrichen wird er nicht.
- **Seite:** Lesespalte (`--column`), oben links der leise Link „Zurück zu tybo“ (im Detail „Alle Sprachagenten“) mit Chevron, darunter der Titel in 1.5rem/600 (fokussiert beim Öffnen eines Agenten). Einleitung in `.settings-intro`, Zustand und Leerzustand („Noch keine Sprachagenten.“) in `.settings-empty` mit `role="status"`. Hell und dunkel über `theme.js` wie überall.
- **Liste:** wie „Andere Geräte“ (`.settings-devices`): je Agent ein ganzer Link mit Name (600) und Meta-Zeile in 0.75rem `muted` (Vorlage · Browser/Telefon · letzter Testlauf), Hover `hover`. Beschädigte Rezepte stehen darunter unter dem Gruppenlabel „Beschädigte Rezepte“ mit Dateiname und Fehler in `.actions-error`.
- **Detail** (`/sprachagenten#<kennung>`): Meta-Zeile, dann die Knöpfe: „Sprechen“ als Primärknopf (öffnet die Gesprächsseite; ohne Web-Zugang fehlt er, ein Satz in `.actions-hint` sagt warum), „Testen“, „Link kopieren“ und „Löschen“ als leise Knöpfe. Rückmeldungen in `.actions-hint` (`role="status"`), Fehler in `.actions-error` (`role="alert"`). „Neu“ steht in der Liste und führt in den Wizard (nächster Abschnitt).
- **Löschen:** Die Rückfrage ersetzt die Knopfzeile: „Sprachagent <Name> löschen?“ (600), ein Satz zu den Folgen in `.actions-hint`, „Löschen“ (leise, `ink`, 600) und „Abbrechen“ mit Fokus. Kein Rot, wie bei Web-Gesprächen.
- **Abschnitte** mit Haarlinie oben (`.settings-section`, Gruppenlabel): „Letzte Testläufe“ (der letzte als Zeile, darunter je Test eine Zeile in `muted`; unter dem Unterlabel „Davor“ bis zu vier ältere Läufe je als Zeile in `muted`; läuft ein Test, holt die Seite alle drei Sekunden nach), „Minuten im Monat“ (Budget aus dem Rezept, Minuten im Browser samt offener Gespräche; Telefon ausdrücklich nicht gezählt), „Versionen“ (leise Knöpfe „Version n (aktuell)“, gewählt mit `aria-pressed` in `active`), „Rezept“ als Liste Feld/Wert (Feld `muted`, zwei Spalten, unter 40rem untereinander), nie als JSON.
- **Gesprächsseite `/sa/<kennung>`:** wie bisher Aufbau des Logins mit einem Hauptknopf. Verbunden stehen darunter die Pillen „Stumm“/„Stumm aus“ (Haarlinie, gedrückt `hover` mit `aria-pressed`) und, nur während der Agent spricht, „Unterbrechen“. Solange das SDK ein Umschalten oder Unterbrechen noch nicht bestätigt hat, ist die Pille gesperrt (60 % Deckkraft) und die Statuszeile sagt „Schalte …“ bzw. „Unterbreche …“; bleibt die Bestätigung beim Unterbrechen aus, folgt ein Hinweissatz in derselben Zeile. Gibt es mehrere Agenten mit Web-Zugang, folgt die Auswahl „Anderer Sprachagent“ (Feld wie das Passwortfeld); ein Wechsel legt erst auf. Je Browser läuft ein Gespräch, bis ElevenLabs das Ende bestätigt hat; ein zweiter Tab bekommt einen Satz statt einer Verbindung. Am Handy (unter 40rem) Haupt- und Pillenknöpfe sowie die Auswahl mindestens 2.75rem hoch.

### Wizard für Sprachagenten (Issue #515)
Der Knopf „Neu“ im Bereich `/sprachagenten` führt in fünf Schritte: Zweck, Stimme, Wissen und Verhalten, Zugang, Prüfen und Starten. Der Wizard steht in derselben Lesespalte wie der Bereich (`/sprachagenten#/neu`, nach dem ersten Speichern `#/entwurf/<kennung>`). Nur vorhandene Farben und Bausteine (Felder der Einstellungen, Schrittmarke der Einrichtung), keine Bewegung. Der Wizard siezt, wie die Sätze des Servers, die er zeigt.
- **Einstieg:** „Neu“ als Primärknopf unter der Einleitung der Liste, linksbündig, 2.75rem hoch. Es gibt ihn nur, wenn der Server den Wizard kennt. Darunter, mit Haarlinie und Gruppenlabel „Entwürfe“, die offenen Entwürfe wie die Agenten der Liste: Name (600) und Meta-Zeile „Vorlage · Phase“ in 0.75rem `muted`; unter „Zuletzt beendet“ fertige und abgebrochene der letzten sieben Tage. Ein Tipp öffnet den Wizard im zuletzt bearbeiteten Schritt, nach dem Bauen in Schritt 5.
- **Schritte:** oben eine Zeile aus fünf Knöpfen mit Schrittmarke (Kreis 1.5rem mit Nummer, Haarlinie `line`) und Titel in 0.875rem `muted`; der aktuelle in `active` mit Marke in Akzent (`aria-current="step"`). Unter 40rem stehen nur die fünf Marken gleich breit nebeneinander, den Titel nennt die Überschrift darunter: „Schritt 2 von 5: Stimme“ in 1.125rem/600, beim Wechsel fokussiert. Zurück geht immer; nach vorn nur, wenn bis dahin nichts fehlt, sonst öffnet sich der Schritt mit der Lücke.
- **Felder:** wie in den Einstellungen (`.settings-field`, `.settings-label`, `.settings-input`), Hilfe darunter in `.setup-help`, Fehler am Feld in `.actions-error` mit `role="alert"` und `aria-invalid`; fehlt etwas, bekommt das erste betroffene Feld den Fokus. Abstand zwischen Feldern 1.25rem.
- **Auswahl** (Vorlage, Stimme, Anrede, Anrufer): je Möglichkeit eine ganze Zeile zum Antippen, Fläche `raised`, Haarlinie, Radius 0.75rem, mindestens 2.75rem hoch, links der Radioknopf in Akzent, daneben Name (600) und ein Satz in 0.8125rem `muted`. Gewählt: Rahmen in Akzent, Fläche `active`. Fokus als Akzentring um die ganze Zeile.
- **Schalter** (Denkauftrag, Browser, Telefon, PIN): Häkchen wie in der Einrichtung (`.setup-check`), die Zeile 2.75rem hoch, Hilfe eingerückt darunter. Was zum Telefon gehört, steht eingerückt hinter einer Haarlinie links.
- **Listen** (Rollen, Einwände, Fragen an den Anrufer, Links, eigene Regeln): je Eintrag ein Feld und rechts der leise Knopf „Entfernen“, darunter „… hinzufügen“ als leiser Knopf mit Haarlinie; an der Höchstzahl fehlt er. Die drei Kriterien des Experten sind drei feste Felder. Dateien stehen wie „Andere Geräte“ (`.settings-devices`) mit Name, Größe und „Entfernen“.
- **Schritt 1:** der Satz (Textfeld), darunter „Vorschlag holen“ (leise, mit Haarlinie) und eine Statuszeile (`role="status"`): „tybo überlegt, das dauert einige Sekunden …“, danach „Vorschlag übernommen. Bitte prüfen und korrigieren.“, der Hinweis des Servers bei einem gescheiterten Vorschlag oder „Vorschlag verworfen, Ihre Eingaben bleiben.“. Die Felder bleiben währenddessen bedienbar. Dann Vorlage, Name, Kennung (folgt dem Namen, bis jemand sie anfasst) und Zweck.
- **Schritt 2:** Standardstimme vorausgewählt, darunter die Stimmen des Kontos („Stimme Ihres Kontos“ bzw. „geklonte Stimme“). Rechts neben jeder Zeile der Knopf „Hörprobe“ (Haarlinie, 2.75rem); die Probe erscheint darunter als Abspieler (`audio controls`, wie in der Einrichtung) mit der Zeile „Hörprobe: <Name>“, ein Fehler als Satz in `.actions-error`. Ohne Standardstimme steht der Satz des Servers in `error` darüber.
- **Feste Regeln:** in jedem Schritt, zu dem sie gehören (KI-Hinweis bei der Stimme, Regeln der Vorlage und Gedächtnis bei Wissen und Verhalten, PIN beim Zugang), ein Kasten mit Haarlinie und Radius 0.75rem: Gruppenlabel „Fest eingestellt“, ein Satz „Diese Regeln setzt tybo selbst. Sie lassen sich nicht abschalten.“, dann je Regel der Grund in 0.8125rem `muted` und darunter der Wortlaut in `ink`. Kein Schalter, kein Knopf. Eine feste PIN zeigt der Schalter „PIN verlangen“ angehakt und gesperrt, mit dem Satz „Fest an: …“ darunter.
- **Fuß:** über einer Haarlinie links „Zurück“ (leise), rechts „Weiter“ bzw. in Schritt 5 „Bauen“ als Primärknopf (2.75rem, am Handy über die restliche Breite). Darunter der Speicherstand in `.actions-hint` (`role="status"`: „Wird gespeichert …“, „Gespeichert.“), Fehler in `.actions-error` (`role="alert"`). Ganz unten „Entwurf verwerfen“ (leise); die Rückfrage ersetzt den Knopf wie beim Löschen eines Agenten: „Entwurf <Name> verwerfen?“ (600), ein Satz zu den Folgen, „Verwerfen“ (`ink`, 600) und „Abbrechen“ mit Fokus. Kein Rot.
- **Schritt 5 vor dem Bauen:** Zusammenfassung als Liste Feld/Wert wie das Rezept im Detail (`.voice-agent-recipe`, unter 40rem untereinander), in Klartext, nie als JSON und ohne Feldnamen: Allgemein, Stimme und Auftreten, Wissen und Verhalten, Zugang, Feste Regeln. Fehlt noch etwas, steht es darüber als Liste und „Bauen“ ist gesperrt (60 % Deckkraft). Lehnt der Server das Bauen ab, steht sein Satz mit den Gründen in Klartext über dem Fuß.
- **Schritt 5 nach dem Bauen:** unter dem Gruppenlabel „Stand“ die Phase in 1rem/600 (`role="status"`), dazu „Das läuft im Hintergrund weiter, Sie können die Seite schließen. tybo meldet sich im Direktchat.“ Ist eine Rückfrage offen, sagt ein Kasten (Fläche `raised`, Haarlinie) in einem Satz, was im Direktchat zu entscheiden ist, mit dem Primärknopf „Zum Direktchat“. Der Wizard hat keine Knöpfe, die eine Rückfrage beantworten. Testergebnisse je Test als Zeile mit Haarlinie („Name: bestanden“), bei durchgefallenen der Grund darunter in 0.8125rem `muted`. „Sprechen“ (Primärknopf) nur mit Freischaltung und Web-Zugang, daneben leise „Zum Sprachagenten“. Die Seite fragt den Stand alle drei Sekunden nach, bei offener Entscheidung alle zehn.
- **Ansehen:** Nach dem Bauen zeigen die Schritte 1 bis 4 dieselben Felder gesperrt (75 % Deckkraft), darüber „Nur zum Ansehen: … Änderungen gehen danach im Chat mit /sprachagent aendern <kennung>.“ Speichern, Verwerfen und Hörprobe gibt es dann nicht.
- **Zustände als Text:** „Wird geladen …“, „Diesen Entwurf gibt es nicht (mehr).“, „Die Stimmen ließen sich nicht laden.“ mit „Noch einmal laden“, „Speichern ging nicht. Ihre Eingaben bleiben auf der Seite, …“. Nie nur Farbe.

### Navigation
- **Seitenleiste (Issue #816, Entscheidung vom 24.11.2026):** zwei feste Kopfzeilen: Wortmarke, darunter Suche und rechts daneben der Stift für „Neues Gespräch“. Die Suche füllt die übrige Breite; der Stift hat eine eigene Klasse, 2.75rem Tippfläche, den zugänglichen Namen und `title` „Neues Gespräch“. Während eines Turns ist er gesperrt mit 60 % Deckkraft. Tab folgt von der Suche zum Stift. Gruppenlabel (0.75rem/600, `muted`) und Gesprächsliste folgen darunter.
- **Seitenleisten-Fuß:** eine feste Symbolzeile hinter einer Haarlinie, in der Reihenfolge Offene Fäden, Jobs, Pipelines, Sprachagenten, Einstellungen. Bestehende Symbole, mindestens 2.75rem Tippfläche in beiden Layouts, gleich breite Ziele und 0.25rem Abstand. Die Namen bleiben für Screenreader erhalten, `title` liefert den Desktop-Tooltip. Tab läuft von links nach rechts. Fäden aus oder fehlende Pipeline-Statusdaten entfernen das jeweilige Ziel; die übrigen teilen sich die Breite. Das offene Ziel trägt `aria-current="page"` und `active`; Sprachagenten bleibt ein Link zur eigenen Seite. Safe-Area unten bleibt berücksichtigt.
- **Zähler am Symbol:** oben rechts als kleine Pille in 0.75rem/600 mit `tabular-nums`, per `aria-describedby` mit dem Ziel verbunden. Die Pille liegt innerhalb der Tippfläche und lässt das Symbol frei, auch bei zweistelligen Zahlen. Normal `hover`/`ink`; wartende Jobs und Pipelines behalten `active`, ihre Ziffern mischen 80 % `accent` mit `ink` für mindestens 4.5:1 Kontrast in Hell und Dunkel. Ein 1-px-Rand in `sidebar` trennt die Pille auch vom aktiven Ziel. Bedeutung und Aktualisierung der Zähler bleiben gleich.
- **Darstellungs-Schalter** unter Einstellungen → Gerät (System / Hell / Dunkel): Segment-Steuerung aus drei gleich breiten Knöpfen mit Symbol (Monitor, Sonne, Mond, 1rem) und Text in 0.8125rem/500. Rahmen `line`, Radius 0.6rem, 0.125rem Innenabstand; Knöpfe Radius 0.45rem (innerer Radius passend zum Rahmen), in Ruhe `muted`, Hover `hover`/`ink`, gewählt Fläche `raised` mit Rahmen `line` und Text `ink`. Keine Akzentfarbe, keine Bewegung. `role="radiogroup"` mit Namen „Darstellung", Knöpfe `role="radio"` mit `aria-checked`; genau ein Tab-Stopp (der gewählte), Pfeiltasten wechseln Fokus und Wahl reihum, Pos1/Ende an den Rand, Leertaste wählt. In beiden Layouts mindestens 2.75rem hoch. Die Wahl wirkt sofort ohne Neuladen, liegt in `localStorage["tybo-theme"]` und gilt auch auf der Login-Seite, die selbst keinen Schalter hat.
- **Gesprächseintrag:** zweizeilig, Titel 0.9375rem einzeilig mit Auslassung, darunter Agentenpunkt plus Name in 0.75rem `muted`. Hover `hover`, aktuelles Gespräch `active` mit `aria-current="true"`. 1 px Abstand zwischen Einträgen. Telegram-Einträge mit neuer Nachricht seit dem letzten Öffnen tragen `data-unread="true"` und am Ende der Meta-Zeile einen 0.5rem-Punkt in `ink` (Name „neu" für Screenreader); er verschwindet beim Öffnen. Keine Akzentfarbe, keine Zahl, keine Bewegung.
- **Kopfzeile:** min. 3.25rem, Haarlinie unten, Titel plus Agent-Chip; am Handy links das Menü-Icon.
- **Offline-Seite „tybo nicht erreichbar" (Issue #224):** Aufbau wie das Login (Spalte 21rem, mittig, Safe-Area unten): Überschrift in Wortmarken-Größe 1.75rem, ein Satz in `muted`, darunter die drei Gründe (Rechner aus oder schläft, Tunnel unterbrochen, kein Netz) als leise Liste in 0.9375rem `muted`, dann „Erneut versuchen" als `primary-button` über die ganze Breite (lädt `/`). Hell/Dunkel über `theme.js` wie überall, auch die gespeicherte Wahl. Keine neue Farbe, keine Bewegung, kein Symbol.
- **Verbindungsbalken:** zentrierte 0.8125rem-Zeile in `hover` unter der Kopfzeile, nur sichtbar, wenn die Verbindung weg ist (`role="status"`).
- **Neue Version (Issue #111):** Zeile wie der Verbindungsbalken, direkt darunter bzw. unter der Kopfzeile der Einstellungen, Text in `ink`, daneben ein kleiner Knopf „Neu laden“ (0.8125rem/500, Radius 0.6rem, Fläche `accent`, Text `accent-ink`). Die Rückfrage vor dem Neuladen (Aufnahme, Sprechmodus, Upload, Anhänge, Einstellungen, nicht sicherbare Entwürfe) steht in derselben Zeile, dazu „Abbrechen“ als Knopf mit Haarlinie auf `raised`, Fokus dort. Leer unsichtbar, die `status`-Region bleibt im Dokument. Kein automatisches Neuladen, keine Animation.

### Web-Gespräche verwalten (Issue #21)
Nur aus vorhandenen Bausteinen, keine neuen Farben, keine Bewegung.
- **Agentenauswahl:** Klick auf den Stift „Neues Gespräch“ klappt unter der gemeinsamen Suchzeile eine Liste auf (Gruppenlabel "Mit welchem Agenten?", Einträge wie Gesprächseinträge mit Agentenpunkt und Name). Kein Dialog, am Handy in der Schublade. `role="listbox"`, Einträge `role="option"`; markiert ist General, markierter Eintrag in `hover` (nicht `active`, das bleibt dem offenen Gespräch). Pfeiltasten wandern reihum, Pos1/Ende, Enter legt an, Escape schließt und setzt den Fokus zurück auf den Stift.
- **Titel umbenennen:** Der Titel der Kopfzeile ist ein Knopf (Hover `hover`, Radius 0.6rem), bei Telegram-Gesprächen gesperrt und wie Text. Antippen ersetzt ihn durch ein Feld wie das Passwortfeld in Titelgröße (Rahmen `line`, `raised`); Enter speichert, Escape und Verlassen brechen ab. Ungültig: Rahmen `error-line`, Hinweis im Verbindungsbalken.
- **Titelbreite und Fokus (Issue #592):** Kurze Titel bleiben vollständig; nur bei Platzmangel kürzt der Knopf mit Auslassungspunkten. Der negative Rand zum Ausgleich seines Innenabstands liegt ausschließlich an der Gesprächsüberschrift, sodass Hover-Fläche und innen liegender Fokusring rundum sichtbar bleiben. Beim Umbenennen entfällt die leere Überschrift im Layout; der Rahmen des Felds zählt zum Innenabstand, damit die Textkante gleich bleibt. Andere Seitenüberschriften und das Handy-Grid bleiben unverändert.
- **Menü:** Drei-Punkte-Icon-Knopf rechts in der Kopfzeile und rechts an jedem Web-Gesprächseintrag (am Desktop erst bei Hover/Fokus bzw. beim offenen Gespräch sichtbar, am Handy immer, dort 2.75rem). Das Menü der Kopfzeile ist eine flache Fläche `raised` mit Haarlinie und Radius 0.75rem rechts unter dem Knopf (kein Schatten); am Eintrag hängt es an einer Haarlinie links wie die Fortschrittsliste. Inhalt: leise Knöpfe "Umbenennen" und "Löschen".
- **Rückfrage:** "Löschen" ersetzt den Inhalt durch "Gespräch löschen?" (600, `ink`), einem Hinweis auf den verbleibenden Nachrichtenverlauf bei Supabase, "Löschen" (leiser Knopf in `ink`, 600), bei Supabase zusätzlich "Samt Verlauf im Gedächtnis löschen" und "Abbrechen" mit Fokus. Die Rückfrage nennt für beide Wege die verbleibenden Fakten, Ziele, Wissenseinträge, Bilder, offenen Fäden, Rückfragen, Meldungsdateien und Job-Logs. Ohne Supabase entfallen der Hinweis auf den Datenbankverlauf und der zweite Löschweg. Die vorhandene Klasse `.delete-confirm` begrenzt Breite und Zeilenumbruch; Fehler erscheinen darin mit `role="alert"`. Kein Rot: Löschen ist eine Absicht, kein Fehler.

### Topics verwalten (Issue #30)
Neue Gespräche sind Telegram-Topics (Entscheidung 0005). Dafür gelten drei bewusste Ausnahmen von den übrigen Regeln, sonst nur vorhandene Bausteine, keine Bewegung.
- **Titel umbenennen** gilt auch für Topics; gesperrt und wie Text bleiben nur „General" und der Direktchat. Topic-Namen folgen Telegram (bis 128 Zeichen, Leerraum innen bleibt).
- **Menü** an Topics (Kopfzeile und Eintrag, gleiche Form wie bei Web-Gesprächen): „Umbenennen", „Schließen" bzw. „Wieder öffnen", „Löschen …". General und Direktchat haben kein Menü. Fehlt dem Bot das Recht „Nachrichten löschen" (oder ist es unbekannt), ist „Löschen …" gesperrt; darunter steht die Erklärung in 0.8125rem `muted` (`.actions-hint`, mit `aria-describedby`) und ein leiser Knopf „Rechte erneut prüfen". Meldungen des Servers stehen im Menü in 0.8125rem `error` (`.actions-error`, `role="alert"`). Die Kopfzeilen-Fläche ist höchstens 22rem breit, lange Texte brechen um.
- **Ausnahme Schloss:** Geschlossene Topics stehen unabhängig von ihrer Aktivität unter „Ältere Topics", Titel in `muted`, in der Meta-Zeile ein Schloss (0.75rem, Kontur 2.2, `role="img"`, Name „geschlossen"). Das ist das einzige Zustandssymbol an Einträgen; weitere Topic-Icons gibt es nicht. Im offenen geschlossenen Topic ist die Eingabe gesperrt, darüber ein Hinweis in 0.8125rem `muted` (`.composer-note`).
- **Ausnahme Rot:** Die Rückfrage vor dem endgültigen Löschen eines Topics nennt den Namen („Topic ‚…' in Telegram endgültig löschen?", 600), erklärt die Folgen in `muted`, hat ein Feld wie das Passwortfeld (Label „Zum Bestätigen Namen eintippen") und den Knopf „Löschen" sowie bei Supabase „Samt Verlauf im Gedächtnis löschen" in `error` mit Text in `bg`, Radius 0.75rem. Gesperrt (bis der Name exakt stimmt) sieht er aus wie Senden ohne Text (`hover`, `placeholder`). Der Fokus steht auf „Abbrechen“. Beide Löschwege verlangen den exakten Namen, nennen wie bei Web-Gesprächen, was bleibt, und sind die einzigen roten Knöpfe: Löschen in Telegram ist nicht umkehrbar. Die Rückfrage für ältere Web-Gespräche bleibt neutral wie oben.
- **Neue Topics** stehen, bis sie Aktivität haben, ganz oben unter „Topics" (auch nach einem Abgleich der Liste). Die Gruppe „Web-Gespräche" erscheint nur, wenn es welche gibt.
- **Leerzustand ohne Gespräch:** „Noch kein Gespräch", eine Zeile `muted`, darunter der Knopf „Neues Gespräch" (weiter mit Stift und sichtbarem Text, nur so breit wie sein Inhalt). Es wird nie von selbst ein Gespräch angelegt.

### Einstellungen (Issue #38)
Nur vorhandene Bausteine, keine neuen Farben, keine Bewegung.
- **Einstieg:** Symbol-Knopf „Einstellungen" mit Zahnrad am rechten Ende des Seitenleisten-Fußes; offen mit `aria-current="page"` in `active`. Adresse `#/einstellungen/agenten`, Neuladen und Direktaufruf landen dort.
- **Ansicht:** ersetzt im Hauptbereich Kopfzeile, Verlauf und Eingabe (`.main[data-view="settings"]`), am Handy damit Vollbild. Eigene Kopfzeile mit Zurück-Pfeil (Icon-Knopf) und Titel, Inhalt in der Lesespalte.
- **Reiter:** dieselbe Segment-Steuerung wie System / Hell / Dunkel (`role="tablist"`, gewählt `raised` mit `line`). Drei Spalten am Handy und Desktop, damit auch unmittelbar oberhalb von 56rem nichts abgeschnitten wird; lange Namen dürfen umbrechen. Neun Einträge mit Benachrichtigungen, acht ohne `push.js`; der letzte Reiter füllt die freie Breite seiner Zeile. „Gerät“ steht zuletzt. Noch nicht gebaute Reiter sind gesperrt (60 % Deckkraft).
- **Gerät (`#/einstellungen/geraet`):** zwei Abschnitte „Darstellung“ und „Abmelden“, auch bei fehlenden oder ausstehenden Serverdaten erreichbar. Darstellung verwendet die bestehende Segment-Steuerung und Speicherung; beim Neuzeichnen bleibt der Tastaturfokus erhalten. „Abmelden“ beendet nur diese Browser-Sitzung über die bestehende Abmeldung samt Aufnahme, Sprechmodus, Telefonhörer, Anwesenheit, Live-Verbindung und Entwürfen. Der Verweis „Status → Alle Geräte abmelden“ nennt ausdrücklich die anderen Geräte und die zusätzliche Wahl für dieses Gerät. Der Abschnitt „Angemeldete Geräte“ unter Status verweist für die einzelne Abmeldung zurück nach Gerät.
- **Agentenzeile:** wie ein Gesprächseintrag, Punkt und Name, darunter Modell und Effort in Meta `muted`, rechts ein Chevron. Aufgeklappt hängt der Inhalt an einer Haarlinie links wie das Menü eines Eintrags.
- **Felder und Auswahl:** wie das Passwortfeld (Rahmen `line`, `raised`, Radius 0.75rem, 16 px); Auswahlfelder ohne Systempfeil, dafür ein Chevron in `muted`. Speichern ist der Primärknopf, danach „Gespeichert." in 0.8125rem `ink`. Anweisungen: nummerierte Liste, Feld, leise Knöpfe; „Alle entfernen" mit neutraler Rückfrage wie bei Web-Gesprächen.
- **Datei ungültig:** Hinweis oben im Stil der Fehlernachricht. Meldungen je Agent in `.actions-error`.
- **„Agent ändern …"** im Topic-Menü: Liste wie die Agentenauswahl beim Anlegen, der aktuelle Agent in `hover` mit „(aktuell)".

### Offene Fäden (Issue #293)
Nur vorhandene Farben und Bausteine, keine Bewegung.
- **Eintrag:** Symbol-Knopf „Offene Fäden" mit Sprechblasen-Fragezeichen ganz links im Seitenleisten-Fuß, nur wenn die Fäden an sind. Oben rechts die Anzahl offener Fäden als Pille (`hover`, Text `ink`, 0.75rem/600, `tabular-nums`), ohne offene Fäden keine Pille. Offen mit `aria-current="page"` in `active`. Die Anzahl wird beim Laden, beim Öffnen der Schublade, beim Zurückkehren in den Tab und nach jeder Antwort mehrmals nachgeholt (die Erkennung läuft nach der Antwort).
- **Ansicht `#/faeden`:** wie die Einstellungen (`.main[data-view="threads"]`, eigene Kopfzeile mit Zurück-Pfeil, Lesespalte). Oben ein Satz in `.settings-intro`, darunter der leise Knopf „Auch geschlossene zeigen" mit `aria-pressed` (gedrückt in `active`). Je Faden: Nummer in `muted` und Thema (600), Kontext in `muted`, „Frage: …", Meta-Zeile in 0.75rem `muted` (Ort · Alter · Frist · nächste Erinnerung), darunter die leisen Knöpfe „Zum Gespräch", „Erledigt", „Nicht mehr wichtig" (am Handy 2.75rem). Haarlinie zwischen den Fäden, lange Wörter brechen um. Kein Rot: Schließen ist eine Absicht. Geschlossene stehen unter dem Gruppenlabel „Geschlossen in den letzten 7 Tagen", Thema und Frage in `muted`, nur „Zum Gespräch". Leer: „Keine offenen Fäden." in `.settings-empty`.
- **Einstellungen:** im Reiter „Modelle" das vierte Nebenmodell „Offene Fäden" und als letzter Abschnitt „Offene Fäden": Segment-Steuerung Standard / An / Aus wie „Nur offline", „Erinnerung nach" als Auswahlfeld (Standard, 1 bis 14 Tage), „Ruhezeit" als Auswahlfeld (Standard oder Eigene Zeiten, dann „Von" und „Bis" als zwei Auswahlfelder nebeneinander, volle Stunden).

### Einstellungen: Modelle und Status (Issue #39)
Nur vorhandene Bausteine, keine neuen Farben, keine Bewegung.
- **Reiter** Modelle und Status sind frei; Pfeiltasten wechseln reihum, die Adresse folgt ohne neuen Verlaufseintrag.
- **Abschnitte** (Standard für alle Agenten, Nebenmodelle, Fallback) mit Haarlinie oben, Titel als Label, Erklärung in `.actions-hint`, eigener Primärknopf „Speichern" je Abschnitt.
- **Lange Modell-Listen** (ab 12 Einträgen): darüber ein Filterfeld im Stil des Passwortfelds, darunter die Trefferzahl in `.actions-hint`. Gefiltert wird im Browser.
- **„Nur offline (Ollama)"**: dieselbe Segment-Steuerung wie System / Hell / Dunkel mit Standard / An / Aus (`role="radiogroup"`), nur so breit wie nötig.
- **Status**: Begriff in `muted` links, Wert rechts (am Handy untereinander), Zahlen mit `tabular-nums`. Schlüssel als Liste mit Haarlinien, Name in Mono, rechts „gesetzt" in `ink` bzw. „fehlt" in `muted`; nie ein Wert.
- **„Jetzt neu starten"**: leiser Knopf, danach neutrale Rückfrage wie „Alle entfernen" (Fokus auf „Abbrechen"), kein Rot.

### Einstellungen: Motor (Issue #126)
Nur vorhandene Bausteine, keine neuen Farben, keine Bewegung.
- **Abschnitt „Motor"** ganz oben im Reiter Modelle, vor „Standard für alle Agenten“ (Haarlinie oben, Titel als Label, Erklärung in `.actions-hint`, eigener Primärknopf „Speichern").
- **Reihenfolge (Issue #673):** nummerierte `ol`, Haarlinien zwischen den Stufen. Links Name, Modell in `muted` und gegebenenfalls „zahlt je Verbrauch“, rechts der vollständige Zustand in `ink`, auch bei Sperren und Pausen. Unter 40rem steht der Zustand links unter dem Namen. Die erste Stufe trägt die Auswahl „Standard-Motor“. Darunter leise Knöpfe „Hoch“, „Runter“, „Entfernen“, mindestens 2.75rem in beiden Richtungen; Randknöpfe mit `aria-disabled`, damit der Fokus bleibt. Ein dauerhafter `aria-live`-Bereich sagt die neue Position an. Die feste letzte Zeile führt mit einem Knopf zu „Fallback“, ohne den Router-Hash zu ändern.
- **Automatik (Issue #673):** Segment „An“/„Aus“ wie die Darstellung, aus der gespeicherten Einstellung, ohne Wert „An“. Ohne Ersatzstufen gesperrt mit Hinweis. Darunter beide Zahlenfelder mit ganzen Prozentwerten, Grenzen als native Attribute und Fehler direkt am Feld mit `aria-invalid`. Die Erklärzeile folgt dem Segment; der Zustand der Stufen folgt weiter allein der Serverantwort.
- **Stand je Motor (Issue #673):** Liste mit Motor als Gruppenlabel und einer Textzeile je Fenster: Name, Prozentzahl, Reset, Alter und Quelle; Zahlen mit `tabular-nums`. Prozent als Zahl, ohne Balken. „Jetzt messen“ als leiser Knopf, während der Anfrage deaktiviert; Ergebnis je Motor in `.actions-hint`, Anfragefehler unter dem Knopf in `.actions-error`. Lange Zeilen brechen um.
- **Stufe hinzufügen:** leiser Knopf, darunter Felder wie im übrigen Formular, Claude-Modell als Pflichtfeld und optionaler Effort. Hinweise und Fehler stehen direkt darunter. Keine Geste zum Ziehen.
- **Verweis im Reiter Agenten:** „Standard-Motor und Ersatzstufen stehen unter Modelle.“ als `.settings-intro`, „Modelle“ verlinkt den Reiter.
- **Verfügbarkeit** je Motor als Liste wie die Schlüssel im Status, Name in normaler Schrift, rechts der Zustand: „angemeldet, Version …" in `ink`, sonst in `muted` („nicht angemeldet: codex login im Terminal", „nicht installiert", „installiert, …; Anmeldung nicht feststellbar"). Ungeprüft heißt nie angemeldet.
- **Standard-Motor** als Auswahl mit „Standard (…)" wie die übrigen Felder, darunter die Gruppe „Codex" wie ein Nebenmodell (Titel als Label, Hinweis): Modell als freies Feld mit Platzhalter „Standard aus der Codex-Konfiguration", Effort und Rechte als Auswahl. Rechte in der Reihenfolge Voller Zugriff (Standard), Projekt schreiben, Nur lesen, darunter die Erklärung der Stufen in `.actions-hint`.
- **Gruppe „OpenCode"** (Issue #129) unter „Codex", gleich gebaut: Hinweis, eine Zeile Verfügbarkeit in `.actions-hint` („OpenCode: angemeldet, Version …" oder die Meldung der Prüfung), Modell wie die Modell-Felder im Reiter Modelle (Auswahl aus `opencode models` mit Filter bei langen Listen, „Standard aus der OpenCode-Konfiguration", „Eigenes Modell …"; OpenRouter-Modelle zuerst; Fehler der Liste darunter mit „Eigenes Modell bleibt möglich."), Variante als freies Feld mit Platzhalter „Standard von OpenCode", Rechte als Auswahl in der Reihenfolge Automatisch freigeben (Standard), Fragen ablehnen. Fehlt OpenCode unter den Motoren des Servers, fehlt die Gruppe.
- **Abweichende Gespräche** unter dem Speichern: Liste mit Haarlinien, links Name und Motor als Motor-Pille, rechts der leise Knopf „Auf Standard" (ohne Rückfrage, wie `/motor standard`). Nicht zuzuordnende Einträge heißen „Nicht mehr zuzuordnen" mit Erklärung darunter. Fehler je Zeile in `.actions-error`, Erfolg als „Auf Standard gestellt." in der Statuszeile. Am Handy bricht der Knopf unter den Namen.
- **Agenten-Modelle** tragen unter der Auswahl den Hinweis „gilt für Claude Code und Anthropic API" in `.actions-hint`, ebenso der Standard im Reiter Modelle.
- **Status:** Abschnitt „Motoren" zwischen den Angaben und den Schlüsseln, gleiche Liste wie die Verfügbarkeit.

### Einstellungen: Werkzeuge je Motor im Status (Issue #667)
Nur im Reiter „Status“, mit eigenen Klassen unter `.settings-status-engines`. Die Motorliste im Reiter „Modelle“ bleibt bei ihrer bisherigen Form. Keine neuen Farben, keine Bewegung.
- **Motorzeile:** Name links, Bereitschaft rechts; darunter „Werkzeuge“ in `muted` links und die Kurzform in `ink` rechts. Unter 40rem steht die Kurzform links unter dem Label. Lücken und unbekannter Bestand sind Hinweise, keine Fehler; sie bleiben auch bei einem nicht bereiten Motor in `ink` lesbar.
- **Einzelheiten:** natives `details` mit `summary` „Einzelheiten“, nur bei aufzählbaren Angaben. Der native Dreiecksmarker bleibt sichtbar in `muted`; die ganze Zeile ist mindestens 2.75rem hoch, mit Radius 0.6rem und Hover `hover`/`ink`. Der Fokusring hat 2 px in `accent` mit 2 px Abstand. Enter und Leertaste bedienen den Aufklapper ohne eigene Tastaturlogik. Offen-Zustand je Motor und Fokus bleiben beim Aktualisieren erhalten.
- **Inhalt:** Gruppenlabels wie in der Schlüsselliste; Namen in normaler Schrift mit Gewicht 500, darunter Herkunft bzw. unveränderter Grund vom Server. Zuletzt die festen Lücken. Keine verschachtelten Karten oder zusätzlichen Trennlinien. Alle Namen, Gründe und Kurzformen brechen mit `overflow-wrap: anywhere` um, auch bei 64 Zeichen ohne Leerzeichen.
- **Erklärung:** unter der Liste eine `.actions-hint` mit dem Link „Werkzeuge im Ersatzmotor“ in der vorhandenen Linkfarbe. Die Doku öffnet in einem neuen Tab. Kennt der Server das Feld `tools` noch nicht, fehlen Werkzeugzeilen, Aufklapper und Erklärung.

### Einstellungen: Motor je Agent (Issue #678)
Nur vorhandene Bausteine, Farben und Abstände, keine neue Bewegung.
- **Motor** als Auswahl im aufgeklappten Agenten über Modell und Effort, mit „Standard (<Motor>)“ und den Motoren aus der Einstellungsantwort. Nicht bereite Motoren tragen den Zusatz „nicht installiert“ oder „nicht angemeldet“ und bleiben wählbar.
- **Modell und Effort** bei Codex und OpenCode mit dem vorhandenen Stil für deaktivierte Felder. Darunter in `.actions-hint` die Erklärung und ein Link zum Abschnitt Motor im Reiter Modelle. Bei Anthropic API bleiben die Felder aktiv; der Hinweis nennt volle Modellnamen und Zahlung je Verbrauch.
- **Agentenliste:** ein vom Standard abweichender Motor steht in der vorhandenen Metazeile neben Modell und Effort. Lange Zeilen brechen wie bisher um, auch bei 390 px.

### Einstellungen: Agenten verwalten (Issue #51)
Nur vorhandene Farben, keine Bewegung.
- **System-Prompt** oben im aufgeklappten Agenten (über Modell und Anweisungen): Label „System-Prompt“ mit Kennzeichnung als Pille (0.75rem/500, Fläche `hover`; „Standard“ in `muted`, „Angepasst“ und „Eigener Agent“ in `ink`), darunter der Hinweis auf die frische Session. Der Text steht in einer Fläche `code` mit Haarlinie und Radius 0.6rem, höchstens 16rem hoch, scrollt in sich, Zeilenumbrüche bleiben. „Bearbeiten“ ersetzt sie durch ein Feld wie das Passwortfeld (mindestens 12rem hoch) mit Zeichenzahl, Primärknopf „Speichern“ und leisem „Abbrechen“. „Auf Standard zurücksetzen“ nur bei angepassten mitgelieferten Agenten, mit neutraler Rückfrage (Fokus auf „Abbrechen“).
- **„Bei /board dabei“**: Segment-Steuerung An/Aus wie „Nur offline“, speichert sofort; General zeigt nur einen Hinweis.
- **„Neuer Agent“**: leiser Knopf oben im Reiter, klappt ein Formular mit Kennung, Beschreibung, System-Prompt, Modell und Effort auf. Fehler stehen direkt unter dem Feld (`.actions-error`, `aria-invalid`).
- **„Agent löschen …“** unten im aufgeklappten Agenten (nicht bei General): Rückfrage nennt die Topics, die zu General wechseln, als Liste und verlangt die Kennung in einem Feld; der Knopf ist bis dahin gesperrt. Neutral wie „Alle entfernen“, kein Rot: Mitgelieferte lassen sich wiederherstellen.
- **„Gelöschte Agenten“** unter der Liste: Zeilen mit Punkt, Name und Beschreibung, rechts leiser Knopf „Wiederherstellen“.
- **Meldung nach Anlegen, Löschen, Wiederherstellen** oben im Reiter: Erfolg in 0.8125rem `ink`, Teilerfolg im Stil des Hinweises „Datei ungültig“.

### Einstellungen: Benachrichtigungen (Issue #225)
Nur vorhandene Bausteine und Farben, keine Bewegung.
- **Native iPhone-Hülle (Issue #642):** Im Abschnitt für dieses Gerät steht statt Web-Push-Schalter und Browser-Hinweisen ein Satz in `.actions-hint` zu Apple nach der Kopplung und Telegram bis dahin. „Andere Geräte“ bleibt mit den vorhandenen APNs-Schaltern sichtbar, auch ohne Web Push und über HTTP im Heimnetz. Keine neuen Farben, Abstände oder Bewegung.
- **Reiter „Benachrichtigungen"** vor „Gerät“ (`#/einstellungen/benachrichtigungen`), nur mit `push.js`. Er nutzt wie die anderen Reiter das Raster mit drei Spalten; lange Namen trennen (`hyphens: auto`) statt über den Rand zu laufen.
- **Abschnitt „Benachrichtigungen auf diesem Gerät"** wie die Abschnitte im Reiter Modelle. Oben der Satz „Meldet sich, wenn die App geschlossen ist. Gilt nur für dieses Gerät." in `.settings-intro`. Der Schalter An / Aus ist dieselbe Segment-Steuerung wie „Bei /board dabei" (`role="radiogroup"`, Label „Benachrichtigungen"); darunter der Zustand in Klartext in `.actions-hint` („An: Dieses Gerät bekommt Benachrichtigungen." bzw. „Aus: …"). Während Einschalten oder Ausschalten laufen, steht „Einen Moment …" daneben, der Schalter ist gesperrt. Die Berechtigung des Browsers fragt erst der Tipp auf „An", nie das Öffnen.
- **Eingeschaltet** folgt eine Zeile wie in der Liste unten: Name dieses Geräts, darunter „zuletzt erreicht …" in 0.75rem `muted` (`tabular-nums`), rechts leiser Knopf „Umbenennen" (klappt ein Feld wie das Passwortfeld mit Primärknopf „Speichern" und leisem „Abbrechen" auf). Darunter leiser Knopf „Test senden"; Erfolg als „Test gesendet. …" in `.settings-status`, Fehler in `.actions-error`.
- **Erklärung statt toter Schalter:** Geht Push hier nicht, gibt es keinen Schalter, sondern einen Satz in `.actions-hint`: ohne sicheren Kontext (http im Heimnetz), auf iPhone/iPad im Browser („erst zum Home-Bildschirm hinzufügen … Ab iOS 16.4."), Browser ohne Push, Server ohne Schlüssel. Ist die Berechtigung blockiert, folgen die Wege zum Wiedererlauben als leise Liste (0.8125rem `muted`, je eine Zeile für iPhone/iPad, Android, Rechner) und „Danach diese Seite neu laden."
- **„Andere Geräte"** als eigener Abschnitt darunter: Liste mit Haarlinien wie die abweichenden Gespräche (`.settings-devices`), links Name und „zuletzt erreicht …" bzw. „noch nie erreicht", rechts leiser Knopf „Entfernen". Er fragt in derselben Zeile neutral nach („Entfernen?" in 600, „Entfernen" als leiser Knopf in `ink` 600, „Abbrechen" mit Fokus), kein Rot. Ohne weitere Geräte: „Keine anderen Geräte." in `.actions-hint`. Am Handy alle Knöpfe 2.75rem hoch.
- **Benachrichtigung selbst** (Service Worker): Symbol `icon-192.png`, Titel und Text aus dem Server, ohne Titel der Name aus `src/brand.ts` und „Neue Nachricht". Ein Tipp holt ein offenes Fenster nach vorn und führt es zum Ziel, sonst öffnet er die App dort.

### Einstellungen: Was sich meldet, Direktlink (Issue #226)
Nur vorhandene Bausteine und Farben, keine Bewegung.
- **„Was sich meldet"** unter „Test senden", nur wenn dieses Gerät an ist: Label mit Haarlinie oben (`.settings-push-categories`), darunter „Nie für das Gespräch, das gerade offen auf dem Bildschirm ist." in `.actions-hint`. Vier Zeilen Antworten, Rückfragen, Meldungen, „Inhalt in der Benachrichtigung zeigen", je Label, Segment-Steuerung An / Aus wie „Bei /board dabei" und ein Satz in `.actions-hint`. Speichert sofort, während des Speicherns „Einen Moment …" daneben und alle Schalter gesperrt; ein Fehler steht in `.actions-error` unter genau dieser Zeile.
- **Benachrichtigungen:** Antwort mit Gesprächstitel als Titel und „Antwort von <Agent>"; Rückfrage mit „<Name> fragt nach" und „<Art> · <Gesprächstitel>"; Meldung mit dem Absender („Pipeline", „Job" …) und „Neue Meldung" bzw. „Neue Datei". Mit „Inhalt zeigen" statt dessen die ersten 120 Zeichen als Klartext bzw. „Datei: <Name>". Je Gespräch ersetzt eine neue Benachrichtigung die alte.
- **Direktlink** `#/gespraech/<id>` öffnet genau dieses Gespräch (auch nach der Anmeldung), danach ist die Adresse wieder leer. Ein Tipp auf eine Benachrichtigung wechselt in einem offenen Fenster das Gespräch ohne Neuladen. Unbekanntes oder gelöschtes Gespräch: Direktchat offen, im Verbindungsbalken „Dieses Gespräch gibt es nicht mehr. Hier ist der Direktchat."

### Nachrichten (Signaturkomponente)
- **Nutzer:** rechtsbündige Blase in `bubble`, höchstens 85 % bzw. 36rem breit, Text mit erhaltenen Zeilenumbrüchen.
- **Antwort:** volle Spaltenbreite, keine Blase. Darüber ein Kopf mit Agentenpunkt und Agentenname (0.8125rem/600, `muted`); im DOM steht der Kopf hinter dem Inhalt und wird per `order: -1` davor gezeigt. Inhalt ist das vom Server gerenderte Markdown im Lesetext-Stil: Codeblöcke mit Rahmen und `code`-Fläche, Zitate als `code`-Fläche in `muted`, Tabellen mit Haarlinien und dunklerer Kopflinie.
- **Fußzeile der Antwort** (Issue #22): unter dem Inhalt, im DOM hinter dem Kopf. Links ein Icon-Knopf „Antwort kopieren" (zwei Blätter, 2.5rem, am Handy 2.75rem; ein negativer Rand lässt das Symbol mit der Textkante fluchten), daneben die Metazeile „Uhrzeit · Agent · Motor · Modell · Dauer" in Meta-Größe 0.75rem und `muted`, mit `tabular-nums`. Nur was die Nachricht mitbringt; ältere Antworten ohne Angaben zeigen nur den Knopf. Den Motor („Claude Code", „Codex", „OpenCode", Issues #126/#129) nennt nur eine Antwort, die ihn mitbringt, Fallback-Antworten nicht. Nach dem Kopieren steht 2 s „Kopiert" in `ink` daneben (`role="status"`), bei Misserfolg „Kopieren nicht möglich" in `error`. Keine Bewegung, keine neue Farbe.
- **Fehler:** volle Breite, `error-bg`, Rahmen `error-line`, Text `error`, Radius 0.75rem.
- **Stopp-Notiz:** Pille mit Haarlinie, `muted`, 0.875rem.
- **Zeitstempel** (Issue #186): bei Antworten vorn in der Metazeile, bei eigenen Nachrichten rechtsbündig 0.25rem unter der Blase bzw. den Anhängen, beides 0.75rem `muted` mit `tabular-nums`, ohne Umbruch in der Zeit. Heute „21:08", gestern „gestern 21:08", dieses Jahr „26.09. 21:08", sonst „26.09.2025 21:08", Zeitzone des Browsers. In der Fußzeile bricht nur die Metazeile um (die Fußzeile selbst bleibt eine Reihe, oben ausgerichtet, erste Textzeile mittig zum Knopf), Uhrzeit und „Kopiert" bleiben daneben. Als `<time datetime>`, das volle Datum („Samstag, 26. September 2026, 21:08 Uhr") steht im `title` und als unsichtbarer Text für Screenreader (`visually-hidden`), die Kurzform ist für sie verborgen. Ohne gültigen Zeitpunkt keine Zeit. Bleibt die Seite über Mitternacht offen, wird der Verlauf kurz danach bzw. beim Zurückkehren in den Tab neu gezeichnet. Keine Bewegung, keine neue Farbe.
- **Meldung** (Issue #47): Nachricht eines Dienstes (Pipeline, Briefing, Check-in, Watchdog, Watcher, Datei), keine Blase und kein Agentenkopf. Oben eine Zeile „Absender · Uhrzeit" in 0.75rem `muted`, Absender 600; unbekannte Absender erscheinen mit ihrer Kennung, ohne Angabe „Meldung". Darunter das Markdown des Servers in 0.9375rem `muted` an einer Haarlinie links (wie die Fortschrittsliste).
- **Rückfrage-Knöpfe** (Issue #115, Entscheidung 0017): unter einer Nachricht mit Rückfrage aus dem Register (Werkzeug-Freigabe, Merk-Vorschlag, „Weiter?", Topic-Zuordnung) eine umbrechende Reihe leiser Knöpfe (`button-quiet`, Abstand 0.35rem), Beschriftung aus dem Register nur als Text. Der erste Knopf trägt die Handlungsfarbe (`button-choice-primary`: Fläche `accent`, Text `accent-ink`, 500), die übrigen bleiben leise; kein Rot, auch nicht für „Ablehnen". Mindestens 2.25rem hoch, am Handy 2.75rem. Während ein Klick beim Server liegt, sind alle Knöpfe der Frage gesperrt (`aria-busy`), auch über Neuzeichnen und Gesprächswechsel hinweg. Nach der Entscheidung ersetzt eine Zeile in 0.8125rem `muted` mit `tabular-nums` die Knöpfe: „Erledigt: <Knopf> · im Browser/in Telegram/im Terminal · <Uhrzeit>" bzw. „Abgelaufen"; kommt 409, zeigt sie den gemeldeten Endzustand statt eines Fehlers. Andere Fehler stehen darunter in 0.8125rem `error` (`role="alert"`), die Knöpfe sind wieder frei. Steht die Frage in einem anderen Gespräch als ihrem eigenen (Kopie einer Web-Frage im Direktchat), gibt es keine Knöpfe, sondern die Zeile „Antwort im Gespräch, aus dem die Frage kommt." und einen leisen Knopf „Zum Gespräch". Keine Fläche um die Reihe, kein Schatten, keine Bewegung.
- **Dateikarte** (Issue #47): höchstens 28rem breit, Rahmen `line`, Fläche `raised`, Radius 0.6rem, kein Schatten. Blatt-Icon in `muted`, Name in `ink` 0.9375rem, Größe in 0.75rem `muted`, rechts ein leiser Knopf „Herunterladen" (am Handy 2.75rem hoch). PNG, JPEG, WebP und GIF zusätzlich als Vorschau darüber (höchstens 20rem hoch, Rahmen `line`, Radius 0.6rem). Steht in der Meldung nur der Dateiname, entfällt der Text über der Karte. HTML, PDF und Bilder haben vor „Herunterladen“ einen gleich gestalteten Knopf „Öffnen“; PDF öffnet in einem eigenen Tab, in der installierten App auf iPhone oder iPad fehlt er bei PDF (Issue #1013). Ein Bild öffnet „Öffnen“ im Betrachter, in der nativen iPhone-App als Link in neuem Fenster, den die App als Blatt mit „Fertig“ zeigt (Issue #1016). Die Vorschau ist ein Knopf („<Name> groß ansehen") und öffnet den Betrachter. In der installierten App auf iPhone oder iPad (Issue #708) sind „Herunterladen" und bei HTML „Öffnen" Knöpfe statt Links: „Herunterladen" lädt die Datei und öffnet den Teilen-Dialog des Systems, beim Laden steht „Lädt …" (`aria-busy`, 60 % Deckkraft); verfällt die Geste, heißt der Knopf „Sichern oder teilen". Hinweise und Fehler stehen in einer Zeile unter der Karte (0.8125rem, `muted` bzw. `error`, `role="status"`).
- **Betrachter** (Issue #708): Bild oder HTML-Datei über der ganzen Seite, ein `<dialog>` (`showModal`), Fläche `bg`, kein Schatten, keine Bewegung. Kopfzeile an einer Haarlinie: Dateiname in 0.9375rem/600 (eine Zeile, abgeschnitten), rechts „Schließen" als runder Knopf, 2.75rem, Fläche `raised`, Haarlinie `line`, Icon in `ink`; er bekommt beim Öffnen den Fokus. Die sicheren Ränder (`env(safe-area-inset-*)`) sind Innenabstand des Dialogs. Das Bild passt sich mittig ein, ein Tipp daneben, Escape oder „Schließen" schließt, der Fokus kehrt zum auslösenden Knopf zurück. Vergrößern (Issue #1016): links neben „Schließen" ein gleich gestalteter Knopf „Vergrößern"/„Einpassen" (Lupe mit Plus bzw. Minus, `aria-pressed`, nur bei Bildern), ein Tipp aufs Bild schaltet ebenso um (Originalgröße, mindestens doppelt so groß wie eingepasst, an der getippten Stelle). Zwei Finger, Strg/Cmd + Mausrad und das Trackpad in Safari vergrößern stufenlos vom Eingepassten bis zum Vierfachen davon, mindestens doppelte Bildgröße. Die Seite zoomt dabei nie selbst (`touch-action: pan-x pan-y`), Kopfzeile und „Schließen" bleiben stehen; vergrößert scrollt die Bühne, mit der Maus lässt sich das Bild ziehen. HTML füllt die Fläche unter der Kopfzeile als iframe auf weißem Blatt, auch im Dunkelmodus.
- **Dateiliste im Gespräch** (Issue #927): leiser Knopf „Dateien“ mit Zahl im Kopf, unter 40rem nur Dateisymbol und Zahl in einer eigenen Grid-Spalte vor dem Menü. Titel und Agent-/Motor-Reihe behalten ihren Platz. Die Liste öffnet einen Dialog auf `bg` mit Haarlinie `line`, Radius 0.75rem und höchstens 47.5rem Breite; am Handy füllt sie den Bildschirm mit Safe-Area-Innenabstand. Kein Schatten, keine Bewegung. „Schließen“ bekommt den Fokus; Escape gibt ihn an den Dateien-Knopf zurück. Suche und umbrechende Filterknöpfe stehen über der Liste, Auswahl mit `hover` und kräftiger Schrift. Trefferflächen sind mindestens 44 px hoch und breit. Einträge trennt eine Haarlinie: Art-Symbol, Quelle und Datum in 0.75rem `muted`, darunter die vorhandene Dateikarte über die verfügbare Breite, Bildvorschau höchstens 8rem hoch. „Im Verlauf zeigen“ ist ein leiser Knopf; das angesprungene Ziel erhält einen stehenden 2-px-Rahmen in `accent` und den Fokus. Abgelaufene Dateien behalten den vorhandenen Text ohne Vorschau und Download.
- **Einblenden:** neue Nachrichten (`data-fresh`) in 180 ms von 20 % Deckkraft und 4 px tiefer.

### Statuszeile (Signaturkomponente)
Solange ein Turn läuft, steht unter dem Verlauf eine Pille mit blauem Punkt, dem jüngsten Schritt ("Datei lesen …", "Formuliert die Antwort …") und einem Chevron. Klick klappt die Fortschrittsliste auf; der Chevron steht dann sofort um 180° gedreht, ohne Übergang. Die Liste hängt an einer Haarlinie links und zeigt drei Schrittarten: Werkzeug (normal), Snippet (kursiv), Hinweis (Fläche `hover`, Text `ink`, Radius 0.6rem).

### Login
Eine zentrierte Spalte von 21rem: Wortmarke 1.75rem, eine Zeile Einleitung in `muted`, Label 0.875rem/600, Passwortfeld, Primärknopf, Fehlertext in `error`.

### Künftige Meilensteine
- **M2 Telegram-Topics in der Seitenleiste:** Topics sind weitere Gruppen in derselben Liste. Gruppenlabel wie "Web-Gespräche" (Meta 600, `muted`), Einträge als Gesprächseintrag mit Agentenpunkt über `data-agent`, aktuelles Topic in `active` mit `aria-current`. Keine neuen Icons pro Topic, keine farbigen Flächen; ungelesene oder synchrone Zustände als leiser `muted`-Text oder mit dem bestehenden Punktformat. Die Schublade am Handy bleibt dieselbe.
- **M3 Einstellungen:** im Hauptbereich mit Kopfzeile und derselben Lesespalte (`--column`). Felder wie das Passwortfeld (Rahmen `line`, `raised`, Radius 0.75rem), Speichern als Primärknopf, Nebenaktionen als leise Knöpfe, Abschnittstrenner als Haarlinie, Fehler im Fehlerstil. Einstieg über das Zahnrad am Ende der Symbolzeile im Seitenleisten-Fuß; Darstellung und einzelne Abmeldung liegen gemäß Issue #816 im Reiter „Gerät“. Agentenfarben nur als Punkt neben Agentennamen, keine neuen Akzentfarben.

## Do's and Don'ts

### Do:
- **Do** jede Farbe über die Custom Properties auf `:root` beziehen und für jeden neuen Token sofort einen Wert im Dunkel-Block setzen.
- **Do** Agentenzugehörigkeit über `data-agent` plus 0.5rem-Punkt zeigen und den Namen in `muted` daneben setzen.
- **Do** laufende Arbeit über die Statuszeile und Senden/Stopp am selben Ort sichtbar machen.
- **Do** neue Bedienziele am Handy auf mindestens 2.75rem bringen und Safe-Area-Insets respektieren, auch links und rechts für das Querformat.
- **Do** Zustandswechsel (Hover, Aufklappen, Senden/Stopp) sofort umschalten; die beiden Bewegungen liegen auf der Kurve `--ease` (`cubic-bezier(0.2, 0.7, 0.2, 1)`) und stehen im `prefers-reduced-motion`-Block.
- **Do** Icons als inline SVG mit `currentColor`, Kontur 1.8 und runden Enden zeichnen.
- **Do** Tabellen und Code in sich scrollen lassen, nie die Seite.

### Don't:
- **Don't** eine zweite Akzentfarbe oder farbige Flächen einführen; Blau bleibt Handlung und Fokus.
- **Don't** Agentenfarben als Textfarbe, Hintergrund oder Rahmen einsetzen.
- **Don't** Webfonts, eine Display-Schrift oder Icon-Fonts laden; die Oberfläche lädt nichts von außen.
- **Don't** Karten, Blasen oder Listeneinträge mit Schatten absetzen; nur Eingabebox und offene Schublade haben einen.
- **Don't** Antworten in Blasen oder Rahmen setzen; nur die Nutzerblase ist eine Blase.
- **Don't** einen vom Nutzer gewollten Stopp rot darstellen.
- **Don't** weitere Bewegung als Einblenden und Schublade hinzufügen, auch keine Übergänge an Knöpfen oder am Chevron.


### Jobs (Issue #626)

- „Jobs“ steht als Koffer-Symbol neben „Offene Fäden“ im Fuß der Seitenleiste.
  Die Eckpille zählt zuerst Jobs mit Rückfrage (verstärktes `accent` auf `active`,
  siehe Zähler am Symbol), sonst laufende Jobs plus Jobs in der Platz-Warteschlange (`hover`/`ink`).
  Der Screenreader nennt laufende und auf Platz wartende Jobs getrennt.
  Ohne aktive Jobs bleibt sie verborgen; der Eintrag bleibt erreichbar.
- `#/jobs` öffnet dieselbe Lesespalte und Kopfzeile mit Zurück-Pfeil wie die
  Fäden. Gruppen: „Warten auf dich“, „Warten auf Platz“, „In Arbeit“, „Zuletzt beendet“.
  Die Platz-Warteschlange zeigt die tatsächliche Vergabereihenfolge mit Position.
  Simulator-Platz und Dringlichkeit stehen als Text in einer Meta-Zeile. Titel in
  0.9375rem/600, Status als Pille, Arbeitszeit, Laufnummer und Gespräch in der
  vorhandenen Meta-Zeile. Haarlinien statt Karten und Schatten.
- Die Frage lässt sich unter „Frage n beantworten“ aufklappen. Frage und
  Kontext sind Klartext; die Knöpfe sind dieselbe Auswahl-Komponente wie im
  Gespräch. Ohne zuordenbare Auswahl steht ein Hinweis statt wirkungsloser
  Knöpfe. Beim Abgleich bleiben geöffnete Fragen und der Fokus erhalten.
- Nur Aktionen der Quelle erscheinen. „Stoppen“ öffnet die vorhandene
  Bestätigungsfläche der Routinen, nennt den Titel und die Folge. Fokus liegt
  zuerst auf „Abbrechen“. Gewolltes Stoppen bleibt neutral, ohne Rot.
- Log und Bericht öffnen unter der Knopfzeile. Das Log steht als umbrechender
  Monospace-Text auf `code`, höchstens 24rem hoch. Der Bericht nutzt `.content`
  für Markdown. Beide nennen den Lauf und haben „Schließen“. Ein Laufwechsel
  entfernt alte Inhalte und Bestätigungen.
- Lade-, Leer- und Fehlerzustand nutzen die bestehenden Hinweisstile. Bei
  Fehlern bleibt der letzte Stand sichtbar, mit „Erneut laden“ und gesperrten
  Aktionen. Rückmeldungen stehen in einer `role="status"`-Zeile. Auf dem Handy
  sind Knöpfe und die Frage-Zeile mindestens 2.75rem hoch. Keine neuen Farben,
  Schriften oder Animationen.

### Pipelines (Issue #646)

- „Pipelines“ steht als Symbol zwischen „Jobs“ und „Sprachagenten“. Ohne
  Statusdaten fehlt der gesamte Eintrag. Die Eckpille zählt Wartende mit
  verstärktem `accent` auf `active` (siehe Zähler am Symbol), sonst Laufende mit
  `hover`/`ink`. Ein veralteter Stand behält den Zähler ohne Hervorhebung.
- `#/pipelines` verwendet Kopfzeile, Lesespalte, Haarlinien und Statuspillen
  der Jobs. Reihenfolge: „Warten auf dich“, „Angehalten“, „Läuft“, „Ruht“.
  Ruhe ist ein zunächst geschlossenes `details`; aufgeklappt steht der letzte
  Zustand dabei. Dauer wird aus dem Zeitstempel berechnet und kennt Tage.
- Die letzte Frage ist Klartext in einem `details` mit Datum, Chevron und
  Vorschau bis 150 Zeichen. Aufgeklappt ersetzt der ganze Text die Vorschau.
  „Zum Gespräch“ ist die einzige Aktion an einer Pipeline und erscheint nur
  mit vorhandenem Ziel. Es gibt keine Antwort- oder Steuerknöpfe.
- Die fünf letzten Ereignisse lassen sich aufklappen, mit Datum und Uhrzeit
  und festen Bezeichnungen für die Schritte. Kein freies Protokoll.
- Stopp- und Veralten-Hinweis stehen über der Liste auf `hover` mit `ink`.
  Ein alter Stand wird ausdrücklich als solcher bezeichnet. Eine unabhängige
  Uhr nimmt Warte-Hervorhebungen nach fünf Minuten zurück, auch ohne Antwort
  vom Server. Fehler erhalten den letzten Stand und bieten „Erneut laden“.
- Beim Abgleich bleiben aufgeklappte Bereiche, Fokus und Scrollposition
  erhalten. Frage, Ereignisse, Ruhe und Gespräch haben am Handy mindestens
  2.75rem Tippfläche. Dieselben Bausteine gelten in Hell und Dunkel.

#!/bin/sh
# Installer für tybo (Issue #144, Entscheidung 0009):
#
#   curl -fsSL https://tybo.ai/install | sh
#   curl -fsSL https://tybo.ai/install | sh -s -- [--dir <pfad>] [--yes] [--no-setup] [--help]
#
# Prüft, was fehlt, bietet die offizielle Bun-Installation an, holt tybo nach
# ~/tybo, installiert die Pakete und legt den Befehl tybo an. Vor dem
# Assistenten prüft er claude --version (PATH, sonst ~/.local/bin/claude).
# Ohne lauffähige CLI hält er mit Anleitung an; die Installation ist fertig.
# Andere Motoren: ausdrücklich bestätigen oder mit --no-setup später einrichten.
# Danach tybo setup im Terminal oder tybo setup --web im Browser.
# Ein zweiter Lauf aktualisiert eine vorhandene Installation.
# Ruft nie sudo auf und ändert selbst keine Shell-Startdateien.
#
# Oberhalb von main stehen nur Zuweisungen und Funktionen; der Aufruf steht in
# der letzten Zeile. Bricht der Download vorher ab, führt sh nichts aus.

set -eu

# Gleichlauf mit src/brand.ts (BRAND.repo), MIN_BUN_VERSION und engines.bun:
# tests/install-sh.test.ts
TYBO_DEFAULT_REPO_URL="https://github.com/cloudnutzer/tybo.git"
TYBO_MIN_BUN_VERSION="1.3.10"
BUN_INSTALLER_URL="https://bun.sh/install"
CLAUDE_INSTALL_CMD="curl -fsSL https://claude.ai/install.sh | bash"
# Frist für claude --version in Sekunden, wie claudeVersion in src/setup/providers.ts
CLAUDE_VERSION_TIMEOUT="15"

say() {
  printf 'tybo: %s\n' "$*"
}

die() {
  printf 'tybo: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<EOF
tybo installieren oder aktualisieren

Aufruf:
  curl -fsSL https://tybo.ai/install | sh
  curl -fsSL https://tybo.ai/install | sh -s -- [Optionen]
  sh install.sh [Optionen]

Optionen:
  --dir <pfad>   Zielordner (sonst \$TYBO_DIR, sonst ~/tybo)
  --yes          Bun ohne Rückfrage installieren bzw. aktualisieren
  --no-setup     Einrichtung am Ende nicht starten
  --help         diese Hilfe

Umgebungsvariablen (für Tests und eigene Kopien):
  TYBO_DIR       Zielordner, wenn --dir fehlt
  TYBO_REPO_URL  Repo zum Klonen (Standard $TYBO_DEFAULT_REPO_URL)
  TYBO_BRANCH    Branch (Standard master)
  TYBO_TTY       Terminal für Rückfragen und Einrichtung (Standard /dev/tty)
  BUN_INSTALL    Bun-Ordner (Standard ~/.bun)

Ein zweiter Lauf im selben Ordner holt den neuesten Stand (git pull --ff-only)
und startet die Einrichtung nicht noch einmal. Wurde die Historie von tybo neu
aufgebaut (wie mit 2.16.0), setzt er einen Klon ohne eigene Commits und ohne
lokale Änderungen auf den neuen Stand; .env, config/ und data/ bleiben. Node.js und die Claude CLI
installiert dieses Skript nicht.
EOF
}

manual_guide() {
  printf '%s/blob/master/docs/einrichtung.md' "${TYBO_DEFAULT_REPO_URL%.git}"
}

# Terminal für Rückfragen: lässt es sich öffnen? (Kein test -t, damit TYBO_TTY
# in Tests auch eine Datei mit Antworten sein kann.)
have_tty() {
  (: <"$tty") 2>/dev/null
}

# Browser nur an einer lokalen grafischen Sitzung anbieten. Ein weitergeleitetes
# DISPLAY in SSH zählt nicht; unter Linux reicht eine Textkonsole nicht aus.
have_desktop() {
  if [ -n "${SSH_CONNECTION:-}" ] || [ -n "${SSH_TTY:-}" ] || [ -n "${SSH_CLIENT:-}" ]; then
    return 1
  fi
  case $system in
    Darwin) return 0 ;;
    Linux) [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ] ;;
    *) return 1 ;;
  esac
}

# Rückfrage mit Standard Ja; nur aufrufen, wenn have_tty zutrifft
ask_yes() {
  printf 'tybo: %s [J/n] ' "$1"
  answer=""
  IFS= read -r answer <"$tty" || true
  case $answer in
    "" | j | J | ja | Ja | JA | y | Y | yes) return 0 ;;
    *) return 1 ;;
  esac
}

# Ohne Claude nur nach ausdrücklicher Bestätigung; --yes gilt allein für Bun.
# Leere Eingabe und Dateiende sind Nein, auch bei einer unvollständigen Zeile.
confirm_other_engine() {
  say 'Keine lauffähige Claude CLI gefunden. Ohne Claude-Konto im Schritt „Modelle und Fallback“ einen anderen Motor wählen, etwa Codex.'
  printf 'tybo: Einrichtung trotzdem mit einem anderen Motor starten? [j/N] '
  answer=""
  IFS= read -r answer <"$tty" || answer=""
  printf '\n'
  case $answer in
    j | J | ja | Ja | JA | y | Y | yes) return 0 ;;
    *) return 1 ;;
  esac
}

# true, wenn Version $1 mindestens $2 ist (x.y.z; Zusätze wie -canary zählen nicht)
version_at_least() {
  have=${1%%[-+ ]*}
  want=$2
  case $have in "" | *[!0-9.]*) return 1 ;; esac
  old_ifs=$IFS
  IFS=.
  # shellcheck disable=SC2086 # Zerlegen an Punkten ist hier gewollt
  set -- $have
  h1=${1:-0} h2=${2:-0} h3=${3:-0}
  # shellcheck disable=SC2086
  set -- $want
  IFS=$old_ifs
  w1=${1:-0} w2=${2:-0} w3=${3:-0}
  [ "$h1" -ne "$w1" ] && { [ "$h1" -gt "$w1" ]; return; }
  [ "$h2" -ne "$w2" ] && { [ "$h2" -gt "$w2" ]; return; }
  [ "$h3" -ge "$w3" ]
}

# Repo-Adresse vergleichbar machen: HTTPS, ssh:// und git@host:pfad, mit und
# ohne .git, ohne Benutzer, klein geschrieben
normalize_repo_url() {
  printf '%s\n' "$1" | sed \
    -e 's#/*$##' \
    -e 's#\.git$##' \
    -e 's#^[A-Za-z][A-Za-z0-9+.-]*://##' \
    -e 's#^[^@/]*@##' \
    -e 's#^\([^/:]*\):#\1/#' | tr '[:upper:]' '[:lower:]'
}

# Wert für ausgegebene Befehle zum Kopieren: unverändert, wenn nur harmlose
# Zeichen drin sind, sonst in einfachen Anführungszeichen ('\'' für ')
shell_quote() {
  case $1 in
    "" | *[!A-Za-z0-9_./:@%+=,-]*)
      printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
      ;;
    *) printf '%s' "$1" ;;
  esac
}

parse_args() {
  while [ $# -gt 0 ]; do
    case $1 in
      --dir)
        if [ $# -lt 2 ] || [ -z "$2" ]; then
          die "--dir braucht einen Ordner, etwa --dir ~/tybo."
        fi
        target_dir=$2
        shift 2
        ;;
      --dir=*)
        target_dir=${1#--dir=}
        [ -n "$target_dir" ] || die "--dir braucht einen Ordner, etwa --dir ~/tybo."
        shift
        ;;
      --yes | -y) assume_yes=1; shift ;;
      --no-setup) run_setup=0; shift ;;
      --help | -h) show_help=1; shift ;;
      *) die "unbekannte Option: $1. Alle Optionen zeigt: sh install.sh --help" ;;
    esac
  done
}

# Schritt 1: kein Root
check_not_root() {
  if [ "$(id -u)" = "0" ]; then
    die "bitte ohne sudo ausführen (nicht als root). tybo gehört in dein eigenes Benutzerkonto."
  fi
}

# Schritt 2: macOS oder Linux (auch WSL)
check_system() {
  system=$(uname -s)
  case $system in
    Darwin | Linux) ;;
    *) die "dieses System ($system) unterstützt der Installer nicht. Anleitung von Hand: $(manual_guide)" ;;
  esac
}

# Schritt 3: Git muss da sein, der Installer installiert es nicht
check_git() {
  if command -v git >/dev/null 2>&1; then
    if [ "$system" = "Darwin" ]; then
      # macOS liefert auch ohne Entwicklerwerkzeuge einen Git-Platzhalter.
      # Erst der Aufruf prüft ihn und kann das Installationsfenster öffnen.
      git --version >/dev/null 2>&1 ||
        die "Git fehlt. Es öffnet sich gleich ein Fenster von macOS: auf Installieren klicken, warten, dann diesen Befehl erneut ausführen. Öffnet sich kein Fenster: xcode-select --install"
    fi
    return 0
  fi
  if [ "$system" = "Darwin" ]; then
    die "Git fehlt. Installieren mit: xcode-select --install, danach diesen Befehl erneut ausführen."
  fi
  die "Git fehlt. Installieren mit: sudo apt install git (Debian, Ubuntu) bzw. sudo dnf install git (Fedora), danach diesen Befehl erneut ausführen."
}

# Zielordner einordnen, bevor irgendetwas geändert wird (auch vor Bun):
# mode=fresh (fehlt oder leer), mode=update (passender Klon, sauber,
# richtiger Branch, lässt sich vorspulen) oder mode=rebuild (dasselbe, aber
# die öffentliche Historie wurde neu aufgebaut). Sonst Abbruch.
inspect_target() {
  case $target_dir in
    /*) ;;
    *) target_dir="$(pwd)/$target_dir" ;;
  esac
  target_q=$(shell_quote "$target_dir")
  if [ ! -e "$target_dir" ]; then
    mode=fresh
    return 0
  fi
  not_ours="$target_dir gehört nicht zu tybo, nichts geändert. Einen anderen Ordner wählen: --dir <pfad>"
  [ -d "$target_dir" ] || die "$not_ours"
  if [ -z "$(ls -A "$target_dir")" ]; then
    mode=fresh
    return 0
  fi

  # Wurzel eines Git-Klons, kein Unterordner
  real_dir=$(cd "$target_dir" && pwd -P) || die "$not_ours"
  if ! top=$(git -C "$target_dir" rev-parse --show-toplevel 2>/dev/null); then
    die "$not_ours"
  fi
  [ "$top" = "$real_dir" ] || die "$not_ours"

  if ! origin=$(git -C "$target_dir" remote get-url origin 2>/dev/null); then
    die "$not_ours"
  fi
  if [ "$(normalize_repo_url "$origin")" != "$(normalize_repo_url "$repo_url")" ]; then
    die "$not_ours"
  fi

  branch_now=$(git -C "$target_dir" symbolic-ref --short -q HEAD 2>/dev/null || true)
  if [ "$branch_now" != "$branch" ]; then
    die "$target_dir steht auf Branch ${branch_now:-(keiner)}, nicht auf $branch, nichts geändert. Zurück mit: cd $target_q && git checkout $branch"
  fi

  local_changes="lokale Änderungen in $target_dir, nichts geändert. Anzeigen mit: cd $target_q && git status; eigene Änderungen sichern (etwa mit git stash) und diesen Befehl erneut ausführen."
  changes=$(git -C "$target_dir" status --porcelain --untracked-files=no) || die "$local_changes"
  case $changes in
    "") ;;
    " M config/mcp-servers.json")
      # Nur eine gewöhnliche, ungestagte Datei. Index, Löschungen, Links und
      # jede weitere Änderung bleiben beim bisherigen Abbruch.
      if [ ! -f "$target_dir/config/mcp-servers.json" ] || [ -L "$target_dir/config/mcp-servers.json" ]; then
        die "$local_changes"
      fi
      migrate_mcp=1
      ;;
    *) die "$local_changes" ;;
  esac

  if ! git -C "$target_dir" fetch origin "$branch"; then
    die "neuen Stand nicht erreichbar (git fetch fehlgeschlagen), nichts geändert. Internetverbindung prüfen und erneut versuchen."
  fi
  if git -C "$target_dir" merge-base --is-ancestor HEAD FETCH_HEAD; then
    mode=update
  elif git -C "$target_dir" merge-base HEAD FETCH_HEAD >/dev/null 2>&1; then
    die "$target_dir weicht vom Stand auf origin/$branch ab (eigene Commits), nichts geändert. Anzeigen mit: cd $target_q && git log origin/$branch..HEAD"
  else
    inspect_rebuild
  fi
  if [ "$migrate_mcp" = 1 ]; then
    # Ausnahme nur für den einmaligen Wechsel zu einer ignorierten Datei.
    # Alle Prüfungen lesen nur; auch bei einem Abbruch bleibt die Nutzerfassung.
    new_head=$(git -C "$target_dir" rev-parse --verify -q "FETCH_HEAD^{commit}") || die "$local_changes"
    mcp_tracked=$(git -C "$target_dir" ls-tree --name-only "$new_head" -- config/mcp-servers.json) || die "$local_changes"
    [ -z "$mcp_tracked" ] || die "$local_changes"
    if ! git -C "$target_dir" show "$new_head:.gitignore" | grep -Fxq 'config/mcp-servers.json'; then
      die "$local_changes"
    fi
  fi
}

# Kein gemeinsamer Vorfahre mit dem neuen Stand: Die öffentliche Historie
# wurde neu aufgebaut (tybo 2.16.0, ein Commit ohne Vorgänger). Aktualisiert
# wird nur, wenn HEAD ein früher veröffentlichter Stand ist und kein Pfad des
# neuen Stands eine ungetrackte oder ignorierte Datei überschreiben würde.
# Getrackte lokale Änderungen hat inspect_target bis auf die MCP-Datei ausgeschlossen.
inspect_rebuild() {
  new_head=$(git -C "$target_dir" rev-parse --verify -q "FETCH_HEAD^{commit}") ||
    die "neuen Stand nicht lesbar (FETCH_HEAD), nichts geändert. Erneut versuchen."
  if ! head_was_published; then
    die "die Historie von tybo wurde neu aufgebaut, und $target_dir enthält eigene Commits auf der alten Historie, nichts geändert. Eigene Commits erst sichern, etwa mit: cd $target_q && git branch meine-sicherung; danach: git reset --hard origin/$branch und diesen Befehl erneut ausführen."
  fi
  # Git überschreibt beim Auspacken auch ignorierte Dateien (etwa unter
  # models/). Deshalb vorher: Pfade, die der neue Stand neu verwaltet, dürfen
  # im Ordner noch nicht liegen.
  if ! added=$(git -C "$target_dir" -c core.quotePath=false diff --name-only --no-renames --diff-filter=A HEAD "$new_head"); then
    die "neuen Stand nicht mit dem alten vergleichbar (git diff fehlgeschlagen), nichts geändert. Erneut versuchen."
  fi
  in_the_way=$(printf '%s\n' "$added" | while IFS= read -r path; do
    [ -n "$path" ] || continue
    if [ -e "$target_dir/$path" ] || [ -L "$target_dir/$path" ]; then printf ' %s' "$path"; fi
  done)
  if [ -n "$in_the_way" ]; then
    die "die Historie von tybo wurde neu aufgebaut, aber der neue Stand würde Dateien in $target_dir überschreiben, die Git dort nicht verwaltet:$in_the_way. Nichts geändert; diese Dateien wegsichern und diesen Befehl erneut ausführen."
  fi
  mode=rebuild
}

# true, wenn HEAD in einem Stand enthalten ist, der schon einmal von origin
# kam: ein früherer Wert von origin/<branch> (Reflog) oder ein Versionstag
# v* aus dem Klon. Eigene Commits stehen in keinem davon.
head_was_published() {
  hp_head=$(git -C "$target_dir" rev-parse --verify -q "HEAD^{commit}") || return 1
  hp_refs=$(git -C "$target_dir" log -g --format=%H "refs/remotes/origin/$branch" 2>/dev/null || true)
  hp_tags=$(git -C "$target_dir" tag -l 'v*' 2>/dev/null || true)
  for hp_ref in $hp_refs $hp_tags; do
    if git -C "$target_dir" merge-base --is-ancestor "$hp_head" "$hp_ref" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

find_bun() {
  if command -v bun >/dev/null 2>&1; then
    command -v bun
  elif [ -x "$bun_home/bin/bun" ]; then
    printf '%s\n' "$bun_home/bin/bun"
  else
    return 1
  fi
}

bun_version() {
  "$1" --version 2>/dev/null || true
}

need_for_installer() {
  for tool in bash curl unzip; do
    command -v "$tool" >/dev/null 2>&1 && continue
    if [ "$system" = "Darwin" ]; then
      die "$tool fehlt, der Bun-Installer braucht es. Unter macOS gehört es zum System; Xcode-Werkzeuge nachholen: xcode-select --install"
    fi
    die "$tool fehlt, der Bun-Installer braucht bash, curl und unzip. Installieren mit: sudo apt install $tool (Debian, Ubuntu) bzw. sudo dnf install $tool (Fedora)"
  done
}

# Rückfrage für Bun-Installation oder -Upgrade; ohne Ja Abbruch mit dem Befehl
confirm_bun() {
  question=$1
  manual=$2
  [ "$assume_yes" = 1 ] && return 0
  if ! have_tty; then
    die "Bun fehlt oder ist zu alt, und ohne Terminal kann ich nicht fragen. Selbst ausführen: $manual, danach diesen Befehl erneut; oder mit --yes starten."
  fi
  ask_yes "$question" || die "abgebrochen, nichts installiert. Selbst ausführen: $manual, danach diesen Befehl erneut."
}

run_bun_installer() {
  need_for_installer
  installer=$(mktemp "${TMPDIR:-/tmp}/tybo-bun-install.XXXXXX") || die "kein Platz für eine temporäre Datei. TMPDIR prüfen und erneut versuchen."
  # Erst ganz laden, dann ausführen: bei curl | bash sähe set -e einen
  # Downloadfehler links der Pipe nicht.
  if ! curl -fsSL "$BUN_INSTALLER_URL" -o "$installer" || [ ! -s "$installer" ]; then
    rm -f "$installer"
    die "Bun-Installer ließ sich nicht laden ($BUN_INSTALLER_URL). Internetverbindung prüfen und erneut versuchen."
  fi
  say "starte den offiziellen Bun-Installer (er trägt Bun selbst in deine Shell-Startdatei ein)"
  if ! BUN_INSTALL="$bun_home" bash "$installer" </dev/null; then
    rm -f "$installer"
    die "der Bun-Installer ist fehlgeschlagen. Meldung oben lesen, dann selbst ausführen: curl -fsSL $BUN_INSTALLER_URL | bash"
  fi
  rm -f "$installer"
  [ -x "$bun_home/bin/bun" ] || die "Bun ist nach der Installation nicht unter $bun_home/bin/bun. Neues Terminal öffnen und diesen Befehl erneut ausführen."
  bun_cmd="$bun_home/bin/bun"
}

# Schritt 4: Bun vorhanden und aktuell genug
ensure_bun() {
  manual_install="curl -fsSL $BUN_INSTALLER_URL | bash"
  if ! bun_cmd=$(find_bun); then
    say "Bun fehlt (gesucht im PATH und unter $bun_home/bin)."
    confirm_bun "Bun jetzt mit dem offiziellen Installer von bun.sh installieren?" "$manual_install"
    run_bun_installer
  fi
  version=$(bun_version "$bun_cmd")
  if ! version_at_least "$version" "$TYBO_MIN_BUN_VERSION"; then
    say "Bun ${version:-(unbekannte Version)} ist zu alt, tybo braucht $TYBO_MIN_BUN_VERSION oder neuer."
    confirm_bun "Bun jetzt mit bun upgrade aktualisieren?" "bun upgrade"
    if ! "$bun_cmd" upgrade </dev/null; then
      die "bun upgrade ist fehlgeschlagen. Selbst ausführen: bun upgrade, danach diesen Befehl erneut."
    fi
    version=$(bun_version "$bun_cmd")
    version_at_least "$version" "$TYBO_MIN_BUN_VERSION" ||
      die "Bun ist nach dem Upgrade noch ${version:-(unbekannte Version)}, gebraucht wird $TYBO_MIN_BUN_VERSION. Selbst ausführen: $manual_install"
  fi
  say "Bun $version gefunden: $bun_cmd"
  # Folgeprozesse (tybo setup, launchd-Einrichtung) suchen Bun über den PATH
  PATH="${bun_cmd%/*}:$PATH"
  export PATH
}

# Nutzerfassung auch bei fehlgeschlagenem Pull, read-tree oder Signal zurücklegen.
# Scheitert das Zurücklegen, bleibt die private Zwischenkopie zur Rettung liegen.
restore_mcp() {
  [ -n "$mcp_backup" ] || return 0
  if cp -p "$mcp_backup/original" "$target_dir/config/mcp-servers.json"; then
    rm -rf "$mcp_backup"
    mcp_backup=""
  else
    printf 'tybo: %s\n' "config/mcp-servers.json ließ sich nicht zurücklegen. Die Sicherung liegt in $mcp_backup/original; diese Datei zurückkopieren." >&2
    return 1
  fi
}

prepare_mcp() {
  [ "$migrate_mcp" = 1 ] || return 0
  # Erst nach Fetch, Vorfahrenprüfung, Prüfung auf Kollisionen und Bun-Prüfung.
  mcp_backup=$(mktemp -d "${TMPDIR:-/tmp}/tybo-mcp-umstieg.XXXXXX") ||
    die "kein Platz für die MCP-Sicherung, nichts geändert. TMPDIR prüfen und erneut versuchen."
  if ! cp -p "$target_dir/config/mcp-servers.json" "$mcp_backup/original"; then
    rm -rf "$mcp_backup"
    die "config/mcp-servers.json ließ sich nicht sichern, nichts geändert. Leserechte prüfen."
  fi
  trap 'restore_mcp' 0
  trap 'exit 1' 1 2 15
  # Auch den unveränderten Index auffrischen: read-tree prüft dessen Dateistand.
  git -C "$target_dir" restore --source=HEAD --staged --worktree -- config/mcp-servers.json ||
    die "config/mcp-servers.json ließ sich nicht für das Update vorbereiten. Die Nutzerfassung wird zurückgelegt."
}

# Schritt 5: tybo holen oder aktualisieren
fetch_tybo() {
  prepare_mcp
  if [ "$mode" = fresh ]; then
    say "hole tybo nach $target_dir"
    git clone --branch "$branch" "$repo_url" "$target_dir" ||
      die "git clone ist fehlgeschlagen. Internetverbindung und Git prüfen (git --version), dann erneut versuchen."
  elif [ "$mode" = rebuild ]; then
    say "die Historie von tybo wurde neu aufgebaut. Setze $target_dir auf den neuen Stand; .env, config/, data/, logs/ und models/ bleiben."
    # Wie ein Checkout: Arbeitsbaum und Index auf den neuen Stand, dann den
    # Branch. Ungetrackte Dateien im Weg hat inspect_rebuild ausgeschlossen.
    git -C "$target_dir" read-tree -m -u HEAD "$new_head" ||
      die "der neue Stand ließ sich nicht auspacken. Meldung oben lesen; Stand anzeigen mit: cd $target_q && git status"
    git -C "$target_dir" update-ref -m "tybo: neue Historie" "refs/heads/$branch" "$new_head" ||
      die "Branch $branch ließ sich nicht umstellen. Von Hand: cd $target_q && git reset --hard origin/$branch"
  else
    say "aktualisiere $target_dir"
    # Stand vor dem Pull, damit finish() Änderungen in db/ über alle neuen Commits sieht
    old_head=$(git -C "$target_dir" rev-parse HEAD 2>/dev/null || true)
    pull_ref=$branch
    # Nur den geprüften Stand holen, auch wenn origin inzwischen weiter ist.
    [ "$migrate_mcp" = 0 ] || pull_ref=$new_head
    git -C "$target_dir" pull --ff-only origin "$pull_ref" ||
      die "git pull ist fehlgeschlagen. Meldung oben lesen; Stand anzeigen mit: cd $target_q && git status"
  fi
  if [ "$migrate_mcp" = 1 ]; then
    restore_mcp || die "Update beendet, aber die MCP-Sicherung muss von Hand zurückkopiert werden."
    trap - 0 1 2 15
    say "config/mcp-servers.json enthält eigene Einträge. Sie bleibt erhalten und gehört ab jetzt dir."
  fi
}

# Schritt 6: Pakete und Befehl tybo
install_packages() {
  say "installiere Pakete"
  (cd "$target_dir" && "$bun_cmd" install --frozen-lockfile </dev/null) ||
    die "bun install ist fehlgeschlagen. Meldung oben lesen, dann erneut: cd $target_q && bun install --frozen-lockfile"
  (cd "$target_dir" && "$bun_cmd" link </dev/null) ||
    die "bun link ist fehlgeschlagen. Meldung oben lesen, dann erneut: cd $target_q && bun link"
}

# Schritt 7: Einrichtung bei neuer Installation, Hinweis bei Aktualisierung
finish() {
  if [ "$mode" = update ] || [ "$mode" = rebuild ]; then
    commit=$(git -C "$target_dir" rev-parse --short HEAD 2>/dev/null || printf '?')
    say "Aktualisiert auf $commit. Läuft tybo schon, einmal neu starten: cd $target_q && bun run restart:request \"Update\""
    # Neue Migrationen (Issue #560): db/ zwischen altem und neuem Stand verglichen. Ist das
    # nicht feststellbar (kein alter Stand, Fehler von git), lieber den Hinweis zeigen
    db_changed=1
    if [ -n "${old_head:-}" ] && git -C "$target_dir" diff --quiet "$old_head" HEAD -- db 2>/dev/null; then
      db_changed=0
    fi
    if [ "$db_changed" = 1 ]; then
      say "Die Datenbank bekommt neue Migrationen. Vor dem Neustart einspielen: cd $target_q && tybo setup datenbank"
    fi
  elif [ "$run_setup" = 1 ] && have_tty; then
    inspect_claude
    case $claude_state in
      path | local) ;;
      *)
        if ! confirm_other_engine; then
          setup_waiting_claude=1
          return 0
        fi
        ;;
    esac
    set -- setup
    setup_input=$tty
    if have_desktop && ask_yes "Einrichtung im Browser öffnen?"; then
      set -- setup --web
      setup_input=/dev/null
      say "tybo ist installiert. Jetzt startet die Einrichtung (tybo setup --web)."
      say "Adresse und Einmal-Code stehen gleich hier im Terminal; öffne die Adresse im Browser und gib dort den Code ein."
    else
      say "tybo ist installiert. Jetzt startet die Einrichtung (tybo setup)."
    fi
    # Direkt mit bun: das Shebang-Flag --no-env-file greift hier nicht von selbst.
    # TYBO_ROOT fest auf den Zielordner, sonst bearbeitete ein geerbter Wert
    # die .env einer anderen Installation.
    # Kein die: die Hinweise aus final_hints (PATH, Node.js, Claude CLI) braucht
    # der Fortsetzungsbefehl erst recht; main endet danach mit Exit 1.
    # Beide Wege bekommen eine eigene Eingabequelle, nie die Skript-Pipe.
    if ! TYBO_ROOT="$target_dir" "$bun_cmd" --no-env-file "$target_dir/scripts/tybo.ts" "$@" <"$setup_input"; then
      printf 'tybo: %s\n' "Einrichtung nicht abgeschlossen. Später weiter mit: cd $target_q && tybo setup" >&2
      setup_failed=1
    fi
  else
    say "tybo ist installiert. Weiter mit: cd $target_q && tybo setup"
    say "Oder im Browser: cd $target_q && tybo setup --web"
  fi
}

# Pfad vergleichbar machen: doppelte / zusammenfassen, / am Ende weg (außer bei /)
norm_dir() {
  v=$1
  while :; do
    case $v in
      *//*) v=${v%%//*}/${v#*//} ;;
      *) break ;;
    esac
  done
  [ "$v" = "/" ] || v=${v%/}
  printf '%s' "$v"
}

# Variable nach einem $ am Anfang von $rc_s: $NAME oder ${NAME}. Bekannt sind
# HOME, PATH (Stand bis zu dieser Zeile, $rc_path) und BUN_INSTALL ($rc_bun).
# Alles andere, auch ${NAME:-…}, wird zum Platzhalter. Kein Name oder keine
# schließende Klammer: return 1.
rc_var() {
  case $rc_s in
    "{"*)
      rc_var_name=${rc_s#?}
      case $rc_var_name in *"}"*) ;; *) return 1 ;; esac
      rc_var_name=${rc_var_name%%\}*}
      rc_s=${rc_s#*\}}
      ;;
    [A-Za-z_]*)
      rc_var_name=${rc_s%%[!A-Za-z0-9_]*}
      rc_s=${rc_s#"$rc_var_name"}
      ;;
    *) return 1 ;;
  esac
  case $rc_var_name in
    HOME) rc_out=$rc_out$HOME ;;
    PATH) rc_out=$rc_out$rc_path ;;
    BUN_INSTALL) rc_out=$rc_out$rc_bun ;;
    *) rc_out=$rc_out$rc_unknown ;;
  esac
}

# Wert einer Zuweisung aus einer Startdatei so auswerten, wie die Shell es
# täte, soweit das ohne Ausführen geht: einfache und doppelte
# Anführungszeichen, ~ am Anfang und nach einem : (nur ohne
# Anführungszeichen), Variablen über rc_var. Ergebnis in rc_out, der Rest der
# Zeile hinter dem Wert in rc_rest. Befehlsersetzung, Backslash, ~benutzer
# oder ein offenes Anführungszeichen: return 1.
rc_expand() {
  rc_s=$1
  rc_out=""
  rc_rest=""
  rc_q=""
  rc_start=1
  while [ -n "$rc_s" ]; do
    rc_c=${rc_s%"${rc_s#?}"}
    rc_s=${rc_s#?}
    if [ "$rc_q" = "'" ]; then
      if [ "$rc_c" = "'" ]; then rc_q=""; else rc_out=$rc_out$rc_c; fi
      continue
    fi
    case $rc_c in
      '"')
        if [ -n "$rc_q" ]; then rc_q=""; else rc_q='"'; fi
        rc_start=0
        ;;
      "'")
        if [ -n "$rc_q" ]; then rc_out=$rc_out$rc_c; else rc_q="'"; fi
        rc_start=0
        ;;
      '$')
        rc_var || return 1
        rc_start=0
        ;;
      '`' | \\)
        return 1
        ;;
      '~')
        if [ -z "$rc_q" ] && [ "$rc_start" = 1 ]; then
          case $rc_s in "" | /* | :*) rc_out=$rc_out$HOME ;; *) return 1 ;; esac
        else
          rc_out=$rc_out$rc_c
        fi
        rc_start=0
        ;;
      :)
        rc_out=$rc_out$rc_c
        if [ -z "$rc_q" ]; then rc_start=1; else rc_start=0; fi
        ;;
      [[:space:]] | ';' | '&' | '|' | '<' | '>' | '(' | ')')
        if [ -z "$rc_q" ]; then
          rc_rest=$rc_c$rc_s
          return 0
        fi
        rc_out=$rc_out$rc_c
        rc_start=0
        ;;
      *)
        rc_out=$rc_out$rc_c
        rc_start=0
        ;;
    esac
  done
  [ -z "$rc_q" ]
}

# true, wenn hinter dem Wert ($rc_rest) nichts steht, das die Zuweisung auf
# einen einzelnen Befehl beschränkt (PATH=… befehl) oder in eine Unter-Shell
# schiebt (… | befehl, … &)
rc_assignment_ends() {
  rc_rest=${rc_rest#"${rc_rest%%[![:space:]]*}"}
  case $rc_rest in
    "" | "#"* | ";"* | "&&"*) return 0 ;;
  esac
  return 1
}

# true, wenn eine neue Sitzung mit der Startdatei $1 den Bun-Ordner im PATH
# hat. Liest die Datei nur, führt sie nie aus. Wertet jede nicht
# auskommentierte Zuweisung an PATH und BUN_INSTALL der Reihe nach aus
# (rc_expand; eine spätere Zuweisung ohne $PATH ersetzt also frühere) und
# prüft am Ende, ob ein Eintrag des entstandenen PATH genau $bun_home/bin ist.
# Was sich so nicht bestimmen lässt, zählt nie für Bun.
rc_adds_bun() {
  [ -f "$1" ] && [ -r "$1" ] || return 1
  # Platzhalter für Werte, die sich ohne Ausführen nicht bestimmen lassen.
  # Ein PATH-Eintrag, der ihn enthält, ist nie der Bun-Ordner.
  rc_unknown='%unbekannt%'
  rc_path=$rc_unknown
  rc_bun=$rc_unknown
  while IFS= read -r rc_line || [ -n "$rc_line" ]; do
    rc_line=${rc_line#"${rc_line%%[![:space:]]*}"}
    case $rc_line in
      export[[:space:]]*)
        rc_line=${rc_line#export}
        rc_line=${rc_line#"${rc_line%%[![:space:]]*}"}
        ;;
    esac
    case $rc_line in
      PATH=* | BUN_INSTALL=*) ;;
      *) continue ;;
    esac
    if rc_expand "${rc_line#*=}"; then
      rc_assignment_ends || continue
    else
      rc_out=$rc_unknown
    fi
    case $rc_line in
      PATH=*) rc_path=$rc_out ;;
      *) rc_bun=$rc_out ;;
    esac
  done <"$1"
  rc_want=$(norm_dir "$bun_home/bin")
  rc_rest=$rc_path:
  while [ -n "$rc_rest" ]; do
    rc_dir=${rc_rest%%:*}
    rc_rest=${rc_rest#*:}
    if [ "$(norm_dir "$rc_dir")" = "$rc_want" ]; then return 0; fi
  done
  return 1
}

# Erste Startdatei der Login-Shell ($SHELL), die Bun schon in den PATH
# bringt; ausgegeben als ~/<name>. Andere Shells: keine Suche.
bun_rc_file() {
  case ${SHELL:-} in
    */zsh | zsh) rc_names=".zshrc" ;;
    */bash | bash) rc_names=".bashrc .bash_profile" ;;
    *) return 1 ;;
  esac
  for rc_name in $rc_names; do
    if rc_adds_bun "$HOME/$rc_name"; then
      # shellcheck disable=SC2088 # Anzeige für Menschen, nicht zum Erweitern
      printf '~/%s' "$rc_name"
      return 0
    fi
  done
  return 1
}

# true, wenn "$1" --version binnen $CLAUDE_VERSION_TIMEOUT Sekunden mit Exit 0
# eine Ausgabe liefert (wie claudeVersion im Schritt Voraussetzungen). Nur so
# ist ein fehlender PATH-Eintrag das einzige Problem; eine vorhandene, aber
# defekte oder hängende CLI bleibt ein Fall für die Neuinstallation.
reports_version() {
  rv_out=$(mktemp "${TMPDIR:-/tmp}/tybo-version.XXXXXX") || return 1
  "$1" --version >"$rv_out" 2>/dev/null </dev/null &
  rv_pid=$!
  # Nach der Frist TERM, nach 2 s Schonfrist KILL: auch eine CLI, die TERM ignoriert, hält nicht auf (PR #223)
  # Fristablauf ausdrücklich merken: gilt als Fehler, egal mit welchem Exitcode
  # die CLI danach endet (PR #223)
  rv_expired="$rv_out.frist"
  (sleep "$CLAUDE_VERSION_TIMEOUT" && : >"$rv_expired" && kill "$rv_pid" && sleep 2 && kill -9 "$rv_pid") >/dev/null 2>&1 &
  rv_watch=$!
  # Auch die Shell-Meldungen beendeter Prüfprozesse bleiben intern. Den
  # Zeitgeber abwarten, damit nach den Schlusshinweisen nichts mehr erscheint.
  {
    if wait "$rv_pid"; then rv_code=0; else rv_code=$?; fi
    kill "$rv_watch" || true
    wait "$rv_watch" || true
  } 2>/dev/null
  rv_ok=1
  [ "$rv_code" = 0 ] && [ -s "$rv_out" ] || rv_ok=0
  [ -e "$rv_expired" ] && rv_ok=0
  rm -f "$rv_out" "$rv_expired"
  [ "$rv_ok" = 1 ]
}

# Ein Ergebnis für Startentscheidung und Schlusshinweise. Ein kaputtes claude
# im PATH darf eine lauffähige native Installation nicht verdecken.
inspect_claude() {
  [ "$claude_state" = unchecked ] || return 0
  claude_cmd=$(command -v claude 2>/dev/null || true)
  local_claude="$HOME/.local/bin/claude"
  if [ -n "$claude_cmd" ] && reports_version "$claude_cmd"; then
    claude_state=path
  elif [ "$claude_cmd" != "$local_claude" ] && [ -f "$local_claude" ] && reports_version "$local_claude"; then
    claude_state=local
  elif [ -n "$claude_cmd" ]; then
    claude_state=broken_path
  elif [ -e "$local_claude" ]; then
    claude_state=broken_local
  else
    claude_state=missing
  fi
}

# Kopierbare Zeile für den Befehl claude in der Shell, nie selbst ausführen.
local_bin_path_command() {
  # shellcheck disable=SC2016 # HOME und PATH erst beim Einlesen der Startdatei erweitern
  local_bin_export='export PATH="$HOME/.local/bin:$PATH"'
  printf '%s\n' "  echo '$local_bin_export' >> ~/$1 && source ~/$1"
}

local_bin_path_hint() {
  if [ "$system" = "Darwin" ]; then claude_bash_rc=".bash_profile"; else claude_bash_rc=".bashrc"; fi
  case ${SHELL:-} in
    */zsh | zsh) local_bin_path_command ".zshrc" ;;
    */bash | bash) local_bin_path_command "$claude_bash_rc" ;;
    *)
      say "Für zsh:"
      local_bin_path_command ".zshrc"
      say "Für bash:"
      local_bin_path_command "$claude_bash_rc"
      ;;
  esac
}

# Schritt 8: was noch fehlt; Startdateien ändert dieses Skript nicht.
# Maßgeblich ist der PATH vor dem Lauf, nicht der um Bun ergänzte.
final_hints() {
  case ":$original_path:" in
    *":$bun_home/bin:"*) ;;
    *)
      if rc_file=$(bun_rc_file); then
        say "$bun_home/bin ist in diesem Terminal noch nicht im PATH. In $rc_file steht schon ein Eintrag dafür: neues Terminal bzw. neue SSH-Sitzung öffnen oder source $rc_file ausführen."
        # Die Startdatei wird nie ausgeführt; ob ihr Eintrag wirklich wirkt, bleibt offen (PR #223).
        say "Fehlt tybo danach trotzdem, diese zwei Zeilen am Ende von $rc_file eintragen:"
        printf '  export BUN_INSTALL=%s\n' "$(shell_quote "$bun_home")"
        # shellcheck disable=SC2016 # die Zeile soll wörtlich so in der Startdatei stehen
        printf '  export PATH="$BUN_INSTALL/bin:$PATH"\n'
      else
        say "$bun_home/bin ist nicht im PATH, der Befehl tybo wird sonst nicht gefunden."
        say "Diese zwei Zeilen in ~/.zshrc (zsh, macOS) bzw. ~/.bashrc (bash, Linux) eintragen und ein neues Terminal öffnen:"
        printf '  export BUN_INSTALL=%s\n' "$(shell_quote "$bun_home")"
        # shellcheck disable=SC2016 # die Zeile soll wörtlich so in der Startdatei stehen
        printf '  export PATH="$BUN_INSTALL/bin:$PATH"\n'
      fi
      ;;
  esac
  # Ohne automatischen Setup-Start bleiben die bisherigen Hinweise erhalten:
  # keine neue Versionsprüfung für ein bereits im PATH gefundenes claude.
  if [ "$claude_state" = unchecked ] && ! command -v claude >/dev/null 2>&1; then
    inspect_claude
  fi
  if [ "$setup_waiting_claude" = 0 ]; then
    case $claude_state in
      local)
        if [ -n "$claude_cmd" ]; then
          say "Die Claude CLI im PATH startet nicht. Die lauffähige CLI liegt in ~/.local/bin."
        else
          say "Die Claude CLI liegt in ~/.local/bin, das ist noch nicht im PATH. Ein im Assistenten übernommener Pfad gilt bereits für tybo."
        fi
        if [ "$system" = "Linux" ]; then say "Unter Linux zuerst eine neue Sitzung öffnen. Hilft das nicht:"; fi
        say "Für den Befehl claude im Terminal die passende Zeile kopieren und dort ausführen:"
        local_bin_path_hint
        ;;
      broken_path)
        say "Die Claude CLI im PATH startet nicht (claude --version scheitert). Neu installieren: $CLAUDE_INSTALL_CMD, danach einmal ~/.local/bin/claude starten zum Anmelden."
        ;;
      broken_local)
        say "Die Claude CLI liegt in ~/.local/bin, startet dort aber nicht (claude --version scheitert). Neu installieren: $CLAUDE_INSTALL_CMD, danach einmal ~/.local/bin/claude starten zum Anmelden."
        ;;
      missing)
        say "Als Nächstes die Claude CLI installieren: $CLAUDE_INSTALL_CMD (braucht weder Node.js noch sudo), danach einmal ~/.local/bin/claude starten zum Anmelden. tybo setup prüft sie."
        ;;
    esac
  fi
  if ! command -v node >/dev/null 2>&1; then
    say "Node.js ist für tybo selbst nicht nötig, nur für PM2 oder die Claude CLI per npm. Anleitung: $(manual_guide)"
  fi
  if [ "$setup_waiting_claude" = 1 ]; then
    say "tybo ist installiert. Die Einrichtung wurde noch nicht gestartet."
    say "Erst die Claude CLI installieren und anmelden: $CLAUDE_INSTALL_CMD, danach ~/.local/bin/claude starten."
    say 'Ohne Claude-Konto kannst du im Assistenten im Schritt „Modelle und Fallback“ einen anderen Motor wählen, etwa Codex.'
    say "Danach: cd $target_q && tybo setup"
  fi
}

main() {
  original_path=$PATH
  target_dir=${TYBO_DIR:-}
  assume_yes=0
  run_setup=1
  setup_failed=0
  setup_waiting_claude=0
  claude_state=unchecked
  migrate_mcp=0
  mcp_backup=""
  show_help=0
  parse_args "$@"
  if [ "$show_help" = 1 ]; then
    usage
    return 0
  fi
  [ -n "$target_dir" ] || target_dir="$HOME/tybo"
  repo_url=${TYBO_REPO_URL:-$TYBO_DEFAULT_REPO_URL}
  branch=${TYBO_BRANCH:-master}
  tty=${TYBO_TTY:-/dev/tty}
  bun_home=${BUN_INSTALL:-$HOME/.bun}

  check_not_root
  check_system
  check_git
  inspect_target
  ensure_bun
  fetch_tybo
  install_packages
  finish
  final_hints
  [ "$setup_failed" = 0 ] || exit 1
}

main "$@"

/** Issue #525: neueste Befunde und die gemeinsame Klasse unvollständig geprüfter Aufrufe. */
export const UNPROVEN_GH_COMMANDS = [
  // env zerlegt die Zeichenkette und hängt die restlichen Argumente an.
  "env -S 'gh issue list -R cloudnutzer/y' '-Rfremd/x'",
  "env --split-string='gh pr list -R cloudnutzer/y' '--repo=fremd/x'",
  "env -S 'gh api repos/cloudnutzer/y' '--hostname=enterprise.example'",
  "gh issue list -R cloudnutzer/y; env -S 'gh api repos/cloudnutzer/y' '--hostname=enterprise.example'",
  // Netzprogramme zählen nach der Wortbildung, auch ohne http(s)-Adresse.
  "gh issue list -R cloudnutzer/y; cu''rl example.com",
  'gh pr list -R cloudnutzer/y && wge""t example.com',
  "gh release list -R cloudnutzer/y | c\\url example.com",
  "gh issue list -R cloudnutzer/y; bash -c \"cu''rl example.com\"",
  // Dateimuster verändern jede Argumentposition, nicht nur den Programmnamen.
  "gh api repos/cloudnutzer/y --[h]ostname=enterprise.example",
  "gh issue list -R cloudnutzer/y --[r]epo=fremd/x",
  "gh pr list -R cloudnutzer/y --[r]epo=fremd/x",
  "gh release list -R cloudnutzer/y --[r]epo=fremd/x",
  "gh issue list -R cloudnutzer/y --search *",
  "gh api repos/cloudnutzer/y --method *",
  // Unbekannte Wrapper dürfen keine Teilfreigabe aus einem Argument erben.
  "dispatch 'gh issue list -R cloudnutzer/y' '-Rfremd/x'",
  "dispatch gh issue list -R cloudnutzer/y",
  "gh issue list -R cloudnutzer/y; dispatch request.txt",
  "env --unbekannt 'gh issue list -R cloudnutzer/y'",
  'env "--$(cat /tmp/env-option)" gh issue list -R cloudnutzer/y',
  "gh issue list -R cloudnutzer/y --unbekannt=wert",
  "gh api repos/cloudnutzer/y --unbekannt=wert",
  // Globale Optionslisten verlieren die Wertigkeit des jeweiligen Unterbefehls.
  "gh issue close 1 -c -Rcloudnutzer/y",
  // Auch zitierte Arrays können mehrere Argumente bilden; Parameter können die Umgebung ändern.
  'gh issue comment 1 -R cloudnutzer/y --body "$@"',
  'gh api repos/cloudnutzer/y --method "${METHODS[@]}"',
  'echo "${GH_HOST:=enterprise.example}"; gh issue list -R cloudnutzer/y',
  "gh api repos/cloudnutzer/y --header 'Host: enterprise.example'",
] as const;

/** Runde 6: ausgeführte Befehle hinter inneren Klammern dürfen nicht zum Optionswert werden. */
export const NESTED_SUBSTITUTION_CASES = [
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( (true); gh api repos/fremd/x )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( (true); gh issue list )"',
    nested: ["gh", "issue", "list"],
  },
  {
    command: 'gh issue comment 1 -R cloudnutzer/y --body "$( (true); gh api repos/fremd/x )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh api repos/cloudnutzer/y -f x="$( (true); gh api repos/fremd/x )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y; gh api repos/cloudnutzer/y -f x="$( (true); gh api repos/fremd/x )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh pr list -R cloudnutzer/y --search "$( ( (true) ); gh api repos/fremd/x )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( ( (true); gh api repos/fremd/x ) )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( (true) && gh api repos/fremd/x | cat )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( (true) # ) gehört zum Kommentar\n gh api repos/fremd/x\n)"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: `gh issue list -R cloudnutzer/y --search "$( (echo ')' >/dev/null); g''h api repos/fremd/x )"`,
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: String.raw`gh issue list -R cloudnutzer/y --search "$( (echo \) >/dev/null); gh api repos/fremd/x )"`,
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: 'gh issue list -R cloudnutzer/y --search "$( gh api repos/cloudnutzer/y -f x="$( (true); gh api repos/fremd/x )" )"',
    nested: ["gh", "api", "repos/fremd/x"],
  },
  {
    command: `bash -c 'gh issue list -R cloudnutzer/y --search "$( (true); gh api repos/fremd/x )"'`,
    nested: ["gh", "api", "repos/fremd/x"],
  },
] as const;


/** #580: Ausführen kann Netz oder Mail lesen; Skriptinhalte werden nicht erraten. */
export const SCRIPT_FOREIGN_COMMANDS = [
  "bun run job log abc", "bun run job", "bun run scripts/unbekannt.ts",
  `osascript -e 'tell application "Mail" to get messages of inbox'`,
  "osascript mail.scpt", "/usr/bin/osascript -l JavaScript mail.js",
  "python x.py", "python3 x.py", "python3.13 -u ./mail.py", "python3 -m mein_abruf",
  "python3 -c 'print(1)'", "node x.js", "nodejs x.js", "node --input-type=module -e 'fetch(address)'",
  "bun test", "bun run x.ts", "bun x.ts", "bun run fremde-aufgabe", "bun --cwd /tmp run notify",
  "bunx mein-paket", "npx mein-paket", "npm run mein-skript", "npm exec mein-paket", "npm exec -- mein-paket",
  "deno run x.ts", "ruby x.rb", "perl x.pl", "sh x.sh", "bash x.sh", "zsh x.sh",
  "dash x.sh", "ksh x.sh", "./abruf.sh", "./abruf.py", "source x.sh", ". x.sh",
  "command . x.sh", "env NO_COLOR=1 source x.sh", "bash -c 'source x.sh'",
  'bash -c "$BEFEHL"', 'bash <<< "cat /tmp/text"', "env PYTHONPATH=/tmp python3 x.py",
  "env python3 x.py", "command bun run x.ts", "exec node x.js", "sudo python3 x.py",
  "bash -lc 'python3 x.py'", "cat lokal.txt; python3 x.py", "cat lokal.txt | node x.js",
  "bun run notify --text ok; osascript mail.scpt", "cd /tmp; bun run notify --text ok",
  'bun run notify --text "$(python3 x.py)"', "py''thon3 x.py",
] as const;

/** #580: lokale Dateibefehle und die vier ausdrücklich freigegebenen Projektbefehle. */
export const SCRIPT_OWN_COMMANDS = [
  "bun run typecheck", "bun run check:schnell", "bun run check:quality", "bun run typecheck:tests",
  "bun run typecheck:browser", "bun run check:lint",
  "cat /etc/hosts", "head -n 10 /tmp/mail.txt", "ls ~/Downloads", "grep test /tmp/text",
  "find . -name x", "rg TODO .", "git add .", "cp a.txt .", "rg source .", "git add source",
  "command find . -name x", "env NO_COLOR=1 rg TODO .", "bash -c 'find . -name x'",
  "bun run notify --text fertig", "bun run notify --file /tmp/report.pdf", "bun run job list",
  "bun run job start --title Test --brief /tmp/auftrag.md", 'bun run nachschlagen "Entscheidung"',
  "bun run check", "command bun run check", "env NO_COLOR=1 bun run check",
  "bash -c 'cat /etc/hosts'", "zsh -lc 'cat /tmp/mail.txt'", "bash -lc 'bun run check'",
  'echo "python3 x.py"', "cat x.py", "cat mail.scpt", "python3 --version", "node --version",
  "bun --help", "bash --version", "cat lokal.txt; bun run check",
  "bunx --help", "npx --version", "npm --version",
] as const;

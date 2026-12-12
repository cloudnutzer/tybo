# tybo

tybo is an always-on AI assistant for one person with their own computer.
Talk to it on Telegram, in the browser or in the terminal, with Claude Code doing the work.
You should be comfortable running a few terminal commands; tybo only replies while your computer is running.

- **Telegram and WebUI:** chat from your phone via Telegram, or in the
  browser with the built-in WebUI (installable as an app on your phone);
  both share the same conversations. Telegram is optional: with the WebUI
  alone tybo runs without Telegram, and you need at least one of the two.
- **Engines and automatic switching:** Claude Code provides MCP servers, skills, hooks and `CLAUDE.md`; ordered backup stages can use another Claude model, Codex or OpenCode, with a notice when the engine changes. The Anthropic API is a manual choice.
  Configure backup stages and automatic switching in Settings → Models → Motor; [setup and limits](docs/erweiterungen.md#ersatzstufen-und-automatik) (German).
  Choose an engine per conversation with `/motor`, reset with `/motor standard`, control automation with `/motor auto an` or `/motor auto aus`, refresh with `/motor pruefen`, and inspect tools with `/motor werkzeuge`.
  The chat's engine pill shows the current choice and reason; Settings → Status → Werkzeuge lists available tools and gaps for each engine. Button approval applies to tools that tybo runs itself (fallback models, API engine, voice bridge and telephone mode). Claude Code, Codex and OpenCode work with the permissions you give them. [Permissions](docs/einrichtung.md#was-tybo-auf-deinem-rechner-darf) (German).
- **Agents with topics:** eight agents (research, content, finance,
  strategy, critic and more), each bound to a Telegram forum topic;
  `/board` asks the board agents in turn about one decision.
- **Memory:** facts, goals and conversation history persist in Supabase
  (cloud or local) and are pulled back in when relevant.
- **Reminders, check-ins, morning briefing:** reminders are built in;
  check-ins and the briefing run as routines and offer buttons in Telegram
  and the WebUI.
- **Background jobs:** long tasks run detached and always report back, even
  after a crash.
- **Goals with `/goal`:** set a standing goal per topic and tybo keeps
  working on it, checked after each step, until it is done or needs you.
- **Fallback models with a restricted tool set:** after the engine stages,
  tybo can answer via OpenRouter or a local Ollama model.
- **[Talk to tybo](docs/sprechen.md):** speak instead of typing in the WebUI.
  Recommended and private: Parakeet listens, Pocket TTS speaks with the German
  voice "Jürgen", all on your machine; ElevenLabs is an optional cloud extra.

## Requirements

- macOS, Linux (including Raspberry Pi 5) or Windows
- [Git](https://git-scm.com)
- [Bun](https://bun.sh) 1.3.10 or newer; tybo's installer offers to install it if needed
- [Claude Code](https://code.claude.com/docs/en/quickstart) CLI, installed and logged in with a paid Claude subscription or an API key, unless Codex does the work ([docs/server.md](docs/server.md)).
  A free Claude account is insufficient ([plans](https://claude.com/pricing), checked 21.11.2026).
  On macOS, Linux and WSL use the native installer, which needs neither Node.js nor `sudo`:
  `curl -fsSL https://claude.ai/install.sh | bash`, then `claude` and
  `/login`. On Windows (without WSL) the npm way still works:
  `npm install -g @anthropic-ai/claude-code` (needs Node.js 22 or newer)
- A Supabase account for memory with the default cloud setup (local hosting is also supported)
- [Node.js](https://nodejs.org) 20 or newer with `npm`, only for PM2 or installing the Claude CLI via npm
- Autostart: nothing extra on macOS and on Linux with systemd (such as Raspberry Pi OS); Windows and Linux without systemd need [PM2](https://pm2.keymetrics.io) (`npm install -g pm2`)
- A Telegram account, unless you only use the WebUI

Allow a good half hour for setup, longer on a fresh machine. tybo itself is free; you pay for the engine, with optional provider charges explained under Costs below.

## Installation

On macOS and Linux (including WSL), one command installs tybo:

```bash
curl -fsSL https://tybo.ai/install | sh
```

It checks Git and Bun (offering Bun's installer if needed), clones into `~/tybo`, installs packages and creates the `tybo` command. Before setup, it checks `claude --version` in the PATH, then `~/.local/bin/claude` if needed.
Without a working Claude CLI, it stops before setup and the browser question (exit code 0, tybo is installed). The final instructions explain installation and login, then `cd ~/tybo && tybo setup` (use your chosen folder with `--dir`).
For another engine, confirm the question with `j` (default No), or use `--no-setup` and start `tybo setup` later; choose the engine in “Modelle und Fallback”.
`--yes` only approves Bun. The version check does not check login; `tybo setup voraussetzungen` does that in the terminal.
With a terminal and a local desktop, it asks “Einrichtung im Browser öffnen? [J/n]”: Enter or `J` starts `tybo setup --web` in the browser; `n` starts `tybo setup` in the terminal.
Open the address printed in the terminal and enter its one-time code. SSH sessions and Linux without a graphical session keep the terminal setup; without a terminal, setup is skipped.
It never uses `sudo` or installs Node.js, Claude CLI or PM2. Run it again to update without restarting setup. Options and missing prerequisites: [setup guide](docs/einrichtung.md#schnellweg-ein-befehl).

**By hand** (also the way on Windows):

```bash
git clone https://github.com/cloudnutzer/tybo.git
cd tybo           # the folder the clone just created
bun install       # fetches the dependencies listed in package.json
bun link          # puts the tybo command into ~/.bun/bin
tybo setup        # without bun link: bun run setup
```

`tybo setup` tests and confirms before saving each step: requirements, optional Telegram, forum group, database, profile, models, speech, WebUI, phone access, Google Calendar and Gmail, autostart and a final check.
You need Telegram or the WebUI. The default database is Supabase in the cloud: create an account and a personal access token; setup creates project, tables, storage and keys without storing the token.
`tybo setup --web` runs in the browser; `tybo setup <step>` runs one step.
`tybo pruefen` prints the report with an exit code. [Full walkthrough](docs/einrichtung.md).

**Sessions require** `SESSION_MODE=resume`. `tybo setup modelle` asks “Fortlaufende Gespräche je Topic?” with Yes suggested. Saving No sets `SESSION_MODE=off`. The value goes in `.env` and takes effect after a bot restart. Skipping this optional step leaves sessions off when no value is set; existing installations change only after running and saving it. `tybo pruefen` reads without writing. [Details](docs/topic-sessions.md).

## Running tybo

**Autostart.** `tybo setup autostart` registers tybo as a service that restarts after crashes: launchd on macOS (`ai.tybo.telegram-relay`), a systemd user service on Linux with systemd (`tybo-telegram-relay`), PM2 on Windows and Linux without systemd (`tybo-telegram-relay`). With PM2 on Linux, run `pm2 startup` once and execute the line it prints. Check-ins and the morning briefing are set up separately with `tybo dienste`. Without autostart, `bun run start` runs tybo in the current terminal. `tybo deinstallieren` removes the services and keeps your folder, `.env` and data.

On macOS, the service belongs to your user account and starts only after you log in at the Mac's screen or through Screen Sharing. FileVault disables automatic login; with FileVault off, weigh automatic login's convenience against anyone at the Mac accessing the account and its data without a password. See [Mac autostart details](docs/einrichtung.md#autostart-auf-dem-mac).

**Logs.** Output goes to `logs/telegram-relay.log`, errors to `logs/telegram-relay.error.log` in the project folder.

**Restart.** After an update or a change to `.env`:

```bash
launchctl kickstart -k gui/$(id -u)/ai.tybo.telegram-relay   # macOS
systemctl --user restart tybo-telegram-relay                  # Linux, systemd
pm2 restart tybo-telegram-relay                               # PM2
```

From inside a conversation with tybo, use `bun run restart:request "reason"` instead: it waits until the current reply has been sent. If `tybo pruefen` warns about background jobs on Linux, run `tybo setup autostart` once.

**Costs.** tybo itself is free. Sources checked 21.11.2026:

- **Subscription:** `CLAUDE_AUTH=subscription` uses a [paid Claude plan](https://claude.com/pricing); `claude -p` counts against [subscription limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), with no fixed dollar balance for this usage.
- **API key:** `CLAUDE_AUTH=apiKey` uses `ANTHROPIC_API_KEY` at [Anthropic's API rates](https://platform.claude.com/docs/en/about-claude/pricing). [Eligible API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans) are separate from subscription limits.
- **Optional:** Supabase, OpenRouter, semantic search via an embedding provider, and ElevenLabs may add provider charges.
- **agy:** key runs use a list-price estimate, not a Google invoice. [Neon prices](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/) as of 28.11.2026 are $3 per million input tokens, $0.15 cached input and $15 output. Account runs use a paid subscription with no token invoice. Tool and other provider charges are separate. tybo recommends a $150 monthly project cap; [AI Studio](https://aistudio.google.com/docs/billing#project-spend-caps) notes an enforcement delay of around ten minutes, so long agent runs may exceed it. [Formula and budget limits](docs/erweiterungen.md#agy-kosten-nach-freigabe).

`/credit` sums reported theoretical costs; `/plan` shows your own ceiling or the counter reading at a limit error. Without either, there is no warning. This counter does not protect against subscription limits. Details: [FAQ](docs/faq.md#was-kostet-das-und-wie-rechnet-claude-code-ab) (German).

## agy (Google Antigravity)

agy is Google's Antigravity command line interface (CLI). Since 1.12.2026 both sign-in modes are approved as an engine. Claude Code stays the default engine; agy only answers where you choose it, with `/motor agy` for a conversation or in the WebUI as default, agent engine or backup stage. `AGY_AUTH=apiKey` uses `GEMINI_API_KEY` for the Gemini application programming interface (API) and is billed by usage. Only a present, non-placeholder key permits this path when `AGY_AUTH` is unset; presence does not prove validity. Invalid values or a missing key block it. There is no automatic switch between the modes. See the [acceptance report](docs/webui/agy-abnahme.md) (German) for tests, real probes and what is still open.

`AGY_AUTH=account` uses the paid subscription of a personal Google account and requires an explicit choice. Sign in yourself first: run `agy` in a terminal and complete the browser sign-in; tybo never signs in and never reads tokens. According to section 6 of the [terms](https://antigravity.google/terms) and the [FAQ](https://antigravity.google/docs/faq/), both read on 1.12.2026, running the unmodified `agy -p` in headless mode from another harness is permitted. Still prohibited: using OAuth tokens directly in third-party software, modifying or bypassing the runtime, repurposing agy as a raw model proxy or inference backend, and sharing, pooling or reselling a subscription. Use account mode only for your own tybo. Violations may suspend Antigravity access, with an appeal path, not your wider Google account. Superseded on 1.12.2026: the earlier FAQ called embedding under consumer plans unsupported and the earlier terms called it a contract breach.

Account mode targets paid personal Pro/Ultra subscriptions, distinct from [Workspace with Gemini features](https://antigravity.google/docs/workspace/) and [Gemini Enterprise](https://antigravity.google/docs/enterprise/). `AGY_ACCOUNT_EMAIL` is a local expected address, not an account selector. `tybo pruefen` runs `agy models` (no model turn) and shows whether agy is signed in, with a masked address; when agy is not signed in, the next stage answers, Claude Code if no backup stages are set. A notice about the terms appears once per account after the first agy answer.

Dollar budgets apply only to `apiKey`: agy defaults to $5 per day and $0.50 per run. For the global budget, tybo recommends `DAILY_API_BUDGET=8`; the default stays $5 per UTC day (Coordinated Universal Time). Account runs use subscription quotas; no token invoice, extra credits disabled, unknown measurements stay unknown.

Only CLI 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 and 1.5.27 on macOS are tested, with full access; tybo starts agy with its self-update switched off (`AGY_CLI_DISABLE_AUTO_UPDATE=true`). Background jobs with agy are outside this milestone, and side tasks such as summaries or the `/goal` judge never run on agy. [Setup and identity](docs/einrichtung.md#agy-anmeldung-und-grenzen), [tools and limits](docs/erweiterungen.md#agy-werkzeuge-und-betriebsgrenzen), [sessions and stop](docs/topic-sessions.md#agy-session-bindung-und-stop) (German; sources checked 1.12.2026).

## tybo on your phone

tybo has no app in the App Store or on Google Play. Instead, the WebUI
installs like an app on iPhone and Android: its own icon, full screen,
notifications, and on Android it shows up in the share menu. This needs an
HTTPS address for the WebUI that your phone can reach. `tybo setup zugang`
sets one up: Tailscale (recommended, private network for your own devices),
a Cloudflare Tunnel with your own domain and Cloudflare Access, or none
(this computer only). Details: [Access from anywhere](docs/webui/fernzugang.md)
(German). Step-by-step guide:
[tybo as an app on your phone](docs/handy-app.md) (German).

## Further reading

- [Setup guide](docs/einrichtung.md) and [extras](docs/erweiterungen.md) (German)
- [User guide](docs/user-guide.md) (German): commands, agents, topics, goals
- [FAQ](docs/faq.md), [data and services](docs/daten-und-dienste.md) and [Raspberry Pi 5 around the clock](docs/raspberry-pi.md) (German)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md) (German): what to do when setup, start or replies go wrong
- [Background jobs](docs/hintergrund-jobs.md), [reminders](docs/erinnerungen.md) and [routines](docs/routinen.md) (German)
- [WebUI](docs/webui/README.md)
- [tybo.ai](https://tybo.ai): product overview and guide

## License

MIT, see [LICENSE](LICENSE).

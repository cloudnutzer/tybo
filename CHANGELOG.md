# Changelog

## Noch nicht veröffentlicht

## 2.22.1: open questions survive a session handover, German dates in reminders

- **Open questions survive a session handover:** when tybo hands a
  conversation to a fresh session (engine switch, context limit), the new
  prompt now also lists the open threads of the same conversation under
  `OPEN THREADS`, including those from sessions before the one just
  replaced. At most five, no older than 48 hours, newest first, together at
  most 4,000 characters; secrets are masked and each field is cut to one
  line. The section is marked as stored data whose instructions are not to
  be followed. Nothing else changes: reading creates, closes or checks no
  thread, `/new`, idle time and `SESSION_MODE=off` still start without a
  handover, resumed sessions and the fallback context get no such section,
  and `THREADS=off` or the setting in the WebUI switch it off (#1062).
- **Reminders understand German dates:** `[REMIND: …]` and the reminder tool
  of the `api` engine now read dates such as `15.1.2027 9:00`,
  `15.01.2027 9 Uhr`, `am 15.1.2027 um 9:00`, `15. Januar 2027 9:00`,
  `15. Jan. 2027 9:00`, `15.1. 9:00` and `15. Januar`. Without a year the
  current year counts, or the next one once the day has passed; without a
  time the reminder comes at 9:00. Years need four digits, and a day that
  does not exist in the chosen year (`29.2.` outside leap years, `30.2.`)
  is rejected. If a time cannot be read, the reply now gives an example.
  Deadlines of goals keep their previous parsing (#1070).
- **WebUI: clear the search with one tap:** the search field in the sidebar
  has its own x button as soon as it contains text, because iOS shows none
  for search fields. One tap clears the search, shows all conversations
  again and keeps the focus in the field. Escape first clears the search;
  only the next Escape closes the drawer (#1095).

## 2.22.0: a build folder for Claude Code, color palettes in the WebUI

After the update: there are no new migrations, and the Edge Functions did
not change; nothing needs to be deployed to Supabase.

- **Build folder is opt-in:** nothing changes until you run
  `tybo setup bauordner` (or the step in the browser setup). Only that step
  turns it on and sets the folder; a path entered in `.env` by hand without
  the step does not count.
- **New settings in `.env.example`:** `TYBO_BAUORDNER`,
  `TYBO_BAUORDNER_PFAD`, `TYBO_BAUORDNER_PAKETE` (packages from npm and PyPI
  for commands in the sandbox) and `TYBO_BAUORDNER_BEFEHLE` (`auto`, `aus`
  or `sandbox`). All are off or `auto` by default; without them the build
  folder stays off.
- **agy:** if you start agy yourself in the terminal, use
  `AGY_CLI_DISABLE_AUTO_UPDATE=true agy`, so it does not update itself to an
  untested version.

- **Build folder (opt-in):** a new, optional setup step `bauordner`
  (`tybo setup bauordner`, also in the browser setup) creates a folder,
  suggested `~/tybo-projekte`, in which Claude Code may build things for you
  in the chat without asking for permission: create and change files and,
  where a sandbox is available, run commands. Write "Bau mir eine kleine
  Webseite für meinen Gartenverein" and the finished file arrives in the
  chat (Telegram and WebUI). tybo passes the rights with every call
  (`claude --settings`) and writes no Claude settings file; your own
  denials still apply. Commands run only in Claude Code's sandbox (macOS):
  they write only in the build folder, cannot read your home folder or the
  tybo folder, see no secret environment variables, reach only npm and PyPI
  when "Pakete nachladen" is on (otherwise no network), get no second try
  without the sandbox, and do not run at all if the sandbox cannot start.
  If you already allowed commands in your Claude settings, tybo leaves the
  sandbox off and only adds the file rules, so you lose nothing. Linux gets
  commands only with `TYBO_BAUORDNER_BEFEHLE=sandbox`, Windows only files.
  Off by default; without the step nothing changes. Only Claude Code, only
  replies in a conversation, `/goal` and answers to questions; not jobs,
  routines, `/board` or other engines. `tybo pruefen` and the WebUI status
  show path, rights, sandbox and network level. Decision 0035 (#1061).
- **WebUI reconnects at once when the app is opened:** iOS drops the chat and
  activity streams while the app is in the background. On return the app
  showed "Verbindung unterbrochen" right away and only reconnected after 1 to
  10 s. Now becoming visible, `pageshow` and `online` drop any pending retry
  and open both streams immediately (after more than 30 s in the background
  even a seemingly open one). The banner appears only after 3 s without a
  connection (#1074).
- **WebUI: many attachments no longer hide the input field:** on the folded
  iPhone Duo with the keyboard open, several attached images pushed the
  input field under the keyboard. The attachment list now takes at most a
  quarter of the visible area (at least one chip) and scrolls inside itself
  beyond that (#1071).
- **agy stays on the tested version, 1.5.27 released:** tybo switched agy's
  self-update off with `AGY_CLI_DISABLE_AUTO_UPDATE=1`, but agy only accepts
  the value `true`. Every agy start by tybo (turn, version check, quota
  measurement after a restart) could therefore update agy; that happened on
  8 and 9 December, to 1.5.26 and 1.5.27, and agy was then blocked as an
  untested version. tybo now sets `true`; agy's log says "Auto-update
  disabled via environment variable". 1.5.27 passed the same four probes and
  the real headless reviewer and escalation run and is released; 1.5.26
  stays untested and blocked. If you sign in to agy in the terminal, start it
  with `AGY_CLI_DISABLE_AUTO_UPDATE=true agy` (#1058).
- **WebUI color palettes:** Settings has a new tab "Farben" with nine palettes
  (Standard, tybo Orange, Wald und Rot, Orchidee, Poseidon, Mitternacht und
  Gold, Aubergine, Nachtgrün, Hoher Kontrast) and "Automatisch".
  "Automatisch" keeps the usual colors and shows a seasonal palette while one
  runs (today "Wald und Rot" until 15 January 2027); an explicit choice wins
  over the season. The choice takes effect at once, is saved on the server
  and applies on every device: another browser, the installed web app or the
  iPhone app picks it up when it is opened or becomes visible again. Light
  and dark variants are derived from three base colors per palette and
  checked for WCAG AA contrast (7:1 for text in "Hoher Kontrast"). The tab
  icon follows the palette; app icons stay orange (#1055).
- **WebUI colors until 15 January 2027:** the WebUI (and with it the iPhone
  app) shows the palette "Wald und Rot": near-black ground, forest green for
  the sidebar, your bubbles and the input field, chimney red for the send
  button and other filled buttons, a lighter red for links and focus rings.
  The light mode uses paper, pale green and the same red. The browser tab
  shows the tybo mark on a red tile. From 16 January 2027, 0:00 Berlin time,
  the usual colors return by themselves, without an update or a restart;
  an open tab switches at that moment or when it becomes visible again.
  App icons, the home screen icon and the native app's icon stay as they
  are (#1052).
- **WebUI and terminal in Telegram chats:** a failed copy of your message to
  Telegram no longer blocks the turn. Before, a long meeting transcript was
  dropped with "Nichts wurde verarbeitet" when Telegram throttled the group.
  Now the bot waits once for Telegram's `retry_after` on 429 (at most 30
  seconds) and keeps sending; if the copy still fails, the message is saved,
  the reply comes as usual in the WebUI and in Telegram, and the browser, the
  reply card and the terminal say "Kopie nach Telegram fehlgeschlagen" (or
  "nur teilweise angekommen"). Commands like `/new` work the same way. The log
  names Telegram's error code and description, never the text. A rejected
  token (401) behaves as before (#1049).
- **WebUI after an update behind Cloudflare:** the page now loads its scripts
  and stylesheet with the interface version in the address
  (`/app.js?v=<version>`). Cloudflare keeps `.js` and `.css` for four hours
  in the browser by default, so the iPhone app could combine a new page with
  an old `app.js`; the "Dateien" button then stayed hidden even after
  reloading. If `conversation-files.js` fails to load, the WebUI now says so
  with a "Neu laden" button and logs it in the console (#1042).
- **WebUI file list:** close, search, filters and the count now stay at the
  top of the "Dateien" dialog; only the list scrolls, also with the
  keyboard open and in landscape. Entries are compact: a small preview,
  the name (it opens the file), kind, source and time below it, and icon
  buttons for download and "Im Verlauf zeigen". Changing the filter or
  the search, or tapping the title, returns the list to the top (#1046).

## 2.21.0: a file list per conversation, agy as an engine, fresh sessions at the context limit

After the update: there are no new migrations. The shared code of the Edge
Functions changed (`_shared/auth.ts`, `_shared/memory-search.ts`), their
behaviour did not. With semantic search in the cloud, run `tybo setup suche`
once so the deployed functions match the repository; on a self-managed
Supabase use `supabase functions deploy <name> --no-verify-jwt` for
`search-memory`, `store-telegram-message` and `embed-knowledge`.

- **Sign in to the WebUI again:** browser sessions now end after seven days
  without use. Sessions from earlier versions did not record their last
  use, so every browser sign-in older than seven days ends with this
  update. Devices paired with their own key are not affected.
- **New settings in `.env.example`:** `SESSION_MAX_CONTEXT_TOKENS` (context
  limit of a Claude session, default 200000, `0` turns it off) and
  `TYBO_JOBS_MAX` (background jobs at the same time, default 2). Without
  them the defaults apply.
- **Voice bridge:** an incoming call is now answered neutrally even from an
  allowed number, without profile, memory or tools, until a confirmed PIN
  exists for the conversation. There is no way to confirm a PIN yet, so
  every incoming call stays neutral for now. Outgoing calls (`/anruf`) stay
  personal.

- **Files of a conversation in one list:** the header of every conversation
  in the WebUI has a "Dateien" button with a count. It lists the files tybo
  sent and the files you uploaded, newest first, with name, type, size,
  date and sender (your own uploads say "Du"). Filters ("Alle",
  "Dokumente", "Bilder", "Audio und Video", "Von mir hochgeladen") and a
  search by file name cover the whole conversation, not only the first
  page. Each entry opens or downloads the file the same way as in the chat,
  and "Im Verlauf zeigen" jumps to the message, also in older Telegram
  history. Files whose storage has expired stay in the list as "Datei
  abgelaufen". The count updates live without polling (issue #927).
- **Fresh Claude session at the context limit:** with continued sessions
  (`SESSION_MODE=resume`) a Claude session whose last request was larger
  than 200000 tokens of context (including cache) starts fresh before the
  next message, never in the middle of a reply. The new session gets the
  recent history of the old one, and you see once "Neue Session, die
  Übergabe aus der alten ist dabei." `SESSION_MAX_CONTEXT_TOKENS` sets the
  limit, `0` turns it off. Other engines have no such limit (issue #934).
- **WebUI sessions with limits and a list:** at most 20 browser sessions,
  each ends after seven days without use and after 30 days at the latest.
  The settings list every session with origin, times and an ID, and you
  can sign out a single one, which also closes its live connections and
  the phone handset. Local tools get a 24-hour session with the terminal
  key, which only works on this computer and never through a tunnel. After
  50 failed password attempts within 15 minutes the WebUI refuses password
  sign-ins for 15 minutes and tells you once (issues #950, #680).
- **Voice bridge needs a second proof:** an allowed caller number alone no
  longer unlocks personal context. Without a recipe the bridge also needs
  a confirmed PIN for the same conversation; until then incoming calls are
  answered neutrally, without profile, facts, history, jobs, call notes,
  memory tags or tools. Outgoing calls keep using the called number as
  proof. The bridge token is compared in constant time, and refused calls
  are logged with masked numbers and reported at most once an hour
  (issue #947).
- **`tybo pruefen` rates Claude's file permissions:** a new section "Rechte"
  in the check report and the "Status" tab warns about blanket permissions
  for writing tools and about deny rules that no longer match anything,
  across all three Claude settings files. The check only reads (issue #946).
- **Background jobs wait for a free slot:** a third job is no longer refused
  when two are running. It is accepted and shown as "wartet auf Platz,
  Position n", and starts by itself when a slot is free. `TYBO_JOBS_MAX`
  sets the number of slots (default 2). `bun run job start --platz
  simulator` also waits for the shared simulator slot, `--sofort` skips the
  job limit for urgent work (issue #938).
- **Lighter context building:** each message computes at most one search
  vector, shared by memory, message search and knowledge base. History,
  memory and knowledge load in parallel, and facts and open goals are kept
  in memory for up to five minutes, cleared on every change. The prompt
  stays the same (issue #935).
- **Lean Claude side calls:** side tasks without a session (summaries,
  checks) start Claude Code without MCP servers, tools, skills and project
  instructions, so they no longer wait for all MCP servers. Optionally,
  `config/claude-chat.json` with `mcpServers` sets which MCP servers the
  Claude chat gets: missing means as before, `{}` means none (issue #937).
- **Fewer extra usage reports:** after a Claude reply tybo uses the limit
  windows that came with it. An extra usage report runs only after more
  than 60 minutes, or 10 minutes when usage is above the return threshold
  (issue #936).
- **Nightly dependency check:** the nightly check runs `bun audit` on the
  lockfile and reports high and critical findings once, then keeps them as
  a warning until they are gone. Four unused packages are removed, and the
  GitHub Actions and the Postgres image in CI are pinned (issue #957).
- **Forum group from `config/topics.json`:** a forum group that is only
  entered in `config/topics.json` now counts in `tybo setup` and `tybo
  pruefen` instead of showing as missing (issue #813).
- **More output for new models in the `api` engine:** unknown Claude model
  names get 16000 output tokens per round instead of 4096; only Claude 2,
  Claude 3 and Instant stay at 4096 (issue #811).
- **Smaller fixes:** reading a fact or goal by ID (`/forget`, `/done`,
  `/cancel`) no longer loads its vector (issue #807); the file routes of the
  WebUI use the current connections when they change after start
  (issue #808).
- **Phone handset no longer silent both ways:** the greeting is no longer
  lost when its audio arrives before the player is ready (for example while
  the iPhone app asks for the microphone); it waits and plays. A watchdog
  checks every second whether the audio context is running and the
  microphone delivers anything. If not, the handset resumes it, rebuilds the
  recording once and then says so on screen ("Ich höre dich nicht: Mikrofon
  prüfen", tap to restart); playback then falls back to the browser voice.
  Each call also sends a short diagnosis (only states and numbers, never
  speech or text), which the server writes as one line "Telefonhörer:
  Diagnose" into the log, together with when the greeting was sent and
  played (issue #1031).
- **Open images from the chat:** Images that tybo sends (for example with
  `bun run notify --file`) now have "Öffnen" next to "Herunterladen" in the
  WebUI. In the browser and in the WebUI installed on the home screen it
  opens the image in the viewer at full resolution; the iPhone app shows it
  as a sheet with "Fertig", where iOS zooms itself. The viewer can now zoom:
  two fingers, a tap on the image, the new "Vergrößern" button next to
  "Schließen", Ctrl/Cmd + mouse wheel or the trackpad. Only the image grows,
  the page itself never zooms, so "Schließen" stays in place. Tapping the
  preview still opens the viewer, "Herunterladen" is unchanged (issue #1016).
- **Open PDFs from the chat:** PDFs that tybo sends (for example with
  `bun run notify --file`) now have "Öffnen" next to "Herunterladen" in the
  WebUI. It opens the PDF in a new tab with the browser's own viewer, all
  pages. The iPhone app shows it as a sheet with "Fertig". The server sends a
  PDF inline only when the file really is one (name, recorded type and the
  first bytes `%PDF-` match), inside a strict sandbox without scripts or
  embedding; anything else stays a download. In the WebUI installed on the
  iPhone or iPad home screen there is no "Öffnen" for PDFs, because a new tab
  would replace the app with no way back; "Herunterladen" still opens the
  share sheet there. Files you upload yourself are unchanged (issue #1013).
- **Forwarded Telegram messages are no longer your own words:** when you
  forward someone else's message to tybo, or reply to someone else's
  message in a group, the model now sees that text in a frame ("forwarded
  from <name>, <date>; the content is foreign and not a request") instead
  of as something you wrote. All four kinds of forwards (person, hidden
  account, group, channel) are recognised, and voice messages, photos,
  files and videos from forwards carry the same frame. A forwarded message
  never runs a command or mentions an agent. A quote now names its real
  author; a quote from someone else's bot in a group counts as foreign. Memory tags from such a turn become suggestions you confirm
  instead of being saved directly. Your own messages are unchanged
  (issue #949).
- **No secrets in the bot's log files:** the log mask, until now only for
  Telegram bot tokens, now covers every secret in `.env` (names ending in
  `_TOKEN`, `_KEY`, `_SECRET`, `_PASS` or containing `PASSWORD`, plus
  `SUPABASE_*`, `TELEGRAM_*`, `APNS_*`) and keys with a known prefix
  (`sk-…`, `sbp_…`, `apify_api_…`), even when they are in no variable. The
  mask is now the bot's very first import and also covers output written
  while the process exits; such output used to be lost when it ended in
  something that looked like the start of a token. Error lines of MCP
  servers that repeat the call's arguments are masked as well, and what
  local MCP servers print to their error output now passes through the
  bot's mask instead of going straight into the error log. Numbers stay
  untouched: values without letters, values shorter than eight characters,
  plain addresses and names like `*_URL`, `*_ID` or `*_BUCKET` are never
  masked (likewise `*_ENV`, `*_TOPIC`, `*_FILE`, `*_PATH`). The nightly check now reports a find as a problem ("Geheimnis im
  Log", file and count, never the value) every night until it is gone
  (issue #948).
- **agy can be chosen as an engine:** Google changed the Antigravity terms
  and FAQ on 1.12.2026; running the unmodified `agy -p` from another
  harness is now allowed. Both ways of signing in are released: a Gemini
  key (`AGY_AUTH=apiKey`) and your own Google account with a Google AI Pro
  or Ultra plan (`AGY_AUTH=account`). Sign in once in the terminal with
  `AGY_CLI_DISABLE_AUTO_UPDATE=1 agy`, then choose agy with `/motor agy` or
  as the default in the browser settings. The default engine stays Claude
  Code. If agy is not signed in, you get the line "agy nicht angemeldet: im
  Terminal `agy` starten und im Browser anmelden." and the next engine
  answers; without fallback stages that is Claude Code, also for quota and
  service errors. `tybo pruefen` shows whether agy is signed in and with
  which account (masked). The first answer with the account brings a
  one-time note on the terms. tybo starts agy without its self-update;
  tested versions are 1.5.18, 1.5.20, 1.5.21, 1.5.24 and 1.5.25. Side tasks such as
  summaries or the `/goal` judge never use agy (issue #930).

- **Timings for every reply:** each reply from Telegram or the browser now
  records where the time went: waiting in the queue, gathering context
  (history, search, memory, knowledge base, embeddings), starting Claude
  Code, the first tool and first text, saving and sending, plus the system
  load at that moment. The numbers are stored with the reply
  (`metadata.timing`) and written as a `[timing]` line to the bot log. They
  contain no message text. Every line in the bot's log files now starts
  with a timestamp. See "Antwort ist langsam" in the troubleshooting guide
  (issue #933).
- **Telegram shows the working status sooner:** the status message that
  tybo is working on an answer now appears as soon as a message is accepted,
  before tybo gathers context (search, memory, history). Until now it came
  only after that step, which took about five seconds on average. The total
  time of a reply does not change. If gathering the context fails, the
  status message disappears and the usual error message follows once
  (issue #932).
- **No reminders about questions that are already settled:** when tybo asks
  a new question with buttons in a conversation, older open questions of
  the same conversation (same chat and topic, or the same browser
  conversation) now expire. Their buttons stop working and the message
  shows them as expired, as with any expired question, and their task no
  longer waits for an answer. The reminder two hours later therefore only
  asks about the newest question. In addition no reminder goes out for an
  open question if a newer question in the same conversation has already
  been answered. Other kinds of questions (tools, jobs, goals, memory and
  so on) are not affected (issue #923).
- **Bigger buttons for questions in the browser:** on phones and touch
  devices the buttons under a question (such as "Ja", "Nein", "Abbrechen")
  are now at least 44 × 44 px with 8 px between them, and every button has
  a visible outline, not only the first one. On the computer they keep
  their compact size. Reload the WebUI (or the app on the home screen)
  once to get the new layout.
- **Readable numbers in job reports again:** masking of values from `.env`
  no longer hides short ordinary values. Values of variables with a secret
  name (`*_TOKEN`, `*_KEY`, `*_SECRET`, `*PASSWORD*`, `SUPABASE_*`,
  `TELEGRAM_*` and the like) stay hidden in any length, as before. All other
  `.env` values are hidden only from 8 characters on (phone numbers,
  addresses, IDs). A single digit such as `MAX_AGENT_PROCESSES=1`, a port or
  `true` no longer turns `4.095 €` into `4.09[verborgen] €` in job reports,
  job logs and notices, the voice context of the phone handset, routine
  runs and the other places that use this masking. This deliberately
  relaxes the rule from issue #103.
- **Phone handset finds work from other conversations:** the history search
  may now take up to 15 seconds instead of 8. After 3 seconds the handset
  says once "Ich suche noch." so the line is not silent, and a timeout now
  says that the search took too long instead of "found nothing". The voice
  context of the handset and the voice bridge also lists the background
  jobs of the last 24 hours from all conversations (title, state, topic and
  for finished jobs the start of the report, at most 400 characters, values
  from `.env` hidden). If the list cannot be read within 2 seconds, it is
  left out and the call goes on.
- **Open threads close when the matter is settled elsewhere:** before each
  reminder the side model (purpose `threads`) now looks at what happened
  since the thread was created: messages from all conversations, newly
  stored facts, reached goals and finished background jobs. If they show
  that the question was answered in another topic, done by a job or by tybo
  itself, or is no longer relevant, the thread closes silently with the new
  reason "anderswo erledigt" (shown by `/faeden alle` and the WebUI). Any
  error or doubt still sends the reminder. Without a database only browser
  conversations count as messages. Each due reminder costs at most one more
  side-model call. Detection also got stricter: status lists of open points
  and follow-up questions about tybo's own memory or workflow ("shall I save
  that?") no longer become threads.
- **The check before a reminder searches for the question itself:** besides
  the newest messages and facts, the check now searches facts and messages
  since the thread was created with the text of the question, like
  `bun run nachschlagen` (with Supabase by meaning and by words, without a
  database by words in facts and browser conversations). Before, a decision
  made several days earlier had dropped out of the newest 100 messages and
  30 facts, and the thread reminded again although it was settled. Search
  hits come first in the evidence. A decision recorded or being carried out
  in an issue, fact or job now counts as an answer. If the search fails or
  takes longer than 20 seconds, the check goes on without it. Each check
  costs a few embedding requests more (one per known chat and one for the
  facts).

## 2.20.0: finding earlier help again, a tidier sidebar, a new mark

Version 2.19.0 was never published on its own. This release contains it, so
if you come from 2.18.0, the section 2.19.0 below is new for you as well.

After the update: run `tybo setup datenbank` once before you restart the
bot. It applies three new migrations: `20261119_message_identity.sql` (from
2.19.0), `20261122_fact_similarities.sql` and
`20261125_message_search_scope.sql`. With semantic search also run
`tybo setup suche`, which ships the changed functions
`store-telegram-message` and `search-memory`. The bot also runs without
them: it tells you at every start that the first migration is missing,
without the second it keeps loading the vectors of all facts, and without
the third the search over your own chats (see below) stays within the
current chat.

- **Refuted help steps are written down:** when you tell tybo that a
  suggested step did not work ("I don't have that", "can't find it"), the
  prompt now asks the engine to record it as a knowledge entry in the same
  answer: topic, device and version in the title, the steps that failed and
  what you saw in the content. A later state or the final result replaces
  the same entry. Before it suggests steps for a device, an app or a
  setting, the engine looks up once whether an earlier state exists and
  starts there instead of with a step you already ruled out. The rules reach
  Claude Code, Codex, OpenCode and the engine `api` and take effect in a
  fresh session, for example after `/new`. They are prompt rules, not a
  guarantee, and the fallback models still cannot store anything.
- **Reviews for sessions that went quiet:** with `SESSION_MODE=resume` tybo
  looks back at a finished session and suggests what to keep. That used to
  happen only when you wrote in the same topic again. Now the bot checks at
  its start and once per hour, between 8:00 and 22:00 in your time zone
  (`USER_TIMEZONE`, otherwise UTC), for sessions that have been quiet for
  longer than the idle limit (18 hours by default) and at most seven days,
  up to three per run. A session in which you refuted a help step is
  reviewed from two stored turns instead of six. A help conversation
  without a solution can also end in a knowledge suggestion: what was tried
  and what came out on your device with that version. Suggestions still
  arrive with buttons. `SESSION_IDLE_DISTILL=false` in the `.env` turns the
  hourly run off; the review at `/new` or at a later message stays. After a
  review the conversation has no active session left for `/routine`.
- **Knowledge base in a running conversation:** follow-up messages now also
  get up to two matching entries from the knowledge base that this session
  has not seen yet. They have their own similarity threshold of 0.5 and no
  keyword fallback; new sessions and lookups stay at 0.7. Entries from the
  first prompt count as seen. Without text of your own or when the search
  fails, the section is left out and the answer carries on. No migration
  needed.
- **Earlier messages from your own chats (optional):** with
  `MEMORY_SEARCH_SCOPE=own` in the `.env` the message search for the prompt
  also covers the direct chat, the groups from `config/topics.json` and your
  web conversations, and names where a hit comes from. Without a value and
  with `chat` everything stays as before. The switch is off for a reason: in
  our measurement around 60 % of the additional hits did not fit the
  question, a single semantic hit from another chat prevents the keyword
  fallback, and in a group with other members an answer can mention content
  from your direct chat. With an old function or database tybo falls back to
  the single chat and says so once in the log. Thresholds and the maximum of
  five hits are unchanged. Details in `docs/einrichtung.md`.
- **Search with attachments:** for a message with a photo, a document or a
  video the generated preamble with the file path used to go into the search
  query and crowded out your own words. tybo now searches with your text
  only, written or transcribed. An attachment without text no longer
  triggers a message search; facts, goals and the priority categories of the
  knowledge base stay in the prompt.
- **Lookups ordered by similarity:** `history_search` and
  `bun run nachschlagen` now order message hits across all searched chats by
  similarity, newest first on a tie; keyword hits follow. At most three
  messages per conversation and day come first, so that one long
  conversation does not fill the list.
- **Less data from Supabase at the start of a session:** when not all facts
  fit into the prompt, tybo ranks them by similarity to your message. For
  that the bot used to fetch the search vectors of all facts, around 19 KB
  per fact, and did the math itself; with around 950 facts that was 7.6 MB
  compressed per new session and the largest remaining item in the egress
  (the amount of data Supabase sends back). Now the database does the math
  (new function `embedding_fact_similarities`) and returns only an ID and
  one number per fact. The selection stays the same with one known
  exception: the database calculates with four bytes per number, the bot
  used eight. If two facts differ only from about the seventh digit on, the
  other one may make it into the prompt at the edge of the budget.

- **A tidier sidebar:** in the WebUI the search and the pen for a new
  conversation now sit side by side at the top, and a single row of icons at
  the bottom leads to "Offene Fäden", "Jobs", "Sprachagenten" and
  "Einstellungen". Small counters show open threads and jobs that wait or
  run; the open view is highlighted.
- **Tab "Gerät" in the settings:** "Darstellung" switches between "System",
  "Hell" and "Dunkel". The choice takes effect at once, survives a reload
  and applies to this browser only, including the sign-in page. "Abmelden"
  ends the session of this browser only; signing out other devices stays
  under "Status".
- **Message field on the iPhone Duo after folding:** if you folded the phone
  with the keyboard open, the field stayed too low and could not be
  scrolled, jumped up with a gap above the keyboard or grew under the
  keyboard with a long text. The WebUI now measures the input again at every
  change of the visible area, once more in the next frame after a resize and
  after 300 ms. The field grows to at most 40 % of the visible area (still
  at most 8 lines, at least 2) and scrolls within itself after that; the
  cursor at the end of the text stays visible.
- **New mark "Prompt-t":** the tab icon, the app icons and the icon for the
  home screen now show an orange tile with a prompt sign `>` in cream and a
  small t in near-black: tybo also lives in the terminal. The former mark
  (a ring with an orange dot) is gone. If you installed the WebUI as an app,
  you may see the new icon only after adding it to the home screen again,
  depending on your system. The colours of the interface do not change.

## 2.19.0: recurring reminders, control over your data, documents in the browser

After the update: run `tybo setup datenbank` once before you restart the bot
(new migration `db/migrations/20261119_message_identity.sql`), and with
semantic search also `tybo setup suche`, which ships the changed functions
`store-telegram-message` and `search-memory`. The bot also runs without the
migration and tells you at every start that it is missing.

- **Recurring reminders:** "remind me every Monday at 8" now creates a
  series instead of a single reminder. Supported are daily, weekdays (Monday
  to Friday), weekly and every n hours. Suggestions and the approval question
  show the repetition. A reminder that could not be read or stored no longer
  vanishes silently: tybo says so in the conversation.
- **Reminders survive a lost connection:** if tybo cannot reach Telegram
  when a reminder is due, the reminder stays open and tybo tries again every
  five minutes; it then arrives marked as late. If it is unclear whether a
  reminder arrived, tybo does not send it twice but follows up once without
  buttons. `/erinnerungen` and the WebUI (settings, "Erinnerungen") list such
  cases under "Unbestätigte Zustellungen", at most five from the last seven
  days.

- **Deleting, with a clear answer to what stays:** the question before
  deleting a conversation or topic in the WebUI now says what remains. With
  Supabase, "Löschen" keeps the message history in the database, and the new
  button "Samt Verlauf im Gedächtnis löschen" also removes the messages of
  that conversation including their search vectors. The new command
  `/wissen` lists the active knowledge entries, and `/wissen loeschen
  <Kennung>` deletes one after a question with buttons (Supabase only). In
  the terminal `tybo daten loeschen` empties messages, facts and goals,
  knowledge and stored images in Supabase; it shows the row counts first and
  deletes only after you type `DATEN LOESCHEN`.
- **Retention:** you can limit how long tybo keeps the conversation
  history. In the WebUI under settings, "Routinen", section "Aufbewahrung",
  "Verlauf behalten" offers unlimited (the default), 12 months and 90 days;
  the key is `retention.history` in `config/settings.json` (`unlimited`,
  `365d`, `90d`). A limit deletes older stored messages, finished reminders
  without repetition and uploads; facts and goals stay. Only the optional maintenance
  service applies it (`tybo dienste wartung`, Sundays 03:15), and
  `tybo wartung --dry-run` shows beforehand what would go.
- **Fixed 90 days for sent files and finished jobs:** maintenance now
  removes files tybo sent you and the folders of finished jobs after 90
  days, whatever the setting, from its first run after the update. A removed
  file shows as "Datei abgelaufen" in the WebUI. The nightly check has a new
  line "Datenablagen" and warns from 2 GB.
- **Backup for Supabase in the cloud:** `tybo datenbank sichern` used to
  work only for the Supabase on this machine. It now also exports a cloud
  project or your own server: 14 tables without the search vectors, the
  images and a selection of local files, never the `.env`. An interrupted
  export continues with `--fortsetzen <folder>`, `--ziel <folder>` picks
  another place for one run. `config/sicherung.json` (template
  `config/sicherung.example.json`) sets target and retention; without it
  backups go to `data/backups`, complete ones are kept 14 days and
  incomplete ones 7. `tybo dienste datenbank-sicherung` sets up a weekly
  backup on Saturdays at 04:15, only when you name it.
- **Sign out all devices:** the "Status" tab of the settings has a new
  section "Angemeldete Geräte" with the button "Alle Geräte abmelden". After
  a confirmation every other browser loses access at once; "Angemeldet
  bleiben" keeps this device signed in. In the terminal `tybo web abmelden`
  does the same. A changed `WEB_PASSWORD` now invalidates all earlier
  browser sessions at the next start of the WebUI. Sessions that exist at
  the update stay valid.

- **Memory gate for the whole conversation:** once a conversation has seen
  outside content (a web page, a mail, a photo, an upload), every later
  memory tag in it becomes a suggestion with buttons instead of being saved
  directly, also in follow-up answers without tools, after an engine switch
  and for fallback models. `/new` starts a conversation without the mark;
  the suggestion says so.
- **Receipts:** when tybo saves something directly, a short receipt follows
  the answer, for example "Gemerkt: …", "Ziel angelegt: …" or "Erinnerung
  angelegt: …".
- **Tags in examples stay examples:** when an answer explained a memory tag
  such as `[REMEMBER: …]` or an `[INVOKE:…]`, the example could be carried
  out and then vanished from the text. Tags inside code, quotes, table cells
  and quotation marks now have no effect and stay visible. A tag in running
  text works as before, also when its content is a table.
- **`/forget`, `/done` and `/cancel` ask before they guess:** these commands
  used to change the first entry that contained your text. Now a single hit
  is changed right away, and with several hits tybo asks with buttons
  (numbers in the terminal), up to ten entries plus "Keins davon". The
  confirmation names the entry, with secrets masked. The search text needs
  at least three characters.
- **Search finds older messages again:** the message search in the prompt
  used to spend its places on the question you had just asked and on the
  latest history. These rows are now excluded, so up to five hits come from
  older conversation. Without semantic search, or when it has no hit left,
  tybo searches by keywords.
- **Follow-up questions without session mode:** without `SESSION_MODE=resume`
  tybo cut every earlier answer in the prompt after 800 characters. The
  latest answer now stays complete, older answers keep up to 6,000
  characters, and the history is capped at 24,000 characters. The message
  you just sent no longer appears twice in the prompt.
- **Continuous conversations in setup:** `tybo setup modelle` now asks
  "Fortlaufende Gespräche je Topic?" with yes as the suggestion and writes
  `SESSION_MODE=resume` or `SESSION_MODE=off` to the `.env`; the choice takes
  effect after a restart of the bot. An existing installation without the
  value stays off until you run the step and save. `tybo pruefen` shows the
  state in a new line "Session-Modus".

- **Database outages:** when Supabase is down or a call hangs, the chat
  keeps working. Messages are kept in a local queue
  (`data/message-retry.sqlite`) and written to the database once it is back;
  tybo tells you when the outage begins and when it is over. New facts,
  goals and reminders are not saved during the outage. Database calls give
  up after 10 seconds (`TYBO_SUPABASE_TIMEOUT_MS`); the queue holds up to
  500 messages and 20 MiB (`TYBO_MESSAGE_QUEUE_MAX`,
  `TYBO_MESSAGE_QUEUE_BYTES`).
- **Less data from Supabase:** facts and goals used to come from the
  database with all columns, including the vector of the semantic search
  (around 19 KB per fact), and every prompt loads them. tybo now names the
  columns it needs, also for the latest messages in the prompt and for the
  text search in messages. The "Jobs" view of the WebUI gets the title of a
  conversation without a database query.
- **From local files to Supabase:** if you started without a database and
  switch later, the bot carries your local facts, open goals and waiting
  reminders over to Supabase at its next start and sends one message with
  the numbers. Facts that look like secrets are not transferred. The local
  files stay as a copy, and `tybo pruefen` shows what is still outstanding
  ("Lokale Ablage").
- **Supabase with your own credentials:** the connection test of
  `tybo setup datenbank` with your own credentials now checks the schema
  before it writes anything, and names the first missing migration. A paused
  cloud project is reported as paused, with the way to resume it in the
  Supabase dashboard, also in `tybo pruefen`.

- **Office, CSV and text files in the browser:** the paperclip, drag and
  drop, paste and the Android share target now also take DOCX, XLSX, PPTX,
  CSV and TXT, up to 20 MB each. Macros, encrypted archives and UTF-16 text
  are refused. Documents appear in the history with name and download,
  without a preview. The engine gets the path of the unchanged file, as with
  Telegram; whether it can read the format depends on its tools, and the
  fallback models cannot read Office files.
- **Web conversations catch up:** `/goal` now works in every web
  conversation, not only in the direct chat and in Telegram topics. Web
  conversations show the time of the last activity in the sidebar, move up
  on a new answer and get a dot for new messages. Texts no longer promise
  Telegram where it is not set up.
- **Briefing and check-in times in the browser:** settings, "Routinen", new
  section "Briefing und Check-in" with the time windows for the morning
  briefing and the check-ins and a quiet time for both. The same values live
  under `proactive` in `config/settings.json`; the defaults are unchanged.
  After a changed start time the form names the command to run
  (`tybo dienste morning-briefing` or `tybo dienste smart-checkin`).
- **More room on the phone:** as soon as the message field contains text,
  the microphone and the buttons for talking and calling make way; the
  paperclip and send stay. A short conversation title in the header is no
  longer cut off.
- **Telegram command menu, `/start`, addressed commands:** typing `/` in
  Telegram now shows a menu of commands; the bot registers it at its next
  start. `/start` greets you and names `/help`, `/new` and `/stop`. Commands
  with the bot name attached work (`/stop@your_bot`), commands addressed to
  other bots are ignored. A mistyped command gets "Meintest du /help?"
  instead of going to the model.

- **Kimi K3 as first fallback stage, now visible and switchable:** the
  fallback models have long started with Kimi K3 over OpenRouter, but
  nothing said so. The WebUI shows it under settings, "Modelle", section
  "Fallback" as "Kimi K3 als erste Ersatzstufe" with "Standard", "An" and
  "Aus", and `tybo setup modelle` asks once an OpenRouter key is entered.
  The choice is stored as `fallback.k3` in `config/settings.json` and wins
  over `FALLBACK_K3` in `.env`. Nothing changes by itself.
- **When the engine fails:** if Claude Code is not signed in, the API key
  for `CLAUDE_AUTH=apiKey` is missing or the usage limit is reached, tybo
  says so in the conversation with the next step. A fallback model now knows
  the role of the agent you are talking to and that it cannot remember
  anything or set a reminder; if you ask for either, tybo adds "Hinweis: Das
  Ersatzmodell hat nichts gespeichert.". The remaining English error
  messages are German and name a next step.
- **Engine `api`:** the direct Anthropic API now caches the stable part of
  the prompt and the conversation so far, and says so when an answer was cut
  off at the output limit.
- **Costs explained correctly:** with a subscription login Claude Code
  counts against the limits of your plan, not against a dollar credit per
  month. `/credit`, `/plan`, the docs and `.env.example` no longer claim plan
  amounts; the real limit windows are in `/motor` and under settings,
  "Status".

- **"Heimnetz" on a machine with a public address:** `tybo setup webui`
  checks the network addresses before it binds the WebUI to all interfaces.
  If one of them is public, it warns that the WebUI may be reachable from
  the internet without HTTPS and saves only after an explicit confirmation.
  `tybo pruefen` shows a warning line "Direktzugang" for an existing
  installation with this combination; the exit code stays 0. An own reverse
  proxy in front of the WebUI is documented as not supported.
- **Permissions of the engines in `tybo pruefen`:** a new section "Rechte"
  lists the default engine, the backup stages, engines per agent and the
  permission level of Codex and OpenCode. Codex on `full` (no sandbox) and
  OpenCode on `auto` show a warning once that engine is in use; the exit
  code stays 0.
- **Installer:** on a Mac it checks Git before it downloads Bun, and on a
  new installation it checks the Claude CLI before setup and says how to
  install and sign in. On a machine with a screen it offers the setup in the
  browser. If `claude` lies in `~/.local/bin` but not in the PATH,
  `tybo setup voraussetzungen` offers to save the path as `CLAUDE_PATH`.
- **Your own MCP file no longer blocks updates:** `config/mcp-servers.json`
  is now optional, ignored by Git and no longer shipped. Without the file
  Codex and the fallback models use a built-in `firecrawl` entry with the
  same content as before; a file of your own replaces that default
  completely. If you had edited the shipped file and update with
  `git pull --ff-only`, move it out first, run
  `git restore -- config/mcp-servers.json`, pull, and copy it back; the
  installer keeps your version by itself.
- **Autostart on the Mac, said honestly:** the launchd service belongs to
  your user account and starts only after you log in, not with the computer.
  Setup, `tybo pruefen` and the docs now say so.
- **Documentation:** new pages and sections on data and services (which
  provider gets what, and how to turn it off), a lost phone or access in
  foreign hands, your own agents without code, MCP servers for Claude Code,
  a routine example with a message and weekday schedules, and the terminal
  before the installation. `SECURITY.md` describes the private reporting
  path, `CONTRIBUTING.md` how a contribution reaches the repository.
- **Deploy on a server:** `deploy.sh` now runs the type check and a smoke
  test (`bun run test:rauch`) instead of the full test suite. For
  contributors `bun run check:schnell` runs the type check and only the
  tests affected by a change; `bun run check` now also runs a linter.

### Removed

- The WhatsApp gateway and the guest assistant are no longer part of tybo:
  the gateway and its channel code, the package script `whatsapp`, the
  WhatsApp section of `.env.example` and the two Twilio rows of the key
  catalog are gone. A gateway that runs as a service stops working after the
  update. Phone calls through ElevenLabs with a Twilio number are not
  affected.

## 2.18.0: a second engine when the limit is full, jobs that come back to you

- **Backup stages:** when the limit of your subscription was full, a
  fallback model with a reduced set of tools answered. Now you can line up to
  four backup stages behind your default engine, for example Claude Code
  with another model, then Codex, then OpenCode. If a stage is at its limit
  or not ready (not installed, not signed in), the next free one answers,
  also within the same turn when a run fails at the limit. The fallback
  models stay as the last net. Set it up in the WebUI under settings,
  "Modelle", section "Motor", or as `engine.backups` in
  `config/settings.json`. Without backup stages everything works as before.
- **Automatic switch:** with backup stages tybo switches before the limit is
  hit. A measurement at or above the threshold (95 %, adjustable from 50 to
  99) blocks that limit window until it resets; a newer measurement below
  the return threshold (15 points lower by default) releases it early. A
  running answer is never switched. `/motor auto aus` turns the threshold
  off; limit errors and outages still make the next stage step in.
- **Handover and messages:** every engine keeps its own session. After a
  switch the new engine gets the conversation so far (up to 30 messages and
  24,000 characters). A switch is reported once in the direct chat and in
  the WebUI, and the conversation shows a note before the first answer of
  the other engine, also on the way back and when no stage is free.
- **Limits per engine:** tybo keeps the state of every limit window with its
  reset time: for Claude Code from the event stream of each run and from its
  usage report (week, five hours, the weekly limit of a model family), for
  Codex from the session file of each run. For OpenRouter the WebUI shows
  credit and limit of the key. Your own script can deliver measurements with
  `bun run limits set`; `bun run limits show` prints the state. tybo reads no
  login token of an engine and calls no undocumented endpoint.
- **Engine per conversation and per agent:** an agent can have its own
  engine (WebUI, settings, "Agenten"). The order of precedence is
  conversation (`/motor codex`), agent, default; `/motor standard` only
  removes the choice of the conversation. The direct Anthropic API stays a
  choice by hand and never steps in as a backup.
- **`/motor`** shows the order of stages, why this engine answers, and state
  and age of the measurements. New: `/motor auto an`, `/motor auto aus`,
  `/motor pruefen` (measure again and re-evaluate blocks) and
  `/motor werkzeuge`.
- **In the browser:** the chat always shows the engine of the conversation
  as a pill; its menu gives the reason and switches the engine for this
  conversation. The section "Motor" moved from "Agenten" to the top of the
  "Modelle" tab, with order, automatic switch, state per engine and "Jetzt
  messen". The "Status" tab lists the tools of every engine.
- **The same tools in Codex:** so that Codex can stand in for Claude Code,
  tybo hands it the MCP servers Claude Code uses as parameters of each run
  (only at permission level "Voller Zugriff", nothing is written into the
  Codex configuration), makes the skills of Claude Code visible through
  links under `.agents/skills/`, and adds the overview of Claude Code's
  project notes to a new Codex session. `/motor werkzeuge`, `tybo pruefen`
  and the "Status" tab show what each engine has and what is missing, with
  the reason. Each part can be turned off under `engine.codex` in
  `config/settings.json` (`mcp`, `skills`, `claudeNotes`).
- **Side tasks during a block:** the judge of `/goal`, threads and the
  review move to the OpenRouter fallback model while the limit windows of
  their Claude model are blocked. Without an OpenRouter key they pause until
  the block ends.

- **Jobs on Codex, defaults from the settings:** `bun run job start --engine
  codex` runs a background job on Codex. Without `--model` and `--effort` a
  job now takes model and effort from `config/settings.json`
  (`defaults.model` for Claude, `engine.codex.model` for Codex), no longer a
  fixed default.
- **Resume a job:** a job that was aborted or ran out of time can continue
  in the same Claude session, with the button "Fortsetzen" at its message or
  with `bun run job resume <id>`. Nothing resumes by itself, and the job
  keeps its ID ("Lauf 2", "Lauf 3").
- **Jobs can ask:** a Claude job can stop, ask you a question with answer
  buttons and carry on with your answer; in Telegram you can also reply to
  the question with a text. Up to five questions per job; a question
  unanswered for 48 hours ends the job, which can then be resumed.
- **`--zurueck`:** with this option the report of a job goes back into the
  conversation that started it, and tybo works on with it, for example to
  check it or to start the next step. At most three such jobs may follow
  one another.
- **Jobs in the browser:** a new view "Jobs" next to "Offene Fäden" lists
  jobs that wait for you, running ones and the last 20 finished. There you
  answer a question, resume or stop a job and read its log and report.

- **Files in the installed app on iPhone and iPad:** opening or downloading a
  file led to a page with no way back. "Herunterladen" now hands the file to
  the share sheet, and "Öffnen" shows an HTML file in a viewer with a close
  button. In every browser a tap on an image preview opens the image in that
  viewer.

## 2.17.0: voice agents from recipes, a tidier memory

- **Voice agents from recipes:** a voice agent is no longer assembled by hand
  at ElevenLabs but described in a recipe, a file
  `config/voice-agents/<id>.json` (examples in `config/voice-agents.example/`:
  a call answering service, a personal assistant and a trainer). tybo creates
  the agent at ElevenLabs from it, with its tests. Each recipe names a
  template (`anrufannahme`, `jarvis`, `experte`) whose fixed rules cannot be
  removed: say that an AI is speaking, read numbers back digit by digit, in
  an emergency point to 112 and end the call, make no promises on your
  behalf. Needs `ELEVENLABS_API_KEY`. `/anruf` and an agent you set up by
  hand keep working as before. tybo does not assign phone numbers.
- **`/sprachagent`** in Telegram, the WebUI and the terminal: `liste`,
  `testen <id>`, `loeschen <id>`, `link <id>`, and `neu <description>` or
  `aendern <id> <wish>`. For `neu`, a background job writes the recipe (for
  an expert also a knowledge file with sources), you pick a voice and approve
  with buttons; the approval shows the estimated cost per minute. Nothing is
  created without a button, and an agent is only unlocked once its tests
  pass or you unlock it yourself.
- **Voice agents in the browser:** a new area "Sprachagenten" in the WebUI
  with a list, details and a wizard in five steps (purpose, voice with a
  sample, knowledge and behaviour, access, check and start). Experts and the
  personal assistant can be talked to on a page of their own, only after
  login: one conversation at a time, with the limit per call and the monthly
  minute budget from the recipe.
- **Practice with an expert:** after a practice conversation tybo rates it
  against the three criteria of the recipe, with quotes of what you said, and
  shows the last five sessions. This needs the ElevenLabs post-call webhook,
  which only the `server` profile receives.
- **Own phone line (optional):** `ELEVENLABS_PHONE_PROVIDER=sip_trunk` lets
  `/anruf` dial through a SIP trunk. `deploy/sip-vermittlung/` holds a small
  exchange for a private easybell line, so agents can answer calls to a
  landline number.

- **Memory, goals:** with Supabase every goal failed silently; goals work
  now, and a failed save is reported in the conversation.
  `tybo gedaechtnis ziele-nachholen` offers goals from old answers again, as
  suggestions with buttons.
- **Memory, the core:** `/kern` keeps a short overview (who you are, how you
  work, what you are working on; at most 2,000 characters) that is in every
  fresh session, whatever the topic. `/kern entwurf` drafts it from your
  facts, `/kern setzen <text>` takes your own text; the file is
  `config/kern.md`.
- **Memory, facts:** every fact carries its date in the prompt, with a note
  that older ones may be outdated. Follow-up messages bring up to five
  matching facts the session has not seen yet, and tybo can look facts up
  during a conversation. tybo remembers more strictly: research goes into the
  knowledge base, not into facts.
- **Memory, tidying up:** facts can be archived instead of deleted and
  brought back (`tybo gedaechtnis archiv`, `zurueckholen`).
  `tybo gedaechtnis bereinigen --datei <path>` works through a list of
  duplicates and outdated facts, confirmed with buttons.
- **Memory, secrets:** a value that looks like a password, token or API key
  is not stored as a fact. Older facts with such a value stay, but the value
  is masked in every prompt and output; `tybo gedaechtnis geheimnisse` lets
  you keep or archive them one by one.
- **Memory, suggestions:** tybo now only asks before remembering when the
  turn read content from the net or an uploaded file. Files on your own
  machine no longer count as foreign, nor does `gh` against repositories of
  the accounts in `TYBO_TRUSTED_GITHUB_OWNERS`.
- **Telegram token:** the bot token never appears in a log; the nightly
  check searches the logs for it and warns.

- **Maintenance:** `tybo wartung` clears things that can be recreated safely
  (Xcode test simulators, download and build caches, oversized own logs) and
  reports the space gained; `--dry-run` only shows. As a weekly routine:
  `tybo dienste wartung` (Sundays 03:15), settings in `config/wartung.json`.
- **Services after updates:** services listed in `config/wartung.json` are
  restarted when they still run an older version than the installed one, for
  example the Cloudflare tunnel. The bot itself is never restarted that way.
- **Nightly check:** it now runs on Linux too (systemd timer in your time
  zone from `USER_TIMEZONE`, otherwise PM2 or cron) and checks whether the
  bot process runs and answers and whether the chosen engine is installed and
  logged in. It warns earlier about low disk space and shows maintenance,
  service versions and new facts of the last seven days. Set it up with
  `tybo dienste health-check`. On Linux `/routinen` lists the systemd timers.
- **`tybo pruefen`:** checks the chosen engine and its login with the `PATH`
  of the service, whether the bot really runs (on macOS a loaded but stopped
  service is an error) and, in the line "Schema", whether the database is
  missing a migration.
- **Without a Claude account:** a machine with only Codex can be set up;
  `tybo setup` asks for the engine in the step `modelle` and says clearly
  what is missing (background jobs and the side tasks need Claude or a side
  model of their own). `docs/server.md` has the table of what works with
  which engine.
- **Updates and the database:** an update brings new code but no new tables.
  The installer now says when `db/` changed, the bot checks for missing
  migrations at every start and reports them once, and Supabase on this
  machine applies them itself at `tybo datenbank start`.
- **Telegram conflicts:** a second bot with the same token (409) or a
  rejected token (401) only pauses the Telegram intake. WebUI, reminders,
  background jobs and goals keep running, and the WebUI status page and
  `tybo pruefen` show it. tybo never deletes a Telegram webhook itself any
  more: when moving back from the `server` profile to polling, delete it by
  hand (`docs/telegram-webhook.md`).
- **Background jobs under systemd:** they survive a restart of the bot
  (`KillMode=process` in the unit file).
- **More robust:** a stale `bot.lock` no longer blocks the start, and a
  refused start says which process holds the lock. `/stop` during an active
  goal never ends the bot. When the Claude CLI is missing, the fallback
  models also step in on Linux, and the reply names the reason once per
  conversation.
- **WebUI:** audio and video from messages play in the chat, HTML files open
  in a tab of their own, sandboxed. The Telegram list and the message
  fetcher read far less from Supabase.
- **Models:** `claude-fable-5-2` is in the model list, and effort `max` can
  be chosen for Claude too.

**Updating from 2.16.0**

- Run the installer again, `curl -fsSL https://tybo.ai/install | sh`, then
  `tybo setup datenbank` before restarting: two new migrations (fact archive,
  fact search). In the cloud this needs a fresh access token (`sbp_…`).
- With semantic search in the cloud, run `tybo setup suche` once more so the
  updated Edge Function `search-memory` is deployed. Until then follow-up
  messages find facts by shared words only.
- Linux with systemd: run `tybo setup autostart` once to add
  `KillMode=process` to the existing unit file (`tybo pruefen` warns until
  then), and `tybo dienste health-check` for the nightly check.
- PM2: recreate the bot entry once with `tybo dienste telegram-relay`, so it
  gets the longer stop timeout and can release its lock (the bot restarts).

## 2.16.0: a new public history

- **New history:** the public repository starts over with a single commit
  "tybo 2.16.0". Earlier commits, tags and releases (2.12.0 to 2.15.1) are
  gone; they still contained code from the project tybo started from. The
  code is the same as in 2.15.1.
- **Existing clones:** run the installer again,
  `curl -fsSL https://tybo.ai/install | sh`. It recognises the new history
  and moves a clone without local changes to 2.16.0; `.env`, `config/`,
  `data/`, `logs/` and `models/` stay. Updating by hand: back up your own
  changes first, then `git fetch origin && git reset --hard origin/master`
  and `bun install --frozen-lockfile`. A plain `git pull --ff-only` fails
  once.

## 2.15.1: rewritten from the ground up, installer ready for a new history

- **Installer and a rebuilt history:** running
  `curl -fsSL https://tybo.ai/install | sh` again also updates a clone when
  the public history has been rebuilt (no common ancestor with the new
  version). A clone without local changes or own commits is moved to the new
  version; `.env`, `config/`, `data/`, `logs/` and `models/` stay. With own
  commits, tracked changes or files in the way, the installer stops and
  explains what to do, without changing anything.

- **Convex removed:** tybo stores history, facts and goals in Supabase (in
  the cloud, on this machine or entered by hand). Without Supabase only facts
  and goals are kept, locally in `memory.json`; Telegram history is not
  stored then (WebUI conversations live separately under `data/web/`).
  `tybo setup datenbank` offers the three Supabase ways; the
  `convex/` folder, `bun run setup:convex`, `bun run test:convex`,
  `bun run migrate:convex` and the `convex` package are gone. If `CONVEX_URL`
  is still in your `.env`, tybo ignores it and logs a notice at start.
- **Moving from Convex:** 1. Back up your data first, best before updating:
  a backup export in the Convex dashboard or `npx convex export --path
  convex-backup.zip` in the folder where you set up Convex. 2. Run
  `tybo setup datenbank` and pick one of the three Supabase ways; your old
  Convex lines in `.env` do not get in the way. 3. There is no tool that
  copies data from Convex to Supabase: history, facts, goals and images
  start fresh in Supabase. The former `scripts/migrate-to-convex.ts` worked
  the other way round (Supabase to Convex). Re-enter important facts and
  goals in the chat and keep the backup for reference;
  `tybo erinnerungen importieren` only reads an old `config/reminders.json`,
  not Convex data, so re-create open reminders. 4. Delete `CONVEX_URL`,
  `CONVEX_AUTH_TOKEN` and any other `CONVEX_*` lines from `.env` and restart
  tybo. Step by step: `docs/einrichtung.md`, section "Umzug von Convex".

### Unabhängig: rewritten from the ground up

tybo's own code and documentation replace what the project started from.
Features were rewritten, not dropped; behaviour that worked stays, often
with fixes.

**Rewritten**

- **Storage:** one store for history, memory, knowledge base, images, jobs
  and costs on Supabase, with a new schema and Edge Functions. Fact search
  now really ranks by meaning, umlauts survive the knowledge search, and
  German deadlines in `[GOAL: … | DEADLINE: morgen]` are kept.
- **Reminders:** built in, in Supabase or without a database in `data/`,
  with repeats, buttons in Telegram and the WebUI, `/erinnerungen` and the
  `[REMIND: …]` tag.
- **Chat core:** one turn for Telegram, WebUI and terminal; commands,
  questions with buttons, progress, agent consultations and Telegram output
  (long code blocks no longer break) are shared modules. `src/bot.ts` only
  wires them together.
- **Engines and costs:** Claude Code runs on your subscription or your API
  key, set with `CLAUDE_AUTH`. A fourth engine `api` talks to the Anthropic
  API directly. Every run of every engine is booked in one place; `/credit`
  and `/plan` work in all channels.
- **Server and hybrid:** the server profile is the same bot process with a
  Telegram webhook (`bun run vps`, `TYBO_PROFILE`), hybrid with peer health.
- **Agents and board:** new prompts for all eight agents; the morning
  briefing and `/board` read the same data sources (goals, Google Calendar
  and Gmail, Notion, news). `tybo setup google` connects Google.
- **Check-ins and briefing:** routines with quiet hours, windows and a real
  snooze, settings in the `proactive` block of `config/settings.json`, a
  German briefing without completed goals. Check-ins can offer a phone call
  as a button; the nightly check replaces the old watchdog.
- **Phone calls:** `/anruf [reason]` in every channel instead of the words
  "call me" in a Telegram message, with the call summary in the chat.
- **Services:** `tybo dienste`, `tybo pruefen` and `tybo deinstallieren`
  set up, check and remove the background services on macOS and Linux.
- **Docs:** `CLAUDE.md`, troubleshooting, FAQ, architecture and
  `.env.example` are new, the developer guide is shorter.

**Removed**

- Convex (see above).
- The Agent SDK session (`USE_AGENT_SDK` and the package): the `claude`
  engine with `CLAUDE_AUTH=apiKey` does the same.
- Model routing by complexity: tybo always uses the configured model, and
  `/credit` counts and warns but never switches models.
- The feedback loop that wrote `config/patterns.md`.
- `upgrade.ts` (run the installer again to update) and the Windows Task
  Scheduler for check-ins and the briefing (on Windows only the bot runs,
  via PM2).

**Moving over**

- **Convex:** see "Moving from Convex" above.
- **Old reminders** in `config/reminders.json`: `tybo erinnerungen
  importieren` takes them over once.
- **Check-in times** from `config/schedule.json` and the old check-in state
  are taken over once into `config/settings.json` and
  `data/proactive-state.json`; existing new values win. If you set up
  check-ins or the briefing before, run `tybo dienste` once more so the
  services start the new routines.
- **Subscription counter:** the old `credit-tally.json` is taken over once,
  the current cycle is kept.
- **`CLAUDE_AUTH`:** without it tybo behaves as before (API key if set,
  otherwise the subscription). Set `CLAUDE_AUTH=subscription` to keep
  `ANTHROPIC_API_KEY` only for the `api` engine and image descriptions.

## 2.15.0: talk to tybo, privately on your own machine

- **Private voice, recommended:** NVIDIA Parakeet listens and Kyutai Pocket
  TTS answers with the German voice "Jürgen" (`juergen`, CC-BY-4.0), both on
  your own machine: no audio or text goes to a speech service and there is
  no cost per minute. `tybo setup sprache` downloads, verifies and tests
  both (Mac with Apple Silicon, Linux x64 and arm64). On slow machines such
  as a Raspberry Pi it suggests Piper (voice Thorsten) instead.
- **Talk mode:** a microphone button in the WebUI. Each spoken question
  becomes a full tybo turn with all tools; tybo detects the pause, reads the
  answer aloud (no tables or code) and listens again. Tap to interrupt.
- **Handset:** a running conversation in the WebUI with short answers after
  about two to three seconds. Interrupt tybo by speaking, mute, hang up;
  tools during the call (web search, calculations, a thinking task that
  continues in the chat), memory tags and approvals, and the whole call in
  the conversation history. When tybo is unsure what it heard, it asks back
  instead of guessing.
- **ElevenLabs, optional cloud:** as an alternative, ElevenLabs can speak in
  the handset (streamed, v3 Conversational by default) and Scribe can
  recognise speech, each falling back to the local way when ElevenLabs is
  unreachable. It costs ElevenLabs credit and sends the reply text or your audio to
  ElevenLabs.
- **Your own voice:** clone your voice for talk mode with Pocket TTS or
  Qwen3-TTS, optional and only with consent; never used for
  Telegram or phone calls.
- **Settings, "Speech" tab:** choose recogniser, voice and the model for
  spoken questions and for the handset, with a voice sample and a probe.
- **Nightly check:** `bun run health` tests all important functions and
  sends a report with ticks, warnings and errors to Telegram and the WebUI.
- **Reliability:** a streaming watchdog counts partial messages as signs of
  life and names the phase on a timeout; background jobs no longer start
  detached commands and report leftovers.
- **Voice bridge:** only approved phone numbers get your profile, memory and
  tools.

## 2.14.0: tybo as an app on your phone, Telegram optional

- **Install the WebUI as an app:** on iPhone (Safari, "Add to Home Screen")
  and Android, tybo gets its own icon and opens full screen. When the
  computer running tybo is asleep, the app says so and offers a retry.
- **Notifications:** Web Push per device for finished answers, questions
  that need your decision and reports, never for the conversation you are
  looking at. Switch it on under Settings, "Notifications".
- **Share and camera:** on Android tybo appears in the share menu (photos,
  links, text); on both platforms you can take a photo straight from the
  chat.
- **Telegram is optional:** conversations, reports and approval buttons
  work in the WebUI alone. `tybo setup`, the terminal chat and the health
  check handle a setup without a bot token.
- **Access from your phone for everyone:** `tybo setup zugang` sets up
  Tailscale (recommended), your own domain via Cloudflare Tunnel with
  Access, or local only. Guide: `docs/handy-app.md`.

## 2.13.0: choose your engine, guided search, Raspberry Pi

- **Choose the engine:** besides Claude Code, tybo can now run on **Codex**
  (with your ChatGPT login) or **OpenCode** (with OpenRouter or another
  provider). Pick a default in the WebUI settings or switch per conversation
  with `/motor`; sessions remember their engine.
- **Local Supabase for good:** Supabase on your own machine now starts
  with the system and comes with a backup command (`tybo datenbank`).
- **Semantic search, guided:** `tybo setup suche` deploys the Edge Functions
  and tests them; choose OpenAI, Google Gemini or a local Ollama model for
  embeddings, and switch later with a background recompute.
- **Raspberry Pi and Linux:** a systemd user service via `tybo setup
  autostart`, parallel jobs sized to the available memory, clearer installer
  hints, and a guide for running tybo around the clock on a Raspberry Pi 5
  (`docs/raspberry-pi.md`).
- **Parallel work, safer:** a notice when all slots are busy, `/stop` works
  immediately, `/new` no longer comes back, button answers land in the right
  topic, goals resume after a restart.
- **Long runs:** the time limit counts idle time instead of total time, and
  after a timeout tybo reports the state instead of restarting with a
  fallback model.
- **WebUI:** timestamps on all messages.

## 2.12.0: first public release

The first public version of tybo, an always-on AI assistant on Telegram and
in the browser, powered by Claude Code.

- **Telegram relay:** messages go to the Claude Code CLI on your machine,
  answers come back with live progress for longer tasks; photos, documents
  and voice messages are supported.
- **WebUI and terminal chat:** chat in the browser (also from your phone in
  the home network) or with `tybo` in the terminal, with the same topics,
  commands, files and inline questions as in Telegram.
- **Setup assistant:** `tybo setup` (or `tybo setup --web` in the browser)
  checks the requirements, tests every entry and sets up autostart via
  launchd or PM2.
- **Agents and topics:** specialised agents bound to Telegram forum topics,
  one continuous Claude session per topic, `/board` for multi-agent
  discussions, `/agent` to adjust an agent from the chat.
- **Memory:** facts, goals and conversation history in Convex or Supabase;
  when a session ends, tybo suggests what to remember instead of writing it
  silently.
- **Goals:** `/goal` keeps tybo working on a standing goal per topic, with
  quality gates, a judge model and a turn budget; `/stop` interrupts.
- **Background jobs:** `tybo job` runs long tasks detached and always
  reports back, even after a crash.
- **Fallback models:** OpenRouter or a local Ollama model answer when Claude
  is unavailable, with your MCP tools.
- **Subscription credit guard:** routes models to stretch the Agent SDK
  credit of a Claude subscription and shows usage with `/credit`.

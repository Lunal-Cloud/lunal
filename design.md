# Lunal design system

How Lunal looks and behaves: the rules the app follows, its tokens, and its recurring patterns.

---

## 0. Lunal's own rules

What the app actually does. Where these differ from the general notes below, **these win**. Tokens live in `web/src/index.css`.

**Keep it simple**
- **No tray + card, no near-black backgrounds.** The dark gray tray (`--tray`) confuses people; don't put cards inside trays or controls on black. Exceptions, on purpose: the task box (composer) and the onboarding card, which copies it. For soft fills use `--wash` / `--wash-strong`: segmented tracks, chips, code, table headers, key rows, skeletons.
- **Settings groups are cards.** Each group of rows sits on one card: `bg-surface`, `rounded-xl` (12px), `shadow-card`. Rows inside are divided by hairlines and padded 16px in (`rowsClass` / `cardClass` in `components/settings/SettingsFrame.tsx`). The section title and description sit above the card, on the page. A row is title and description on the left, the control on the right (`SettingRow`).
- **Galleries sit on a card too**, padded 16px (the theme gallery).
- **All connectors (agents, sandbox providers) share one card**, a row each with hairlines between. Connected ones come first, each with its keys and usage under it; the rest are in alphabetical order. The 36px mark tile shows the real logo: agents via `AgentLogo`, every sandbox provider via `SandboxLogo` (Simple Icons where they have one; the rest from each provider's own SVG, or its icon traced, in `sandbox-marks.json`, without its background tile). Marks are drawn in their brand's colors (Claude's orange, Modal's green, E2B's orange, Upstash's green, Northflank's and Unikraft's gradients, Agent37's two greens…). A brand color too dark or too light for a mode gets a shade of itself there (Superserve's pale green turns darker in light mode, Boat's blue lighter in dark mode). Brands that are black and white (Vercel, Daytona, CodeSandbox, Koyeb, Freestyle, Blaxel, Tensorlake, Beam, CreateOS, Maritime, Instabox) take the text color. It falls back to the initial when there is no logo. A sandbox key with live sandboxes shows a green "2 running" chip.

**Corners** (see 2.4)
- Corners are kept a little tight throughout (see 2.4).
- Sidebar rows (nav, tasks, account) and the sidebar search field are **6px**. Don't change them with the rest of the scale.

**Sidebars**
- Menu rows are 32px with 6px corners, the same as sidebar rows.
- The account menu (the user row) has Settings, then **Appearance ›**, a side list of two rows, **Mode ›** and **Theme ›**, each showing its current value and opening its own side list: Light, Dark, System; and every color theme, with a small two-tone dot. A check marks the current one, and picking keeps the menu open. Then Support › (headset icon), then Sign out.
- Beside the account row, at the sidebar's foot (main and settings sidebars), a ghost **Feedback** icon button (chat bubble) opens a small menu upward: Send feedback (chat bubble) and Report a bug (bug). Each opens a dialog with one textarea, Cancel and Send (⌘Enter sends); a toast thanks you and it's saved server-side with the page it came from.
- While onboarding isn't finished (and isn't open), the sidebar's foot shows a **Finish onboarding** card above Get Self-host: `bg-surface`, 10px corners, `shadow-card` (stronger on hover), padded 12px; "Finish onboarding" (13px medium) with "2 of 5" faint on the right, then each step on its own line (12.5px, 8px apart): a 16px soft-green check once done (faint text), else an empty ringed circle (the next step medium, the rest muted). The whole card opens onboarding. 
- The main sidebar's list is **Threads** (not Tasks), with no count beside group headings. The list starts 8px under the page links. Group headings (Pinned, Threads; running threads sit in Threads by recency with their spinner, no In progress group) keep their normal case (not uppercase): 12.5px, semibold, `text-fg-muted` (not full color), so they read as headings and not as rows. It loads 20 at a time; a plain "Show more" row below adds 20 more. While the list scrolls, each group's heading (with Threads' search and + buttons) **stays at the top** (sticky, `bg-sidebar`) and only the rows move under it; rows fade out for 24px just under the heading (about half a row, so a row going under it never looks sliced) (a `bg-sidebar` to transparent gradient), as they do at the list's bottom edge, but only once the list is scrolled (nothing above, no fade). Pinned and in-progress threads always show.
- **While threads load**, the **Threads** heading with its search and + buttons shows at once, and only the rows below it wait: seven placeholder rows shaped like thread rows (a 10px title bar of varied width with a small age bar at the right, then a thinner, shorter bar for the line under it), `bg-wash-strong` / `bg-wash`, pulsing together.
- **No threads yet:** under the Threads heading, centered: a chat icon in `fg-subtle` (no tile behind it), then "No threads yet" (13px medium, `fg-muted`) and "Start one with New task" (12.5px, `fg-faint`).
- **Threads that couldn't load:** same place and look, with the Threads heading and its buttons kept: the error icon, "Couldn't load threads", the server's message (or "Couldn't reach the server. Check your connection.") and a small **Refresh** button (reload icon, a spinner while it loads). It also retries by itself every 10 seconds, the note staying put meanwhile. Only when there's nothing to show: a refresh that fails keeps the threads already listed.
- The main sidebar's **New task** row shows its shortcut on the right as plain faint text ("⌘⇧O", 12px `fg-faint`), no keycaps.
- At the top of the main sidebar's pages (above New task, 10px below it) is a **Search** field that opens the command palette (⌘K): 32px, 6px corners, `bg-wash` with a hairline (like the settings sidebar's search), a search icon, "Search" in `fg-subtle`, and "⌘K" on the right as plain faint text (no keycaps); `bg-wash-strong` on hover. It's a button, not an input.
- **Thread search** is the command palette scoped to threads: a 24px ghost search icon button at the right of the **Threads** heading (and ⌘⇧K) opens it with a **Threads** chip before the field (× or Backspace in the empty field widens it to everything), followed by a + button that goes to the new task page (⌘⇧O in its tooltip).
- A row's look must not change its size. The active task is marked by `bg-wash-strong` and `text-foreground` only, **never a heavier weight**: bold text is wider and shifts.
- The settings sidebar header is a 28px back button (the arrow only, **background on hover only**: `hover:bg-wash-strong`), then "Settings" as a plain title, then the collapse button.

**Selection**
- Chosen tiles (mode, theme) get a **1.5px ring in the brand color**: `shadow-[0_0_0_1.5px_var(--brand)]`. Unchosen tiles have a hairline that strengthens on hover. The label under a chosen tile goes from `text-fg-subtle` to `text-foreground`.
- Color swatches are 24px circles: a 2px `ring-foreground` with a 2px offset when chosen, then a rainbow swatch that opens the color picker for any color. One component, `components/settings/SwatchPicker.tsx`, is used for both the dot color and the brand color.

**Color you can change** (Appearance, kept in the browser, put on before first paint)
- **Mode:** System, Light or Dark (next-themes). It is shown as small window previews; System is split half light, half dark.
- **Theme** (`web/src/lib/colorTheme.ts`): each theme is five colors per mode (background, sidebar, surface, foreground, accent). Every other token (borders, `fg-*`, washes, focus, `info`) is **mixed from those five** with `color-mix`, so a theme restyles the whole app. Adding a theme means adding the five colors per mode, nothing else. Themes without a light palette are marked `darkOnly`.
- **Brand color:** `--brand`, default raspberry `#E14B7D`. It is used for your own chat messages (`bg-brand/10` with a 30% brand edge), selection rings, and solid brand buttons. Text on a solid brand fill uses `text-on-brand` (`--on-brand`): white by default, near-black when someone picks a light brand color. It applies over any theme. Use `var(--brand)` for "yours / chosen", and `--accent` / `--info` for links and focus.
- **New task background:** dots (in a chosen color), a picture of your own (stored in R2; shown `object-cover`, behind everything, not clickable), or plain.

**Beta**
- While the app is in beta, a small **Beta** pill (`components/shared/BetaTag.tsx`: `bg-wash-strong`, 11px, muted, like Last used) sits right after the Lunal name wherever it's shown: the sidebar and the sign-in page.

**Sign-in**
- The sign-in page tags the method this browser used last time (Google, GitHub or email) with a small **Last used** pill: `bg-wash-strong`, 11px, muted, perched on the button's top-right corner like a badge (opaque: the wash over `bg-surface`), or beside the Email label. Only on Sign in, not Sign up. A method counts once its sign-in succeeds (kept in the browser).

**Onboarding** (`components/onboarding/OnboardingScreen.tsx`)
- Onboarding lives at `/onboarding`, a page of the app: behind it is the new task page as it is (its background, dots or picture, and the task box), inert. On top, it looks and behaves like the app's dialogs: the light scrim (`--scrim`, no blur) over the **whole page** (sidebar included), the card centered in the window, fading and rising in (`opacity 0, y 8, scale .97`, 260ms), under any dialog a step opens. No own header or Sign out (the sidebar has those). A ghost × (Close) sits alone at the card's top right (12px in); nothing else on that line. The ×, Escape (unless a step's dialog is open) or a press anywhere outside the card closes onboarding to the new task page, and the app stops sending that account there (in that browser); the sidebar's Finish onboarding card reopens it where it was left. Until then new accounts are sent there before anything else (every signed-in page except GitHub's callback).
- Built like the task box: a dark tray (`bg-tray`, 16px corners, 4px padding, `shadow-popover`, 560px) around a white card (`bg-surface`, 16px corners, `shadow-card`), and **everything is on the card**, nothing on the tray: no progress bar or count (the sidebar card shows progress); padded 20px, the step's title (16px/22px semibold, like a dialog title), a 13px muted line and its content; then a footer with no hairline (`px-5 pb-5`): Back (secondary, small, no icon) on the left, step dots centered in the card (pinned to the middle, whatever the buttons' widths; six 6px dots, 6px apart; the current one a 16px `bg-foreground` pill, done ones `bg-fg-subtle`, the rest `bg-wash-strong`), Continue (primary, small) on the right, enabled once the step is done. Every step has the same height (300px for the step area; less on short screens), so the card never changes size; a longer step scrolls inside it. Steps swap with the blur-in (`opacity 0, y 6, blur 3px`).
- Steps: **Where did you hear about Lunal?** (a two-column grid of choices, 40px, each with its 16px mark before the label (brand colors: YouTube red, Reddit and Hacker News orange, Google's four colors; X in the text color; AI assistant, friend and Other as muted line icons), 9px corners, the chosen one on `bg-wash-strong` with its usual hairline (no brand ring) with a check; Other is just a choice, no text field), **Connect GitHub** (`GithubConnect.tsx`, onboarding only, kept simple: on top, the Lunal and GitHub marks in 56px tiles joined by a line: a hairline: dashes running toward GitHub with a small ringed dot in the middle while not connected; once connected, green fading out at both ends, with a 20px soft-green badge (thin green ring, green check) on a disc of the card's color; then one card with one row: a 32px GitHub tile (a check once done), Connect GitHub and a muted line, and one 112px primary button that moves on: Connect (which, once signed in, goes straight on to GitHub's repo picker if no account has the app yet; GitHub's Setup URL brings you back), Choose repos only if you came back without picking any, then, once connected, the row reads "Connected as @login" over "Repos from …" and the button becomes a secondary **Change repos** (to the installation's repo settings on GitHub, or GitHub's account picker if there are several); under it one faint line with a lock: access can be changed on GitHub any time), **Add a coding agent**, **Choose a sandbox provider** (both `ConnectorSelect.tsx`: three popular ones as tiles in a row (agents: Claude Code, Codex, OpenCode; sandboxes: Modal, Vercel, Sprites), each a 40px logo tile on `bg-wash` over the name, with a small soft-green check in the corner once connected; under them a 44px dropdown for the rest, a stack of four small round logos then "13 more agents", listing each with its logo (Connected as a hint), scrolling past 320px. Picking any opens its connect form in the dialog over the page), and **Add an environment** (the environments made so far on one card, a row each: a 32px layers tile on `bg-wash`, name and repos, a soft-green check; then a 44px **New environment** / **Add another environment** card row with a +, which opens the environment form; creating one there comes back to onboarding; it's done once an environment exists), and **One last thing**, centered: Lunal's mark in an 80px tile with a small gold star badge, `lunal-cloud/lunal` (14px medium) and a muted line, then a simple **Star on GitHub** button in the brand color (36px, `bg-brand`, everything on it `text-on-brand`, card shadow, GitHub mark; the label changes to "Thanks for the star!" after clicking) that opens the repo. It never blocks: Continue is always on. Its button is **Start using Lunal**.
- It reopens on the first step not done yet. Accounts from before onboarding existed skip it. It's the only setup flow: an account that finished it but is missing something since (no agent, sandbox or GitHub) is sent to `/onboarding`, the same screen, and finishing goes to a new task. The old `/setup` page is gone (its links go to `/onboarding`).

**Scrolling**
- Every page that scrolls fades to the background at its top and bottom edge while there's more that way (48px, in `AppShell`); a page that doesn't scroll shows no fade.

**git in a sandbox**
- `git push` / `git pull` to GitHub work from a task's terminal and by its agent with no login: a credential helper (`~/.lunal/bin/git-credential-lunal`, set for github.com only) asks core with the sandbox's own token, and core answers with a short-lived token for that repo, only for repos cloned in that sandbox (push where the user can, else read). Nothing is stored in the sandbox. Not covered: SSH remotes, and the `gh` CLI.

**Confirming**
- Never the browser's own `confirm` box. Ask with `confirm()` from `components/ui/ConfirmDialog.tsx`: the app's small dialog (title, a muted line, then Cancel as ghost and the action as a red destructive button named for what it does: Remove, Delete, Discard, Force push; `danger: false` makes it primary for something safe, like Replace). Escape or a click outside cancels; the action button has focus.

**Loading and waiting**
- Full-screen loading (`AppLoader`) is the **coin** (front `web/public/coin.webp`, back `coin-back.webp` with LUNAL, 128px) turning on its vertical axis (`animate-coin-spin`, 2.4s, still with reduced motion). It's built in 3D: a rim of darkened slices gives it thickness. No tilt, sheen or shadow. No spinner, no text under it.
- The new task page is **always the task box**: no Almost ready or Set up an environment cards. While onboarding isn't finished, or something it sets up (GitHub, an agent, a sandbox, an environment) is missing, typing works as usual; sending (Enter or the send button) keeps the prompt as the draft and opens onboarding over the page.
- The new task page's environment picker ends, after a line, with **New environment** (plus icon) and **Manage environments** (settings icon, opens the environments list).
- **`/model`** opens the **Model and effort** panel over the task box (no header, its title for screen readers only), from its left edge: the models on the left (a search field on top when there are many), the effort levels in a 160px column on the right past a hairline running top to bottom (stacked under them below 380px), each with a small muted heading (**Model**, **Effort**); at most 400px wide. Picking a model moves focus to the effort levels; it stays open until Esc or a click outside. For an agent without effort levels it's only the models (280px), and picking one closes it. **`/effort`** opens only the effort levels (280px), the model's default marked "(Default)", and closes on a pick. The current choice has a check and the panel opens focused on it; keyboard focus shows as the row's wash, like hover, with no focus ring.
- **More `/` pickers**, same look as `/effort` (280px, over the task box from its left edge, a small muted heading, the current one checked, a search field past 8 choices, closing on a pick): **`/agent`** (connected harnesses only; connecting another is in the chip's menu; in a task only while the chip could change it, and only with more than one to pick), **`/sandbox`** (new task page only: the same Connected / Connect a provider list as the chip, picking an unconnected one opens its connect dialog) and **`/access`** (Full access, Ask first, Plan only, each with its hint). Lunal's commands replace an agent's of the same name.
- The new task page's footer chips lead with a logo: the sandbox chip with the provider's mark, the agent chip with the agent's (14px, as in their menus).
- **File and folder icons show at once**: browsers keep them for good (their URLs carry the icon theme's version), the name → icon map loads when a task opens, and a shut folder's open icon is fetched before you open it, so nothing blinks.
- The `/` command list has no title row and no icons: each row is just the command, its argument hint and a muted description. The `@` file list keeps its Files title, count and file icons.
- The new task page has a **Usage** button top-right: just the gauge icon (16px, muted, no background, border or padding; a warning/danger dot when any limit is past 80/95% or blocked). Hovering or focusing it opens (growing out of the icon's corner: from 95% and 6px off to full size in 200ms) a see-through card (tray at 60%, inner surface at 50%, a strong backdrop blur): per connected agent key its logo, name and plan, a thin bar per limit window (label, bar, percent; the reset time on hover), credits and when it was read, then **Manage agents ›** (Lucide chevron, at 40% opacity until hovered). Clicking it opens `/agents`. Hidden with no agent keys. A task's chat has it bottom right, beside the composer, as just the gauge icon (16px, muted, no background, border or padding; only when the chat is at least 900px wide, so it never covers the composer), its card opening upward.
- **Starting a task opens it at once.** Send goes straight to the task's page (its id is made in the browser) with the prompt and a "Starting" reply, and the task tops the sidebar; the server's copy replaces them when it lands. If the server refuses, you're back on the new task page with the prompt as it was (attached files aren't kept) and a toast, or the plan dialog when there's no license, or — when the sandbox key's account can't run Lunal's sandboxes (a Daytona organization on Tier 1 or 2, whose internet is limited; checked before any VM is made) — a small dialog titled "Daytona can't run this task" with the reason, **Close** (ghost) and **Open Daytona** (primary, the provider's site).
- **New version card.** In production the app checks `/version.json` (written by each build) every 5 minutes and when the tab comes back; when a different build is live, a card joins the toasts bottom-right: an info-colored ! circle on top, "A new version is out" / "Refresh to get v0.1.0-beta.3.", a close × in the top-right corner, and a small **Refresh** button (text only, foreground fill) on the right of the text. It stays until refreshed or closed; closing it skips that version only.
- The task sidebar's header has a **refresh** icon button at the right (before the close button on narrow screens): it reloads what the open tab shows (Files: the tree; Changes: git status and the tree; Search: the results; Terminal: reconnects, the shells keep running). It spins while that tab is reloading.
- **Sidebar panels with nothing to show, or an error** (Files, Changes, Search, Terminal) use one look, `PanelNote`: a 22px icon in `fg-subtle`, a 13px medium title in `fg-muted`, and a 12.5px `fg-faint` line, centered 48px from the top, like "No threads yet". Errors use the error icon with the server's message as the line. Files: "No files yet" (folder); Changes: "No repo yet" (branch); Search: "Search the repo" before a query, "No results" (file search); Terminal: "No sandbox yet".
- **The editor with no file open:** a 56px code icon (`fg-faint`, 70%, 1px stroke: big empty-state icons are drawn thinner than the usual 1.5), "No file open" (15px medium, `fg-muted`), "Pick a file in the sidebar, or use a shortcut" (13px), then a 256px list of 32px rows, the action on the left and its keys in a `kbd` on the right; rows that do something get `bg-wash` on hover (6px corners).
- The browser's **address field** has no blue focus ring: focused, it turns `bg-wash-strong` with a `--border-strong` hairline.
- The browser toolbar's **Open in a new tab** button is always there, disabled (like back, forward and devtools) until a page is open.
- **The browser with no page open** looks the same: a 56px globe icon (`fg-faint`, 70%, 1px stroke), "No page open" (15px medium, `fg-muted`), then one 13px line: "Start a dev server in the Terminal, then open its address above".
- The desktop toolbar shows its status as **just an 8px dot** (green connected, pulsing amber starting, red disconnected, faint off); the state is in its tooltip, not written out.
- At the right of the desktop toolbar, a **power button** (a toolbar icon button) starts and stops the desktop; its icon is red while the desktop is on (clicking stops it, after a red "Stop the desktop?" confirm). It replaces the Stop button and is disabled before the sandbox exists or while starting/stopping.
- The desktop's **paste** button opens a dialog (title, description, a monospace textarea, Cancel / Send, ⌘Enter sends), not a bar under the toolbar.
- **The desktop while off** uses the same empty screen: a 56px desktop icon (thin, faint), "Desktop is off" (or "Desktop disconnected" with the reason), a 13px line, then a 44px icon-only primary button (10px corners, 20px icon) 8px lower: a power icon to start (a reload icon to reconnect), its name in the tooltip.
- **Pictures in a reply.** An image the agent links by its path in the sandbox (`![chart](out/chart.png)`, or the repo's full path) is read through the task's files and shown in the reply: at most 384px tall, 10px corners, `shadow-control`, a pulsing `bg-wash-strong` box while it loads; a click opens it in the editor. One it can't read (missing, or outside the repo) shows as a small `bg-wash` chip with an image icon and its name instead of a broken image.
- **Back to the latest.** Scrolled more than 300px up in a chat, a round 32px button with a down arrow (`bg-surface`, border, card shadow) fades in centered just above the message box; it smooth-scrolls to the bottom and the chat follows new output again.
- **Sent pictures show as pictures**, above the message bubble (right-aligned): 160px tall thumbnails, up to 256px wide, rounded 12px with a hairline ring, no name or size; a click opens it full size in a new tab. A pulsing `bg-wash` box holds the space while it loads. Other files keep the name + size chip.
- **Clicking a sent picture zooms it in** over the page (`ImageViewer`): a black/80 blurred scrim, the picture scaling up from 92% to fit the screen, a round × top right. ×, Esc or a click outside closes it; it never opens a new tab.
- **Under your messages, on hover** (right-aligned, like the agent's row; only when the bubble itself, its pictures or that row are hovered, not the empty width beside it): the time sent ("2:14 PM" today, "Dec 16, 2:14 PM" before; the full date on hover, faint), and **Copy**. No editing: the agent and the sandbox can't go back to an earlier message. Hidden until the message is hovered or focused.
- **No loader on the new task page.** The task box shows at once (you can type straight away) and its menus fill in as the data arrives. There are no setup cards in its place.
- A reply's phase line says what's really happening: a chat's first message shows "Starting" / "Starting sandbox" / "Starting Claude Code"; a follow-up (the agent's already running in that chat) just says **Thinking** from the moment you press Send (never a "Starting" first), and "Connecting to the sandbox" only shows when it isn't connected.
- **Leaving a chat doesn't stop its reply.** Switching chat, task or browser tab keeps the reply streaming for 5 minutes; coming back shows it as it is now, never a loader again. A reply that finishes while you're away shows finished on return (written into the page's data when it ends), then the saved copy replaces it.
- **A reply has one loader** from Send to its first output: the time (counted from when you sent it, never restarting at 0s), the phase in shimmer, and two pulsing lines (`Skeleton` 75% / 50%). The same before the agent starts and after (then the phase is "Thinking"), so the switch doesn't show.
- **Streamed text is revealed smoothly**, as if typed: replies and thoughts grow at a steady pace (at least 60 characters a second, faster when behind, a lump caught up in about 0.2 s) instead of jumping by whatever the model sends. Text already there on load, text that came while the tab was hidden, or anything more than 600 characters behind shows at once; reduced motion shows it all straight away. Coming back to the tab shows the run as it is right away: the task refetches, the waiting updates fold in one go, and a connection that went quiet (no heartbeat for 20 s) is replaced immediately.
- An agent at work shows **three bouncing dots** (`components/ui/BouncingDots.tsx`), not a spinner.
- Loading placeholders are `Skeleton` (`components/ui/Skeleton.tsx`): lines in a clear gray, 14% of the text color (`color-mix`), pulsing. Never a dark block: the washes read as near black on dark surfaces.

**Settings pages**
- A page header's action ("New environment", a small primary button) sits on the right, level with the bottom of the title and description, like a section's actions. Each environment row shows its name, its repos, and on the right, faint, what else it has ("Scripts · 12 variables").
- The settings sidebar lists: General, Appearance, Environments, then Connections (Agents, Sandboxes, Integrations). Icons: Environments are layers (a stack of setup), Sandboxes a cube (the container), Agents a bot; Environments use layers everywhere (pickers, list rows, page headers). Environments, Agents and Sandboxes are also in the main sidebar, under New task (`/environments`, `/agents`, `/sandboxes`). Both use the same pages, and links stay on whichever side you came from (`useEnvironmentsBase`).
- Lists of things you open (environments, integrations) are one plain card (`cardClass`) with rows: an icon tile on `bg-wash`, a name and a line, the state, and a chevron.

**Form pages (an environment)**
- Built like the GitHub page: a "‹ Environments" back link, a header with an icon tile on `bg-wash`, then `SettingsSection`s, each with one `rowsClass` card. No trays or panels.
- Saved keys can be seen: a key's ⋯ menu has **Show key**, a dialog with each saved field under its label, in a monospace box on `bg-wash` with a copy button.
- Lists you add to (repos, variables) are compact rows (32px fields) on one card with no lines between them. Their actions sit by the section title (**Add …**, and **Raw Editor** for variables: secondary, small); a toolbar between title and card holds only view controls (Show, search, show-all); the rest is in a ⋯ menu per row. Every field on a form page is the small 32px size.
- No Saved machine section (snapshots of a set-up sandbox aren't built yet). Delete sits bottom left (red text on a soft red fill, a little stronger on hover, like every `danger-ghost` button) and Save bottom right, below the last card.
- An environment's **Repositories**: each row is the repo (a small field select, GitHub mark) and beside it a 176px **branch** select (mono, branch icon) listing the repo's real branches from GitHub, its default first and marked "default"; then × when there's more than one repo (red text on a soft red on hover). The default branch is stored as "use the default", so it follows the repo.
- An environment's **Scripts**: setup, then update, each marked "(optional)" in faint text. They run when a task's sandbox starts, after the repos and their .env files: the environment's first (in the repo, or the folder holding several), then for each repo its own at `./` and in its folders (A to Z), each inside that folder; bash with the variables set and `CI=1`, no input. The task shows "Running furlo/core's setup script" meanwhile. A failure stops the task with the exit code and the end of the output; a script still going after 20 min (setup) or 5 (update) is stopped with a note that servers don't belong there. A marker in the sandbox, named for the scripts and variables, skips them next time until one changes. A **For** select (a small field, 256px) picks whose scripts the two boxes edit, in plain words for anyone: **Whole environment** ("all repos"), then each repo ("whole repo") and its folders as `furlo › core` ("folder"), with "· has scripts" where they have some; **Add folder…** at its foot opens a small dialog (the repository, then the **Path** from its root, "apps/web"; empty for the whole repo). No `./` or path syntax in the UI. With one repo, its name stands for the environment's own. Empty boxes show an example (with several repos, a `cd` into each).
- A third box, **Start script** (2 rows, example `pnpm dev`), for dev servers: it may keep running. It runs in a terminal tab of its own each time the task's sandbox starts (new, restored or woken without its processes), after setup and update, and waits for dependencies still installing. Closing its tab leaves it closed until the sandbox starts again.
- When a sandbox is saved and replaced, its terminals come back in the new one with the same tabs: the old output above a dim "Your sandbox was saved and started again" line, in the same folder. The command that was running is run again if it's a server or watcher (dev, serve, start, preview, watch…), and otherwise typed at the prompt for you to press Enter (never auto-run when it could deploy, push, migrate or delete). The terminal panel also opens tabs for shells the sandbox has that it doesn't (start scripts, ones opened on another device).
- A terminal that isn't connected shows only a spinner in its middle: no bar, no text, no Reconnect button. It reconnects by itself (at once, then backing off to 10s), and right away when its tab is opened; a shell that exited is replaced by a new one.
- A sandbox Lunal saved and removed while idle (Modal, Beam, Northflank) comes back when the task is used, not only on a message: opening the file tree, git, a file, search, the desktop or a preview brings it back, showing their usual loading state meanwhile (core answers "waking" and they ask again every 3s). The terminal brings it back only if you clicked or typed on the page in the last 2 minutes, so a terminal left open doesn't keep waking it. Just opening a task or reading its chat never wakes anything.
- **Environment variables, built for hundreds:** one list of every variable, like Vercel. A toolbar: a **Show** select (a small 32px field, 208px: All variables, Shared, then every file `furlo/.env`, `furlo/core/.env`… with counts, mono for files; **New env file…** at its foot), a search by name and a show-all eye; **Raw Editor** and **Add variable** sit by the section title. Under it one card. Showing all, rows are grouped by place under 32px headings (globe for Shared with "· every repo", a file icon and the mono path for a file, its count, a **+** on the right to add there), with a hairline between groups; filtered, it's one plain group. Rows: NAME, the masked value, an eye, and a ⋯ menu (**Move to** each other place, then **Remove**). Empty: a 40px tile with `{}` (or a search glass) on `bg-wash`, "No variables yet" / "No matches" and a muted line. Shared variables are set on the whole sandbox; a file's are written at that path in its repo (owner-only, kept out of git). A file goes away with its last variable. **New env file** is a small dialog: the repository (a field-style select) and the path in it (`core/.env`), with Create.
- The **Raw Editor** edits what the Show chip shows: one place's `NAME=value` lines, or, for All, shared ones at the top and each file under a `# owner/name/core/.env` heading. A monospace area, a count under it, **Add from file** bottom left, **Update variables**. Comments, `export`, quotes and multi-line quoted values are read like dotenv.

**Tabs inside a settings page**
- A page with two kinds of thing gets a segmented toggle under its header (track style, `role="tablist"`), with the chosen tab kept in the URL (`?tab=…`). Content starts 24px below the toggle. For example, Sandboxes has Providers (the connectors) and Settings (running sandboxes, then when idle).
- Sandboxes › Settings › **Delete when unused** says what happens to the work. With R2 set up: files, changes and the agent's conversation are saved first and come back with the next message, and dependencies are installed again. Without it: unpushed changes are lost. A task coming back from a save shows the phase **Restoring your work** where a new one shows Cloning. **Pause when idle** says, with R2 set up, that on providers that can't pause the work is saved and the sandbox shut down instead, and the next message brings it back. No note about which connected providers can't pause.
- Settings → General → **New tasks** sets what tasks start with: Harness, Model, Effort, then **Sandbox** (the provider key) and **Machine size** (only the sizes that key's account can run; 1 CPU / 4 GB unless changed). The new task page starts with these. What you pick in the task box (harness, model, effort, sandbox, size) stays for that browser tab, across pages and reloads; a new tab starts from the settings again.
- The new task page's **Size** menu lists every size, each led by its short name (XS, S, M, L, XL: 11px semibold muted, in a fixed 20px column so the specs line up; also in Settings' Machine size), with no prices (providers' rates went stale and half had none). Sizes above the account's limit are locked with a chip: "Plan max …" where the provider's API tells us the limit (Daytona, Vercel, Unikraft, LangSmith, Instabox), "Not on your plan" for a size the provider lists as not allowed (Instabox's free plan allows only 4 CPU / 8 GB, so that one is picked), and "Over your account limit" once a provider has turned a size down for that key (it and bigger ones lock for 7 days, or until the key changes). Where the provider's template fixes the size, that one machine is first and checked, then the other sizes, disabled, each with a lock chip "<Provider>: needs a template at this size" (the menu is a little wider for it).
- A task row's options menu (sidebar) is Rename, Pin, Archive, a separator, then Delete (danger, disabled while the task runs).
- **Hovering a thread row** for a moment (450ms; not on touch screens, nor while its menu is open or it's being renamed) shows a card 8px to its right, level with it, in the popover look (`bg-surface`, 12px corners, `shadow-popover`, 12px padding, 224–288px): the title (13.5px medium, up to two lines) and a faint 12px line under it ("Updated 39m ago", "Working now" or "Last run failed"); then, below a hairline, only what tells threads apart, one line each with a 14px icon in `fg-subtle`: the environment (layers) or repo (GitHub), the work branch (mono), the sandbox provider (its logo), and each agent (its logo), the first with " · model" only when a model was picked (never "Default"). No folder paths. It replaces the native tooltip.
- **Thread rows are two lines**: the **title** (13.5px; a spinner before it while running) with the age (or options on hover) at the right of that line; right under it (no gap), the **environment** on the left (14px layers icon and name, 12.5px regular `fg-subtle` with no hover change, centered on the same 16px line as the logos, pulled 2px up under the 18px title line; a thread without one shows its repo with the GitHub mark) and, at the far right, the **sandbox provider's logo** (brand colors, else a cube; its name on hover), 10px gap, then the **agent's logo** in color. A thread whose chats use **two or more agents** shows each agent once as overlapping round tiles (18px, `bg-surface`, 12px logo, 6px overlap, a 1.5px sidebar-colored ring, the first on top); hovering names them. Sandbox and agent icons 14px, no names beside them. The tooltip lists the title, environment (or repo), agent · model, and sandbox provider.
- **Unsent draft**: what's typed on the new task page is kept in the browser (with its environment; not attached files) until it's sent, and comes back in the box. It isn't listed in the sidebar.
- **Branch under the chat box:** in the message box's dark tray (`bg-tray`, the composer's `tray` slot), under the box on the left, a quiet chip per repo (branch icon, mono 12.5px, the repo's short name first when there are several) shows the branch the sandbox is on. It opens a menu (searchable past 8): local branches, then ones only on GitHub ("on GitHub"; picking one checks it out as a local branch tracking it), then **New branch…** (from the current one). Switching or creating shows the new branch at once (optimistic) and goes back if git refuses. While the agent works it's plain faint text and can't change. It shows once the repo is cloned. The tray's right end holds the **access** chip (Full access…, moved out of the box's footer) then the **Usage** gauge (icon only, its card opening upward), which used to float beside the composer. The new task page matches: the **environment** chip sits above the box on the page itself (left, no dark tray behind it; a blurred `bg-background/40` backdrop behind just the chip so it reads over the dots or a picture); beside it, the same way, an **OS** chip (Tux, "Linux"; its menu rows each have their mark (Tux, Apple, Windows), with macOS and Windows disabled and a faint "Soon") — every sandbox runs Linux today; the tray under the box has the **branch** the task starts from on the left (mono, its repo's branches with "default" marked; the environment's unless another is picked, sent as the task's branch for its first repo), then access and Usage on the right (no Usage at the page's top right).
- **Where tasks work:** by default the agent works on each repo's **base branch itself** (cloned, no extra branch) and Push goes straight to it. An environment's **Branches** section (after Repositories) has one row, **Work on**, a small segmented control: **Base branch** (default) or **Own branch** (a branch per task off the base, named as below; merge with a PR); its description says what the choice means. Tasks without an environment work on the base branch.
- Settings → General → **Branches** (only used by environments set to Own branch): one row, **Branch prefix** (a 144px mono field, saved on blur or Enter), with a live example ("lunal/add-search-a1b2c3"). Work branches are the prefix, up to 40 characters of the task's first message as words, and six characters of the sandbox's id. "t3" and "t3/" both give "t3/…"; empty means no prefix.
- The composer's bottom row starts with a ghost **+** (`IconAdd`), styled like the footer chips: 28px, `rounded-lg`, `text-fg-muted`, `bg-wash` on hover or while open; everything on that row (+, chips, Send/Stop) is 28px tall. It opens a menu upward with one row, **Upload from device** (`IconUpload`), which picks any files. Pasting a picture (when the clipboard has no text) and dropping files also attach them; a drag over the box gives it the focus shadow. Picked files sit above the text: pictures as 56px rounded-[10px] thumbnails, other files as a `bg-wash` chip (icon tile, name in 13px 500, size in faint 11.5px); a round × shows on hover or focus. Sent files show under the user's bubble as the same chips. Limits: 10 files, 5 MB each, 10 MB together (a toast says which didn't fit).
- **A new chat tab is ready at once.** It opens empty (no placeholder text in the conversation), with the composer and its Harness / Model / Effort picks usable straight away. A prompt sent before the server has made the tab shows in the conversation at once, and goes once the tab is made.
- While the agent works, the task's composer still takes typing (placeholder "The agent is working. Send a message to steer it…"). The round button is Stop while the box is empty and Send once something's typed: a message sent then **steers** the run. There's no queue: the agent takes it in at its next step, and it stays one reply. An agent that can't steer (Gemini, Kimi…) has its turn stopped and starts the next one with the message at once, still the same reply; what the stopped turn left running shows as stopped. It shows as the user's bubble inside the reply, where the agent took it in: right-aligned, the user bubble's look a size down (14px/22px, `px-3.5 py-2`, `bg-brand/10`, brand hairline, `rounded-[14px] rounded-br-md`), its files above it as small thumbnails or chips. Until the agent has it, a faint 12px note sits under it: "Sending…" while it goes, "Goes to the agent once it starts" while the sandbox is still being readied, "Waiting for the agent to take it in" once it's there; one that never got in reads "Didn’t reach the agent". Messages that didn't reach the agent before the chat stopped go back in the box, with a toast. When the reply finishes and its work folds away, these bubbles stay out of the fold, above the answer.
- **Stop** acts at once: the reply ends and Send comes back before the server answers, and the server ends the run there and then (also while the sandbox is still being set up, when the agent then never starts).
- **Links to a server in the sandbox** (`http://localhost:4321`, `127.0.0.1`, `0.0.0.0`) open in the task's in-app browser, whether clicked in an agent reply or in a terminal: in a normal tab they'd point at your own machine. Terminal links underline on hover; any other link opens in a new tab.

**Integrations**
- The Integrations page is one card listing every integration as a row: a logo tile, the name and a line about it, a status chip (green "Connected", gray "Not connected"), and a chevron. The whole row links to the integration's own page (`/settings/integrations/<name>`).
- An integration's page starts with a "‹ Integrations" back link and a header (a 44px logo tile, the title, a line). Then come sections, each a titled card of rows. For GitHub: Your account (status chip, ⋯ menu with Disconnect), Connections (one row per app install with an "Active" chip and a link to manage it on GitHub, then an "Add an account or organization" row), and Repositories (a search field, then rows showing visibility, default branch, last push and a "Can push" / "Read only" chip, 20 at a time). "Show more" is plain muted text centered **below** the card, with no fill and not a row in it.
- Status chips: green with a check for good states, gray (`wash-strong`) for neutral ones, never the dark tray.

**Keys and usage** (Agents, Sandboxes)
- A connector not yet run against a real account shows a small gray **Beta** chip after its name (`wash-strong`, like the plan chip).
- A machine size with no list price shows no price, not $0.00.
- An agent key's **usage keeps itself current**: read when the key is added or replaced, again in the background whenever it's over 5 minutes old and the keys are listed, and the page picks new numbers up every minute and on coming back to the tab. No refresh button needed (the one in the row still forces it).
- A connector's keys sit in one hairline-edged box under its name, one key per row, with hairlines between rows (no wash behind the row). Each row shows: a status dot, the label, `••••hint`, and the plan as a small `wash-strong` chip ("Free plan"). On the right: "Usage as of 5m ago", a refresh button (checks the key and its usage), then the ⋯ menu.
- Usage limits are **one line per window** (`WindowRow` in `components/agents/AgentLimits.tsx`), stacked: the window's name (muted), a thin 4px bar, the percent (medium, right-aligned), then "Resets in 3h 12m" (faint; hidden on narrow screens). On the Agents page the lines sit under the key, indented to its name; the Usage hover card (a solid `bg-tray` panel: no translucency or backdrop blur, which flickers out as it fades in) uses the compact form (no reset column, the reset time on the name's hover). The percent and bar turn warning at 80% and danger at 95%.

**Segmented controls**
- The chosen option must stand out from the track in both modes. In light mode it is a white raised pill. In dark mode it is 16% foreground over the track, with a `border-strong` hairline, and never `--muted`, which matches the track and disappears.

**Pickers in the task box**
- The Harness (agent) and Sandbox pickers list **every** option with its logo. First comes "Connected" (your keys), then "Connect an agent" / "Connect a provider", where every other one is shown faded with a faint "Add key". Picking one of those opens its connect dialog instead of selecting it. Both lists have a search field on top (search icon, "Search harness…" / "Search sandbox…", a hairline under it, staying put while the list scrolls): it filters by name, keeps each group's heading over its matches, says "Nothing matches." when none do, and Enter picks the first match. Opening the list by click or the right arrow focuses it (not on touch); pointing at the row only opens the list.
- A key shows as just the agent's name. The key's label is added ("Claude Code · Work") only when that agent has two or more keys and the label isn't the agent's name again.
- The Harness / Model / Effort menu is 256px wide (values truncate past 144px), and its Harness list 288px, so key labels like "Claude Code · Work" fit.
- Its **Model** list (256px) is the key's own: read from the model provider when the key is added (named and ordered newest first from models.dev), then replaced by what the agent lists once it runs. While a key has only the agent's few built-in models, a faint, unpickable **More after its first task** row follows them.
- In a chat that has started, the Harness picker lists only the other keys (accounts) for the same agent, and only when there are two or more. While the agent works or the sandbox is starting (or the tab is still being made) the Harness row stays in the menu, grayed out, and its list doesn't open. Switching keeps the same chat going.

**Selecting text**
- Only content is selectable: chat, code, files, and what you type. Controls (buttons, radios, tabs, menu items, options, labels, summaries), both sidebars and the new task page are `select-none`, so a double-click on the background or a control highlights nothing. Text fields stay selectable.

**Account menu**
- Email, then Settings, Appearance ›, Support › (the support email and the X account, each opening outside the app), a hairline, Sign out.

**Avatars**
- The account avatar in the sidebar is a rounded square at **6px**, like the sidebar rows, not a circle.

**Scrolling**
- `overscroll-behavior: none` is on `html` and `body` only. **Never on `*`:** anything with `overflow: hidden` counts as a scroll box, so the wheel would stop over every clipped tile or button.
- Nested scrollers (menus, suggestion lists) may use `overscroll-contain`. Content that scrolls sideways (code, tables) must let a vertical wheel pass to the page.
- A scrolling chat fades out under the top header once it has scrolled.
- Your messages wrap long words and paths inside the bubble. A long paste (over 12 lines or 1,200 characters) folds to 18rem with a fade at the bottom and a small muted **Show more** / **Show less** under it. Notices (errors) wrap long paths too.
- Settings pages fade at the top and bottom edges (48px, into `--background`), each only while there's more to scroll that way. The fades are set in `AppShell`.

**Chat content**
- Tables in replies are as wide as their content (`width: fit-content`, up to 100%). Headers don't wrap, cells are at least 14ch, and the header corners are rounded.
- Code blocks, inline code and table headers sit on `--wash`.

**Plan (Self-host)**
- One plan, Self-host, paid once through Polar. Without it everything works (keys, environments, settings) except starting a task: Send on the new task page opens the plans overlay instead.
- The plan overlay: Dialog `width="sm"` (400px), "Get the Self-host plan", one card: its name and a pill on the right, the price at 26px semibold, a line, the perks (16px checks), and a full-width 36px button at the bottom.
  - **Self-host**: `--brand` at 5% with a 40% brand inset ring, a brand crown before the name, a "One-time" brand pill ("Current" once bought), the line "Get it at the launch price, before it goes up. Pay once, yours for good." with "launch price" in `--brand`, medium, the crossed-out price in `--fg-subtle`, the price, "once", and a success **N% off** pill; brand checks; the button filled `--brand` with dark text (#1a1a1a) and a crown: **Get Self-host**, which opens Polar's checkout in the same tab. Both prices are set in the admin dashboard.
- Back from checkout (`/tasks/new?checkout=success`), the page checks every 2s until the payment lands, then a success toast.
- Sidebar, without the plan: a **Get Self-host** button above the account row: 32px tall, rounded 6px like the sidebar rows, filled `--brand` with dark text (#1a1a1a) in both themes, a solid crown (14px) before the label, 12.5px medium, the crossed-out price at 55% then the price on the right; hover brightens it a little. It opens the plan dialog.
- Settings → **Plan** (key icon, after Appearance): the offer on a card when there's no plan; when there is, an **Active** success badge, the date it was bought, the perks, and **Receipts** (Polar's portal, new tab).

**Keyboard shortcuts** (`web/src/lib/shortcuts/`)
- **Web-app keys, not a desktop app's.** Defaults follow ChatGPT, Claude and T3 Chat (⌘⇧O new task, ⌘U attach, ⇧Esc message box, ⌘/ shortcuts), GitHub (`/`, `?`, G then C), and VS Code in the editor. Nothing the browser keeps (⌘T, ⌘W, ⌘N, Ctrl+Tab…). Research: `docs/research/web-keyboard-shortcuts.md`.
- **Each command lists the parts of the app its keys work in**: chat, editor, terminal, the rest of the app. The editor keeps its own keys (⌘K, ⌘/, ⌘⇧O, ⌥↑/↓) and the terminal its Ctrl keys; a key used in two parts that don't meet isn't a clash. Single keys and G sequences never fire while typing.
- Adding a command: an entry in `commands.ts` (label, group, keys, areas), and a `useCommands({ id: handler })` where it can run. Ids are stored with users' changes: don't rename one.
- **Settings → Keyboard shortcuts:** one line under the title ("Click a shortcut to change it."). Under it the area tabs (All, Across the app, Chat, Editor, Terminal: a small segmented control), then 24px below a toolbar of view controls only: a 32px search field (`fieldClass('sm')`, "Search by name or keys"), Show shared / Hide shared (ghost, with an area picked) and Reset all (secondary, once something changed). No matches: a card with a 40px search tile on `bg-wash`, "No matches" and a muted line. Rows are padded 16px like `SettingRow`; area badges are soft `bg-wash` chips (never the tray), and a changed shortcut gets a brand **Changed** chip (`bg-brand/10`, brand text). Sections by area (Across the app, Chat, Editor), each with a plain-words line; the Terminal filter lists only the keys that reach Lunal there. Each row: label with its area chips (Everywhere, Chat, Editor…) and a Changed chip right beside it on the same line, then below, when it works ("in a task · not while typing") in muted text, keycaps on the right. Click a keycap to record; a clash in the same area or a browser key asks first (Replace / Use anyway). Changes save to the account.
- On that page **shortcuts don't run**: held keys press their keycaps (darker, 1px down), and a whole shortcut lights its keycaps green for 1.2 s and scrolls its row into view.
- **Shortcuts beside controls are plain faint text** (`components/ui/Shortcut.tsx`: "⌘⇧O", 12px `fg-faint`, +0.02em), never keycaps: sidebar rows, the command palette's rows and footer hints, pickers, the permission card's Deny / Allow. Keycaps (`Kbd`) are only on the Keyboard shortcuts page, where they're clicked to change.
- **Command palette (⌘K)** (`components/layout/CommandPalette.tsx`): one box for commands, pages, environments and threads, at 18% down the screen over the scrim, in the app's menu look (no blue): a 640px `bg-surface` panel, 14px corners, `shadow-popover`; a borderless 48px field (15px) with a search icon and a hairline below; 36px rows, 8px corners, 13.5px medium, `bg-wash` when selected; section headings at 12px; ↑↓ / ↵ / Esc hints at the foot as plain faint text. **Every row has an icon** in a 24px tile (`fg-subtle`, `foreground` on the selected row; no tile behind it): each command its own (compose, search, file search, chat, terminal…), pages their sidebar/settings icon, environments layers, threads a chat bubble (a spinner instead while running). The icon wiggles when its row is hovered (the row carries `data-jiggicon-trigger`), not only the icon itself. Commands show their shortcut as plain faint text on the right; pages from settings say "Settings", environments list their repos, faint.
  - Empty: **Suggested** (New task, Search threads, Go to file, New chat, Keyboard shortcuts), **Latest threads** (5), **Recent searches** (5, with Clear), then **Commands**, **Pages**, **Environments**, scrolling.
  - Typed: matching commands, pages and environments (every word in the label, line, heading or keywords), then **Threads**: title matches at once from the loaded threads, then the server's, which also searches **what was said in them**. A thread row looks like the sidebar's (`components/layout/ThreadMeta.tsx` is shared): its title (a spinner before it while running) and age (an archive icon if archived), then the environment on the left and the sandbox and agent logos at the right; one found by a message adds a line under that, "You:" (`text-info`) or "Agent:" (`text-success`) and a snippet. Matched words are semibold. "Searching messages…" shows below while the server looks. Opening a message match goes to its chat, scrolls the message to the middle and marks the words in it (`::highlight(thread-search)`, `--warning` at 32%). Choosing **Search threads** narrows the open palette to threads. Clicking outside or Esc closes it.
  - Go to file and other pickers keep the compact quick-input look under the top bar.

**Sign-in page**
- Above the card, outside it and left-aligned with the card's edge: the logo (40px, rounded 10px, hairline border) with **Lunal** (22px semibold) to its right, sitting on the logo's bottom edge, and below them the tagline "Run your coding agents in the cloud." in `--fg-muted`. The card has no header of its own.
- No theme switch on this page: it follows the system or the saved choice.
- Top right: GitHub Sponsors, Discord and the GitHub repo as 32px icon links (16px glyph, `--fg-muted`, hover `--surface-hover` and `--foreground`), opening in a new tab.

**Phones and touch**
- Two queries, in `lib/media.ts`: **phone** is below Tailwind's `md` (768px), the one-column layout; **touch** is a screen with nothing to hover (`(hover: none) and (pointer: coarse)`), Tailwind's `touch:` variant. Use `useMediaQuery` only where the markup has to differ; otherwise breakpoints.
- `hover:` never applies on touch, so **anything shown only on hover also gets `touch:`** (a row's actions, a close button), or it can't be reached.
- On touch screens, fields are **16px** (below that iOS zooms into a focused field), and taps have no gray flash. Android's keyboard shrinks the page (`interactive-widget=resizes-content`), so the task box stays above it.
- **Menus** stay on screen: never wider than the window, 8px from its edges. On touch their rows are 40px (36px dense), a search field in a menu isn't focused on opening (that would bring up the keyboard over the list), and the keyboard opening doesn't close them (only a change of the window's width does). A side list (NestedMenu) with no room on either side opens over its menu, just under its row.
- **The shell on a phone:** the page fills the screen (no inset panel). Above most pages, a 48px bar holds only the menu button (36px), which opens the sidebar as a drawer from the left (288px, at most 85% of the width, over a scrim); a swipe left or a flick shuts it, as do Escape and any navigation. A task has a header of its own, so it carries the menu button there and the bar goes.
- **A task's header** takes two rows wherever it's under 640px wide (a phone, a tablet beside the sidebar, a window with the files sidebar open; measured, not a breakpoint). First: the menu button (phones), the title (14px medium) with its repo under it (12px `fg-subtle`), both truncated, then View PR (icon only below `sm`) and the files button (36px). Second: the view switch (chat, editor, browser, desktop), a hairline, then that view's tabs, which scroll sideways (labels truncate sooner below `md`: 112px for chats, 128px for files and pages). The selected tab is scrolled into sight when it changes (its start first, when it's wider than the row), on every screen size.
- Below `lg` the task's files sidebar is a **sheet from the right** over a scrim (a tap on the scrim shuts it): the whole screen on a phone, its own width (400px, or as dragged on a wide screen) with `shadow-popover` from `sm`. There it **doesn't reopen on the next visit** (it does on wide screens).
- Onboarding's step dots sit between Back and Continue on a phone, not centered on the card under the wider last button.
- **The task box on a phone:** its chips stay on one line: the sandbox chip shows only the provider and the agent chip only the model (the size and effort show from `sm` up). The tray under it is one line too: the branch truncates before the access chip and usage give way. The placeholder drops "Type / for commands, @ for files". The box sits 8px from the screen's edges (16px from `sm`).
- **The task box on touch:** Enter adds a line (a phone's keyboard has no Shift+Enter); the send button sends, and it and + are 32px. It isn't focused on arrival, which would bring up the keyboard.
- **Settings on a phone:** a row's text keeps at least 12rem beside its control (`rowClass` / `rowTextClass` in `SettingsFrame.tsx`); a control too wide for that wraps under the text, left-aligned, instead of squeezing it to a word a line (a text field then takes the row's full width, the theme's mode cards too). A page's or section's header action (New environment, Raw Editor) does the same under its title. Pages start 16px under the menu bar (12px for a form page with a back link) instead of 40px.
- **On touch, hover-only controls show all the time:** the actions on a Changes or Search row and its group's header, the explorer's tools, an attachment's ×, the time and copy under your own messages, a thread row's menu. A chat's or file's × still shows only on the open tab (tap a tab first). Keyboard hints (`Shortcut`, the Allow ↵ / Deny Esc keys, the palette's footer) hide, and the empty editor offers **Go to file** and **Search in files** buttons instead of its list of shortcuts.
- The new task page's **dot color** opens on a tap too (Safari doesn't focus a tapped button, so focus alone never opened it), and a tap elsewhere closes it.

---

## 1. The look in one paragraph

Calm, neutral and precise. Almost everything is grayscale: near-black ink on white cards that sit inside soft gray trays. Color is used only for meaning (status, accents, the one thing that needs you). Type is small (12.5–14px), set in Inter at weight 500 for anything that labels and 400 for body. Edges are **half-pixel hairlines** (`0.5px`, one device pixel on retina) drawn as **ring shadows** (`0 0 0 0.5px`), not CSS borders; never 1px or thicker. Corners are rounded and nest (outer radius = inner radius + padding), kept a little tight (see 2.4). Motion is constant but tiny: one soft "ease-out-expo" curve, 140–260ms, content that **blurs in**, highlights that **glide**, checks that **draw themselves**, numbers that **roll**. Every component has a matching dark theme.

---

## 2. Tokens

All components read a shared set of `--aui-*` variables, each with a fallback. This is the system to copy.

### 2.1 Color: light

| Token | Value | Use |
|---|---|---|
| `ink` | `#171717` | Titles, primary text, primary fill (checkbox, switch on, tooltip bg) |
| `text` | `#404040` (also `#262626` in menus) | Body text inside cards and menus |
| `muted` | `#737373` / `#8f8f8f` | Secondary text, icons, counts, hints |
| `placeholder` / faint | `#b5b5b5` (`#a3a3a3`, `#c4c4c4`) | Placeholders, separators' glyphs, disabled |
| `surface` | `#ffffff` | Cards, inputs, menus |
| `subtle` (tray) | `#f0f0f0` (`#f4f4f5`, `#f5f5f5`, `#fafafa`) | Trays behind cards, hover washes, chips, tracks |
| `border` | `#e5e5e5` / `#e6e6e8` / `#ececec` | Hairlines (as ring shadows) |
| `border-strong` | `#d4d4d8` → `#b4b4bb` on focus | Input hover / focus edge |
| `focus` | `rgba(0, 96, 226, 0.7)` | 2px focus outline, offset 2px |

### 2.2 Color: dark

| Token | Value |
|---|---|
| `ink` | `#ededed` |
| `text` | `#c8c8cc` / `#e4e4e7` |
| `muted` | `#8b8b92` / `#8f8f8f` |
| `placeholder` | `#5c5c63` |
| `surface` (card) | `#19191b` (raised controls `#232326`, hover `#2a2a2d`) |
| `subtle` (tray) | `#111113` / `#161618` |
| `border` | `#2a2a2e` or `rgba(255,255,255,0.08–0.1)` |
| `border-strong` | `#3a3a40` |
| `focus` | `rgba(77, 141, 255, 0.8)` |

Dark mode is switched by a `.dark` class or `[data-theme="dark"]` on an ancestor; every component redefines its local variables under `:where(.dark, [data-theme="dark"])`. In dark mode the "primary" button inverts to a light pill (`#f4f4f5 → #e4e4e7`) with near-black text.

### 2.3 Accents and status

| Role | Light | Dark |
|---|---|---|
| Blue accent (titles of feature cards, links, "done" in tips) | `#4fb0fe` | `#4fb0fe` |
| Info (badge) | fg `#2456d6` on `#eaf1ff` | |
| Success | fg `#1e8a4f` on `#e6f6ed`; dot `#5fc88a` | `#7dcf9f` |
| Warning | fg `#b25e00` on `#fff1e0`; amber `#e8b000`; alert orange `#e6730e` | `#f2a15c` |
| Danger | fg `#c4320a` on `#ffe9e6`/`#fdecea`; red `#f04438` | fg `#ff8a7a`, red `#ff6b5f` |
| Purple | fg `#8a35d6` on `#f4ebfd`; `#a651f0` | |
| Pink (likes) | `#ee3e9e` | |
| Star (rating) | `#f5b000` | |

Soft tones are always **tinted background + darker same-hue text**, never white text on saturated color. Danger hover washes use `color-mix(in srgb, red 8%, transparent)` (14% in dark).

### 2.4 Radius

Corners are kept a little tight. These are the ones the app uses (`web/src/index.css`):

| Token / use | Radius | Typical use |
|---|---|---|
| `radius-xs` | 4px | Tiny chips, color swatches |
| `radius-sm` | 5px | Small chips, inline code, menu rows |
| `radius-md` | 6px | Small buttons (xs), selects in a row |
| `radius-lg` | 8px | Inputs, small buttons (sm), theme tiles |
| button (md / lg) | 9px / 11px | Buttons |
| code block, table | 9px | Code blocks and tables in replies |
| `radius-xl` | 12px | Cards |
| `radius-2xl` / `3xl` | 16px / 18px | Trays around cards, dialogs, popovers, the task box |
| sidebar row | 6px | Sidebar nav, task and account rows, the sidebar's search field. Tighter than buttons on purpose: rows read as a list, not as buttons |
| pill | 999px | Badges, switches, progress bars |

Corners of 4px and under (tiny marks, progress ends) and fully round ones keep their size.

Rule: **nested corners stay concentric**. A tray with 4px padding gets the card's radius + 4. Sizes shift the radius too: small controls a step smaller, large ones a step bigger.

### 2.5 Shadows (edges are shadows, not borders)

Every edge is `--hairline: 0.5px`, used in each ring below and as the default border width (`border`, `border-b`… draw 0.5px). Don't use 1px or thicker edges; only the focus outline (2px) is thicker.

| Name | Value |
|---|---|
| Hairline | `0 0 0 0.5px var(--border)` (or `inset` for boxes like OTP/checkbox) |
| Control | `0 0 0 0.5px var(--border), 0 1px 2px rgba(0,0,0,0.04)` |
| Control hover | same with `border-strong` |
| Card | `0 0 0 0.5px var(--border), 0 1px 2px rgba(0,0,0,0.04)`; some cards use a real 0.5px border + `0 1px 2px rgba(0,0,0,0.06)` |
| Card hover | `0 0 0 0.5px border-strong, 0 2px 6px -1px rgba(0,0,0,0.08)` |
| Raised pill (segmented / toggle) | `0 0 0 0.5px rgba(0,0,0,.08), 0 1px 2px rgba(0,0,0,.08), 0 2px 8px -2px rgba(0,0,0,.06)` |
| Floating card (notification) | `0 1px 2px rgba(0,0,0,.03), 0 8px 24px rgba(0,0,0,.035)` |
| Popover / menu | `0 0 0 0.5px rgba(0,0,0,.06), 0 18px 40px -12px rgba(0,0,0,.18), 0 4px 12px -4px rgba(0,0,0,.06)` |
| Popover (dark) | `0 0 0 0.5px rgba(255,255,255,.06), 0 18px 40px -12px rgba(0,0,0,.6)` |
| Tooltip | `0 8px 20px -8px rgba(0,0,0,.32), 0 2px 6px -2px rgba(0,0,0,.12)` |
| Primary button | `0 0 0 0.5px #0d0d0d, 0 2px 4px rgba(0,0,0,.1)` + gradient edge (see Button) |

No backdrop blur anywhere. Dialog scrim is a light `rgba(0,0,0,0.18)`.

### 2.6 Typography

- **Font:** `"Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`, always with `-webkit-font-smoothing: antialiased`. Mono (code, tool names) uses the platform mono stack.
- **Weights:** 500 for titles, labels, buttons, badges (by far the most used); 400 body; 600 only for a few panel titles. No bold.
- **Scale:**

| Size / line | Use |
|---|---|
| 11px / 16px | Badges, kbd, tooltip shortcut |
| 12px / 16px | Menu section titles, "Optional", small badge |
| 12.5px / 16–18px | Hints, field messages, counts, code labels, tooltips, tool names |
| 13px / 20px | Labels, card descriptions, small buttons, card body |
| 13.5px / 20px | Body in popovers and fields, segmented control |
| 14px / 20px | Default button, card titles, panel headers |
| 15px / 22px | Large buttons, thread titles, profile name |
| 16px / 22px | Panel / checklist titles; inputs use 16px to stop iOS zoom |

- **Letter spacing:** `-0.01em` on titles, `0` elsewhere, `+0.02em` on kbd.
- **Numbers:** `font-variant-numeric: tabular-nums` wherever a number can change (counts, timers, pagination, badges) so rows never jitter.
- Long text: `overflow-wrap: anywhere`, `text-wrap: balance` on centered copy, single lines truncate with ellipsis and show the full text on hover (`title`).

### 2.7 Sizes and spacing

- **Control heights:** sm 32px, md 40px, lg 44–48px (inputs 36/40/44; buttons 32/40/48). Icon-only = square of the height.
- **Compact controls:** segmented / toggle 26 / 30 / 36px with 2/3/4px inner padding; badges 20/22px; kbd 18/22px; menu rows 34px (46px with a second line); tree rows 32px (40px on touch).
- **Icons:** 16px in text rows, 18px in default buttons, 14–15px in compact UI; stroke icons at 1.4–1.7 width, round caps and joins.
- **Spacing:** 4px rhythm with frequent half-steps (6, 10, 14). Card padding 16px; panel headers `11px 18px 10px` (slightly more on top to optically center); label-to-control gap 7px; hit areas extended with an invisible overlay (`inset: -6px`) on checkboxes and switches.

### 2.8 Motion

- **One curve:** `cubic-bezier(0.22, 1, 0.36, 1)` (fast start, long soft settle) for almost everything that moves. Plain `ease` for color and opacity fades.
- Others, rarely: `cubic-bezier(0.25, 1, 0.5, 1)` (button width morph), `cubic-bezier(0.34, 1.56, 0.64, 1)` (pop with overshoot), `cubic-bezier(0.85, 0, 0.15, 1)` (reaction icons).
- **Durations:** 120–160ms for hover and color, 200–260ms for enter animations and toggles, 320–480ms for layout (gliding pills, collapses, width morphs), 1.1s for progress fills, 1.4–1.6s for shimmer sweeps.
- **Signature animations** (all respect `prefers-reduced-motion`):
  - **Blur-in swap:** new content enters with `opacity 0, filter: blur(3px), translateY(25%)` → normal. Used for button labels, icons, status text, OTP digits.
  - **Menu / popover in:** `opacity 0, scale(0.96), translateY(-4px)` → normal, from the corner next to the trigger (`transform-origin` follows the side and alignment); flipped variant when it opens upward.
  - **Dialog in:** `opacity 0, translateY(8px), scale(0.97)` over 260ms; scrim fades from transparent. Phones get a bottom sheet instead.
  - **Gliding highlight:** one absolutely positioned pill or row highlight that moves between items (segmented control, toggle group, menus, select, time picker). The leading edge moves faster than the trailing one, so it stretches slightly in the direction of travel.
  - **Self-drawing strokes:** check marks and ticks use `stroke-dasharray: 1; stroke-dashoffset: 1 → 0` (with `pathLength="1"`).
  - **Shimmer text:** loading labels get a moving highlight clipped to the text (`background-clip: text`, a 300%-wide gradient whose position sweeps from 100% to 0%).
  - **Rolling digits:** numbers that change slide the old digit out and the new one in, per digit.
  - **Collapse:** rows fold away by animating `grid-template-rows: 1fr → 0fr` plus opacity (no height measuring).
  - **Error nudge:** a calm 3px horizontal shake (`-3px` at 30%, `+2px` at 65%) over 320ms.
  - **Live dot:** a ring that scales to 2.6× while fading from 0.5 opacity, looping, for "running".
  - **Press:** `scale(0.97)` on buttons, `scale(0.9)` on checkbox boxes while pressed.
  - **Width morph:** when a button's label changes, its width animates from the old to the new size over 480ms.

### 2.9 Focus and accessibility habits

- Focus ring: `outline: 2px solid var(--focus); outline-offset: 2px` on `:focus-visible` only (inset `-2px` inside scroll areas and full-width rows).
- Every interactive part is a real element (native checkbox, switch, dialog), with ARIA wired up, keyboard support (arrows, type-ahead, Escape) and screen-reader-only text where icons stand alone.
- High contrast mode: hairlines switch to `CanvasText`.
- Disabled = `opacity: 0.5–0.55` + `not-allowed` cursor; no separate gray palette.

---

## 3. Signature patterns

1. **Tray + card.** *(Not used in Lunal: see section 0; we use plain cards on the page.)* The most recognizable layout: a gray tray (`subtle`, padding 4–6px, radius `lg + 4/6`) holding a white card (radius `lg`, hairline ring). The panel's header (title, count, period) sits **in the tray above the card**, not in the card. Feature cards color that header title with the blue accent, or orange for "needs you" and green once it's resolved.
2. **Rings, not borders.** Hairlines are `box-shadow: 0 0 0 0.5px` (`var(--hairline)`); hover strengthens the ring color instead of changing the background; focus-within uses an even stronger ring (inputs).
3. **Dark primary with depth.** The primary button isn't flat black: a vertical gradient `#323137 → #201e25`, a gradient edge `#4b4951 → #31303a → #18171b` drawn as a `border-box` background behind a transparent 0.5px border, a dark outer ring and a small drop shadow. Hover lifts both stops a little.
4. **Quiet secondary.** White surface, 1px hairline, `0 1px 2px rgba(0,0,0,0.06)`; hover goes to `#fafafa`. Ghost = muted text, `#f0f0f0` wash on hover.
5. **Soft status.** Status is a tinted pill with a dot or icon, or colored header text; red is reserved for errors and destructive actions.
6. **Morph instead of swap.** States change in place: copy turns into a check, a spinner into a tick, a card into a resolved one-line row, a button's width glides to its new label.
7. **Calm agent UI.** Agent states use small spinners (eight-ray "thinking" spinner, arc spinner), shimmer labels that rotate through phases, live timers in tabular numbers, and approvals that collapse once answered, with undo.
8. **Scrollers with fades.** Horizontal lists mask their ends with a gradient (`mask-image: linear-gradient(to right, transparent, #000 Npx, ...)`); custom scrollbars are 6px, 8px on hover, and only show while scrolling or hovered.

---

## 4. Starter tokens

*Historical: the starting point. The live values are in `web/src/index.css` (radii in 2.4, themes in `web/src/lib/colorTheme.ts`).*

A token block in this style, written for our Tailwind setup (`web/src/index.css` already maps `--color-*` to CSS variables). Adjust names to match ours.

```css
:root {
  --font-sans: "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;

  --ink: #171717;
  --text: #404040;
  --muted: #737373;
  --faint: #b5b5b5;
  --surface: #ffffff;
  --tray: #f0f0f0;
  --wash: #f4f4f5;          /* hover rows */
  --line: #e6e6e8;
  --line-strong: #d4d4d8;
  --line-focus: #b4b4bb;
  --focus: rgba(0, 96, 226, 0.7);

  --accent: #4fb0fe;
  --success: #1e8a4f;  --success-soft: #e6f6ed;
  --warning: #b25e00;  --warning-soft: #fff1e0;
  --danger: #c4320a;   --danger-soft: #fdecea;
  --info: #2456d6;     --info-soft: #eaf1ff;

  --radius-sm: 7px;
  --radius: 10px;
  --radius-lg: 16px;

  --shadow-control: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-card: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-pill: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.08), 0 2px 8px -2px rgba(0, 0, 0, 0.06);
  --shadow-popover: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 18px 40px -12px rgba(0, 0, 0, 0.18), 0 4px 12px -4px rgba(0, 0, 0, 0.06);

  --ease: cubic-bezier(0.22, 1, 0.36, 1);
}

.dark {
  --ink: #ededed;
  --text: #c8c8cc;
  --muted: #8b8b92;
  --faint: #5c5c63;
  --surface: #19191b;
  --tray: #111113;
  --wash: #26262a;
  --line: #2a2a2e;
  --line-strong: #3a3a40;
  --line-focus: #4e4e55;
  --focus: rgba(77, 141, 255, 0.8);
  --danger: #ff8a7a;
  --shadow-control: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.4);
  --shadow-card: 0 0 0 0.5px var(--line);
  --shadow-popover: 0 0 0 0.5px rgba(255, 255, 255, 0.06), 0 18px 40px -12px rgba(0, 0, 0, 0.6);
}

/* Shared motion */
@keyframes blur-in { from { opacity: 0; filter: blur(3px); transform: translateY(25%); } }
@keyframes menu-in { from { opacity: 0; transform: scale(0.96) translateY(-4px); } }
@keyframes dialog-in { from { opacity: 0; transform: translateY(8px) scale(0.97); } }
@keyframes nudge { 30% { transform: translateX(-3px); } 65% { transform: translateX(2px); } }
@keyframes live { 0% { transform: scale(1); opacity: 0.5; } 70%, 100% { transform: scale(2.6); opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; transition-duration: 1ms !important; }
}
```

### Checklist when building a component in this style
- Grayscale first; add color only for meaning.
- Hairlines as `box-shadow: 0 0 0 0.5px` (`--hairline`), stronger ring on hover and focus-within.
- Inter, weight 500 for labels, 13–14px, tabular numbers on anything that changes.
- Concentric radii. In Lunal: plain cards on the page with the title above them, no trays (section 0).
- Washes (`--wash`), not near-black fills, for soft backgrounds; brand color for what's chosen.
- Nothing changes size on hover or select (no weight changes on active rows).
- One easing curve; 140–260ms; blur-in for swaps, a gliding highlight for selection, self-drawing checks.
- Focus-visible 2px blue outline with 2px offset; real elements and keyboard support.
- A dark variant for every color.

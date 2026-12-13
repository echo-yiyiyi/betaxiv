# betaXiv

A self-hosted arXiv paper reader: the PDF on the left, an AI assistant on the right. Its interaction design is inspired by [alphaXiv](https://www.alphaxiv.org).
The AI is your own local [Claude Code](https://claude.com/claude-code) CLI. betaXiv needs no API key, has no account system, and keeps everything on your computer.

## Requirements

- Python 3.9 or newer (standard library only, nothing to `pip install`)
- Claude Code installed and signed in. Check with `claude --version`.
- A modern browser. PDF.js, marked and KaTeX load from a CDN, so the first page load needs internet.
- Optional: Google Chrome, Chromium, Edge or Brave, only for saving web pages (see below). The live Web view itself needs no Chrome.

## Quick start

```bash
git clone <this repo> betaxiv
cd betaxiv
python3 server.py
```

Open <http://localhost:8787>.

On the first run it pulls a starter set of papers from arXiv (the OLMo papers) so the feed is not empty. Use another port with `python3 server.py --port 9000`. betaXiv also uses the next port (8788, or 9001 in that example) to show saved web pages live.

If chat answers fail with an auth error, run `claude auth login` once and try again.

### Keep it running

`python3 server.py` stops when you close its terminal. To keep betaXiv running in the background, use `betaxiv.sh`, which runs it in a [tmux](https://github.com/tmux/tmux) session (`brew install tmux`) and restarts it if it ever exits:

```bash
./betaxiv.sh start     # start in the background
./betaxiv.sh stop      # stop
./betaxiv.sh restart   # e.g. after git pull
./betaxiv.sh status
./betaxiv.sh logs      # recent server output
./betaxiv.sh open      # start if needed, then open the browser
```

**Desktop app (macOS).** Run `./betaxiv.sh app` once. It builds **betaXiv.app** in `~/Applications`, puts a shortcut on your Desktop, and you can drag it to the Dock. The app is one panel for the server; betaXiv itself stays in your browser:
- The server's state (running, stopped, or out of reach) and version, with **Start**, **Restart**, **Stop** and its log.
- **Read papers** opens `http://localhost:8787` in your browser.
- Your phone's pairing QR code (see *On your phone*).
- Closing the panel leaves the server as it is.

It is built with the Swift compiler from the Xcode Command Line Tools (`xcode-select --install`); without it you get a simpler dialog version. The first time, macOS may ask to let betaXiv access the folder this repository is in: allow it, since the app runs `betaxiv.sh` there.
The app has this folder's path built in, so run `./betaxiv.sh app` again if you move the folder.

Without building the app, you can also double-click **Start betaXiv.command** in Finder (it starts the server and opens the browser) and **Stop betaXiv.command** to stop it. Closing the Terminal window it opens does not stop the server. After a reboot, double-click Start again, or add it to *System Settings → General → Login Items* to start betaXiv every time you log in.

## Using it

### Find and add papers
- **Search box**: type keywords, or paste an arXiv ID or URL (`2402.00838`, `https://arxiv.org/abs/2402.00838`) to open that paper directly.
  - Matching is forgiving. Words can come in any order and punctuation does not matter, so `minimax m4` finds *MiniMax-M4: …*. A word may be the start of a longer one, a long title word may have one typo, and words like *technical report* or *paper* may be missing from the title.
  - Your own papers come first, best title match on top. Under them, **From arXiv** lists arXiv papers whose titles match, so you can find a paper you do not have yet by its title. It looks this up when you pause typing, or at once when you press Enter. Click one to open and sync it.
- **Web pages**: paste any other URL (a blog post, a project page with no paper) and press Enter. See [Save a web page](#save-a-web-page).
- **Sync** (top bar): fetch papers from arXiv by ID, URL or search query.
- **Explore**:
  - *For You*: ranked from what you save, read and like.
  - *Hot*, *New*, *Most viewed*.
  - "Show fewer papers like this" teaches For You what to skip.

### Browser extension
The betaXiv extension does two things. It lets you highlight, take notes and translate on any web page, and it opens the arXiv paper you are looking at in betaXiv with one click. It works in Chrome, Edge, Brave and Arc.

To install it:
1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder in this repo.

How to use it:
- **On an arXiv abstract page**:
  - A **betaXiv** box at the top of the right-hand column: **Open in betaXiv** (or **Continue p.N** where you left off), and **Bookmark**, which adds the paper to your library and opens a folder list (tick folders, or type a new one).
  - Pages without that column get a floating **Open in betaXiv** button instead.
- **Toolbar icon**:
  - On an arXiv or alphaXiv paper page (abstract, PDF or HTML), it opens that paper.
  - On any other page, it opens betaXiv and asks whether to save that page.
- **Right-click an arXiv link** → *Open in betaXiv*.
- **If betaXiv is not running**, a page tells you how to start it, then continues to the paper once it is up.
- **Highlights and notes on any web page**:
  - Select text and a small bar appears with four colours, *Note*, *Translate* and *Explain*.
  - *Translate* works as in the reader: it saves only the translation, as the note of a yellow highlight, translated in the sense of its sentence.
  - *Explain* opens the betaXiv side panel next to the page, with a short explanation of the selection as it is used there. You can also right-click a selection → *Explain with betaXiv*.
    - The answer streams in, written in the *Translate* language, with the whole page as context.
    - Ask follow-up questions about the page in the box at the bottom. Each page has its own conversation; *New* starts over.
    - *Save as note* keeps an answer as the note of a yellow highlight on the selected text.
    - It uses Haiku (set `BETAXIV_EXPLAIN_MODEL` to change it). The first words arrive in about 2 seconds.
  - Notes stay hidden. A highlight with a note has a dotted underline; click it to show the note just above it and a bar to recolour, edit or delete.
  - When you come back to the page, your highlights are there again. Each one is found by its text and a few words around it, so they survive layout changes and pages that load their content with scripts.
  - The toolbar icon shows how many notes the page has.
  - They are kept by your local betaXiv in `data/webnotes/`, one file per page. betaXiv has to be running.
- **Options** (right-click the toolbar icon → *Options*):
  - The port, if you do not use 8787.
  - *Open arXiv abstract pages in betaXiv automatically*.
  - Whether the highlight bar appears when you select text, and the language *Translate* uses (Chinese by default).

The extension only talks to betaXiv on `localhost`. It sends nothing anywhere else. To show the highlight bar on every site it asks to read and change web pages. It stores nothing in the page, and pages cannot read your notes.

betaXiv accepts requests from the extension only for notes, translation and the side panel, and only from its own ID. That ID is fixed by the `key` in `extension/manifest.json`. A build with another ID, for example from a store, can be allowed with `BETAXIV_EXTENSION_IDS=<id>`. If you had loaded the extension before, click its reload button in `chrome://extensions`.

### Upload your own PDF
A book, a draft, a paper behind a paywall: click **Upload PDF** in the top bar (or in the left sidebar), or drop PDF files anywhere on the page. It opens like any arXiv paper, so you can read it, highlight, leave notes, skim and chat with it, with citations to its pages.
- The file stays on your computer, in `data/papers/ax-…/`. Uploading the same file again opens the existing copy instead of making a duplicate.
- The title and authors come from the file name when it looks like `Title -- Author -- …` (common for books), otherwise from the PDF's own metadata (read with `pdfinfo` if Poppler is installed), otherwise from the file name.
- Scanned PDFs need a text layer (OCR) for selection, notes and chat to work; most scanned books from libraries and archives already have one.

### Save a web page
Some write-ups are only a blog post or a project page, with no arXiv paper. Paste its URL into the search box and press Enter. It takes about 10 to 25 seconds, then opens like a paper with an **Abstract | Web | PDF** switch.
- **Web** (the default) is the real site, live: its own scripts, animations and buttons run, and it scrolls on the left as it does in your browser.
  - Select text to ask, quote, comment or highlight, the same as in a PDF.
  - Highlights are drawn on the page; click one to change or delete it.
  - Citation chips in answers scroll the page to the quoted sentence.
- **PDF** is a copy betaXiv saved with a local headless Chrome (a throwaway profile that never touches your own browser). It scrolls the whole page first so lazy images and scroll-reveal sections load, and prints it with on-screen styles. Chat, skim and the AI overview read this copy, so they work like any paper.
- **Original page ↗** links back to the site. Saving the same URL again refreshes the copy.
- The live page is served from the next local port (8788 by default), a separate origin, so its scripts cannot read betaXiv or call its API. Offline, the Web view falls back to a static copy saved alongside the PDF (no scripts).
- Pages that need a login show what a signed-out visitor sees. Sites that forbid being embedded will not show in the Web view; use **PDF** or **Original page ↗**.

### Read a paper
Click a paper to open the reader.
- **⌘F / Ctrl+F** in the PDF finds text across the whole paper: ↵ / ⇧↵ step through the matches, Esc closes.
- **Abstract / Paper** switch (**Abstract / Web / PDF** for saved web pages):
  - The Abstract view shows the AI overview (a blog-style write-up with figures and formulas), the table of contents and similar papers.
  - The Paper view is the PDF.
- In the PDF:
  - Links and references are clickable. After a jump, "↩ Back" returns you to where you were.
  - Page arrows, zoom and fit-to-width are in the toolbar.
  - Zoom with **⌘ + scroll** (Ctrl + scroll on Windows/Linux) or a trackpad pinch. It zooms around the cursor, from 50% to 400%; click the percentage to go back to fit-width.
  - Selecting to the end of a line is forgiving: drag anywhere past the last word and the selection ends right after its last letter, instead of jumping lines ahead.
  - The **two-page** button in the toolbar shows pages side by side, like an open book; ‹ › then step a whole spread. Your choice is remembered.
- **Select text** to get a popover:
  - *Ask* about the passage.
  - *Explain*, *Comment* or *Copy* it.
  - *Translate* saves just the translation as the note of a new yellow highlight, e.g. select *columnist* and the note reads 专栏作家. A single word is translated in its sense in the surrounding text. The selected word is sent with its sentence and the model first paraphrases it in English, then translates that meaning. It uses Haiku (set `BETAXIV_TRANSLATE_MODEL` to change it) and takes about 3 seconds. The target language is Chinese; set `localStorage.translateLang` in the browser console to change it.
  - Save it as a highlight in one of four colors.
  - *✎ Note* opens a note box right under the passage (⌘↵ to save, Esc to cancel). Notes stay out of the way: a highlight with a note gets a dotted underline, and clicking the highlight shows the note as a card just above it, so the line you selected stays visible (click elsewhere to hide it again; click the card to edit it). This works in the PDF and in the Web view. All notes are also listed in the Notes panel.
- **Click a highlight** to change its color, add a note, ask about it, or delete it.
- The **right-hand rail** opens these panels:

  | Panel | What it does |
  |---|---|
  | Chat | Ask questions about the paper. |
  | Skim | A quick list of the paper's key points, each linked to its place in the PDF. |
  | Info | Metadata, BibTeX, links found in the PDF. |
  | Notes | Your highlights and free-form notes. They save automatically and export as Markdown. |
  | Comments | Threaded comments, stored locally. |

### Chat
- Every answer cites the sentences it relies on.
  - A citation chip shows the start of the quoted text. Hover to see the page and the full quote; click to jump there and highlight it.
  - betaXiv checks each quote against the PDF: a plain chip was found, a dashed one was not.
- The model menu names the models themselves (e.g. *Claude Fable 5.2*), as your Claude Code install reports them:

  | Choice | Model | Use it for |
  |---|---|---|
  | First | Your Claude Code default model (or `CLAUDE_MODEL`, if set) | Harder questions |
  | Second | Latest Sonnet | Quick lookups |

- The copy icon on an answer copies it as Markdown. Citations become plain text, e.g. `(p. 7: “…”)` and `§3.2`.
- Type **@** to bring up to four other papers from your library into the conversation, for example to compare them.
- Follow-up questions keep context: each paper's chat resumes the same Claude Code session.
- **New chat** (in the chat's ⋮ menu) starts over and keeps the earlier conversation in **History** (same menu, or *Earlier chats* under an empty chat). Open one to read or continue it; × deletes it. On the phone, the same two buttons sit above the chat.
- **Stop**: while an answer is coming, the send button turns into a stop button (or press Esc). It ends Claude Code and keeps what had arrived, marked *Stopped*.
- **Edit**: hover over one of your questions and click **Edit** to change it and ask again. That question and everything after it are replaced. The new answer still knows the conversation before it.

### Your library
**Bookmarks** (top bar) lists everything you saved.
- Folders and reading statuses (*To read*, *Reading*, *Read*) are in the sidebar.
- Library views sort by *Recently added*, *Newest*, *Title* or *Last opened*.
- **Bookmark** a paper from the reader toolbar or with ☆ Save on a card. The folder picker opens right away, so you can file it and set its reading status in one step. Click ★ Saved on a card to remove the bookmark.
- 📁 on a card opens the same picker later. Ticking a folder for a paper you have not bookmarked bookmarks it too.
- **＋ New folder** in the sidebar or in the picker creates a folder by name, inline.

### On your phone
betaXiv has a phone app: a web app you add to the iPhone (or Android) home screen.
- **What it has:** Explore (For You, Hot, New), Library (folders and statuses), Search (your library and arXiv titles), and each paper's Abstract, PDF, Overview, Chat and Notes.
- **Reading:** in the PDF, tap a word to select it (drag the handles, or long-press and drag, to select more; a magnifier shows where you are). Then highlight it (4 colours), add a note, translate it, have it explained, or ask about it. Tap a highlight to edit its note. Pinch or use − / + to zoom.
- **Sync:** the phone reads from and writes to the betaXiv server on your Mac, so it uses the same library, highlights, notes and chats. Nothing is copied, so nothing gets out of sync. Your Mac must be on and awake, with betaXiv running. While the Mac is on its charger, betaXiv keeps it from going to sleep (closing the lid still puts it to sleep; set `BETAXIV_AWAKE=0` to turn this off).

To set it up, use [Tailscale](https://tailscale.com) (free for personal use). It makes a private network between your own devices, so the phone reaches the Mac from anywhere and nobody else can.
1. Install Tailscale on the Mac and on the phone, and sign in to the same account on both.
2. In betaXiv on the Mac, click **Phone** in the top bar, then **Share**. This runs `tailscale serve --bg 8787`. The first time, Tailscale may ask you to turn on HTTPS for your tailnet: follow the link it shows, then click Share again.
3. Scan the QR code with the phone's camera. In Safari, tap Share → **Add to Home Screen**.

**If the Mac app cannot sign in** (Sign in does nothing, often on a Mac managed by a school or company, where Tailscale's VPN extension is not allowed), run Tailscale's open-source daemon as yourself in userspace mode instead. It needs no extension and no admin rights, and `./betaxiv.sh start` keeps it running from then on:

```bash
brew install tailscale
D="$HOME/Library/Application Support/betaxiv-tailscale"; mkdir -p "$D"
tmux new -d -s bx-ts "tailscaled --tun=userspace-networking --socket='$D/tailscaled.sock' --statedir='$D'"
/opt/homebrew/bin/tailscale --socket="$D/tailscaled.sock" up   # open the link it prints to sign in
```

betaXiv finds this daemon by itself; then use **Phone → Share** as above.

Starting betaXiv (`./betaxiv.sh start` or betaXiv.app) also starts phone access again if you share it. betaXiv.app has a **Phone…** button that shows the QR code in a window of its own (`./betaxiv.sh phone` does the same from a terminal).

The QR code holds a pairing key. A device without it gets nothing, even inside your tailnet. **Unpair all phones** makes a new key; **Stop sharing** turns `tailscale serve` off.

### Run it on another machine
betaXiv can run on an always-on machine (a Linux workstation, say) so your phone works while your laptop is closed. The laptop then only opens it, through an SSH tunnel, and the browser extension and betaXiv.app work as before.
1. On the machine: `git clone` this repository into `~/betaxiv`, copy your `data/` folder over (`rsync -a data/ <host>:betaxiv/data/`), and give it a long-lived Claude sign-in: `./betaxiv.sh claude-signin` there (or `./betaxiv.sh server-signin` from the laptop, once step 5 is done). It runs `claude setup-token`, asks you to paste the token it prints, keeps it in `~/.config/betaxiv/claude_token` (readable only by you) and restarts betaXiv with it. An ordinary `claude` login expires after a while, and then the AI features stop.
2. If other people log in to that machine, run `touch ~/betaxiv/data/shared_host` there. betaXiv then lets you in only through a socket that only your account can open (your tunnel uses it); its port asks for the pairing key, like a phone.
3. Start it: `./betaxiv.sh start`. To start it again after a reboot, add `@reboot cd $HOME/betaxiv && ./betaxiv.sh start` to `crontab -e`.
4. For the phone, set up Tailscale there as in *On your phone* (on Linux without root: the static `tailscale` and `tailscaled` from pkgs.tailscale.com in `~/.local/bin`, state in `~/.local/share/betaxiv-tailscale`).
5. On the laptop, create `remote.conf` next to `betaxiv.sh`:

   ```bash
   BETAXIV_REMOTE=my-workstation   # the ssh host (from ~/.ssh/config)
   BETAXIV_REMOTE_TS=betaxiv       # its Tailscale name: used when ssh cannot reach it directly (off campus, no VPN)
   ```

   betaXiv.app then becomes the laptop's panel for that server: it shows whether the server is running and which version, **Read papers** opens the reading page here, the phone's QR code is right there, and you can start, restart, update (pull the latest version), stop or read the log of the server. From a terminal: `./betaxiv.sh start` opens the tunnel, and `./betaxiv.sh server-status`, `server-start`, `server-restart`, `server-update`, `server-logs` and `server-stop` act on the server. Your `data/` folder on the laptop is then used only offline (see *Offline*).

### Offline
On a Mac set up as in *Run it on another machine*, betaXiv also works with no network (on a plane, say). Switch on **Local mode** in betaXiv.app (or `./betaxiv.sh local-on`): betaXiv then runs on the Mac, at the same address, with a local model loaded, and the top bar shows **Offline**. Switch it off (`./betaxiv.sh local-off`) to go back to the server; the model stops with it. It is off by default. To have the Mac switch by itself whenever it can't reach the server for about 20 seconds, set `BETAXIV_OFFLINE_FALLBACK=1`.

To take papers with you, click ✈ (**Available offline**) in a paper's toolbar while online; the library marks them *✈ Offline*. While connected, the Mac copies them every 10 minutes, with their highlights, notes, Overview and chat, and once more when you switch local mode on. Local mode then shows your folders as they are, with only these papers in them. Click ✈ again to stop: the Mac's copy goes at the next sync.

In local mode you read those papers and PDFs from the Mac (**Upload PDF**), and Claude Code runs as usual but with a model on the Mac in place of Claude: [MiniCPM5-15B-A2.5B](https://huggingface.co/openbmb/MiniCPM5-15B-A2.5B) from OpenBMB (a mixture-of-experts model, 4-bit [GGUF](https://huggingface.co/openbmb/MiniCPM5-15B-A2.5B-GGUF), about 10 GB of memory), served by [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, which speaks the same API. So chat, Explain, Overview and Translate all work, and chat reads the paper with the same tools; answers are weaker than Claude's. The model menu shows *MiniCPM5 15B · on this Mac*. To use another model, set `BETAXIV_LOCAL_MODEL` to its `.gguf` file (it must support tool calls). What you do in local mode goes to your library on the server when you switch it off (and these papers stay available offline): new PDFs, highlights and translations, notes, chats, bookmarks, status, folders, tags and where you stopped reading. If the Mac has no network then, it syncs by itself once it reaches the server again (every 10 minutes while connected; `data/sync.log` says what was sent and copied). Only changes are sent, so nothing done on the server meanwhile is undone; if a paper's notes, or one of its chats, changed in both places, both versions are kept. To sync by hand: `python3 server.py --sync`.

Set it up once, while online:

```bash
./betaxiv.sh offline-setup
```

It installs llama.cpp with Homebrew, downloads the model (9.1 GB, into `~/Library/Application Support/betaxiv/models`), and keeps a copy of the libraries the reading page uses (PDF.js, marked, KaTeX). On an M4 Pro the model reads about 1,000 tokens a second and writes about 100: a sentence translates in about 2 seconds, and a question that reads the paper takes under a minute. (When the Mac switched by itself, the model starts with the first request and stops after 10 minutes unused.) Set `BETAXIV_LOCAL_MODEL` to use another GGUF model.

### Import a library
Click **Bookmarks** in the top bar, then **⤓ Import library** at the bottom of the left sidebar (under the folder list). This opens the import dialog.

**From alphaXiv** (with folders, reading shelves and your private PDF uploads):
1. In the import dialog, drag the teal **⤓ Send to betaXiv** button to your browser's bookmarks bar. Show the bar with ⌘⇧B (Chrome/Edge) or View → Show Favorites Bar (Safari). The button only works as a bookmark; clicking it inside betaXiv does nothing.
2. Keep betaXiv running.
3. Open *My Library* on alphaxiv.org while signed in.
4. Click the bookmark. It reads every folder (a few seconds each), then opens betaXiv and imports everything.

How the import maps your alphaXiv library:
- Folder names are kept.
- *Want to read / Reading / Completed* become reading statuses.
- PDFs you uploaded privately are copied into `data/` on this computer.

The bookmarklet runs only in your own browser. It sends data only to `localhost:8787` and never touches your alphaXiv login.

**From a file or pasted text**:
- Accepted formats: JSON, BibTeX, CSV, a saved HTML page, or plain text.
- In plain text, a line `# Folder name` starts a folder.
- Every arXiv ID or URL under that line goes into the folder:

```text
# Pretraining
https://arxiv.org/abs/2501.00656
2402.00838

# MoE
2409.02060
```

## Configuration

| Environment variable | Default | Meaning |
|---|---|---|
| `CLAUDE_MODEL` | Claude Code's default | The first model in the chat's model menu, e.g. `opus` or a full model ID |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code executable |
| `CHROME_BIN` | auto-detected | Chrome, Chromium or Edge used to save web pages |

```bash
CLAUDE_MODEL=opus python3 server.py --port 8787
```

## Where your data lives

Everything is under `./data/`, which git ignores:
- `papers.json` holds the library, folders, statuses, likes and views.
- `papers/<id>/` holds each paper's PDF, chat history, AI overview, skim, highlights and notes.

To back up, copy the folder. To start over, delete it.

The server listens on `127.0.0.1` only, so it is not reachable from other machines unless you share it with your own phone through Tailscale (see *On your phone*); a shared device must also present the pairing key, kept in `data/mobile_token`. It also refuses API writes sent from any other origin, so a web page you open (in the Web view or in your browser) cannot change your library.

## How retrieval and citations work

betaXiv has no vector database and no embeddings. Each paper gets a folder of plain files. Claude Code searches those files itself with `Grep` and `Read`, the way you would in a terminal. Every quote it returns is then checked against the PDF in the browser.

```text
data/papers/<id>/
  paper.pdf            the paper (from arXiv, a private upload, or a saved web page)
  page.html            saved web pages only: static copy, used when the live site is unreachable
  paper.txt            full text, split by "=== Page N ===" markers that match the viewer's pages
  paper_structure.md   LaTeX source as readable text, with official section/figure/table numbers
  structure.json       outline for the UI: [{kind, num, title | caption, level}]
  meta.json            title, authors, abstract
  eprint.bin           arXiv source bundle, kept compressed and never extracted
```

### 1. Page text (`paper.txt`)
The browser already parses the PDF with PDF.js to display it. The first time the AI needs the paper, the browser takes the text of each page and uploads it (`POST /api/paper/<id>/text`). PDF.js returns text in small runs; runs are joined by their positions on the page (a space only where there is a visible gap, a newline when the baseline changes), so words split by kerning like `O pen` come out as `Open`.

Because this is the same text layer the viewer shows, "page 7" in an answer is exactly page 7 on screen. Private uploads and saved web pages go through the same path.

### 2. LaTeX structure (`texsrc.py`)
For arXiv papers the server downloads the author's source from `arxiv.org/e-print/<id>` once.

`texsrc.py` uses only the standard library and works in memory:
1. Open the bundle, which is a tar.gz, a single gzipped `.tex`, or no source at all.
2. Find the main file: the one with `\documentclass` and `\begin{document}`.
3. Inline `\input` and `\include`.
4. Expand simple author macros, such as `\newcommand{\method}{OLMo 2}`.
5. Walk the document, numbering sections, subsections, figures and tables the way LaTeX's counters do. After `\appendix`, sections become A, A.1, and so on.
6. Resolve `\ref`, `\cref` and `\autoref` to those numbers.

The result has two forms:
- `paper_structure.md` is for Claude: readable text with real numbering, figure and table captions, and tables kept as written in LaTeX. Numbers in tables are far more reliable here than in PDF-extracted text.
- `structure.json` is for the UI: the table of contents and the section, figure and table chips.

Papers without source (private uploads, web pages, PDF-only submissions) skip this step.

### 3. Retrieval by Claude Code
For each question the server starts Claude Code in the paper's folder:

```bash
claude -p --output-format stream-json --allowedTools Read Glob Grep \
       --append-system-prompt "<betaXiv rules>" -- "<question>"
```

The rules tell it to:
- never answer from memory, and to `Grep` `paper.txt` for key terms and `Read` the surrounding lines first;
- use `paper_structure.md` to see how the paper is organised and to read tables exactly;
- look at `paper.pdf` only when the extracted text garbles a figure or table;
- say so when the paper does not state something, and label outside knowledge as "Outside the paper:".

Writing tools, shell and web access are disabled. Follow-up questions resume the same Claude Code session (`--resume`), so the model remembers what it already read.

Papers you add with **@** are passed with `--add-dir`, and Claude is told where their `paper.txt` is.

### 4. Citation format
Answers mark their evidence inline:

| Tag | Meaning | Shown as |
|---|---|---|
| `[[p.7 "trained until 2.46T tokens"]]` | 4 to 15 words copied verbatim from page 7 | a chip with the start of the quote |
| `[[sec:3.2]]`, `[[sec:A.1]]` | a section, numbered as in the LaTeX source | `Section 3.2` |
| `[[fig:4]]`, `[[tab:2]]` | a figure or table | `Figure 4`, `Table 2` |

Plain "Section 3" or "Table 2" written in the text is turned into chips too.

### 5. Verification in the browser
Nothing is shown as verified on the model's word alone.

**Quotes.** Both the quote and every page are normalised: Unicode NFKC, lower case, and everything except letters and digits removed. This makes the match ignore hyphenation, ligatures, line breaks and spacing.
1. Look for the whole quote on the cited page, then on every other page. If it is found on a different page, the page is corrected. Found anywhere means **✓ Verified**.
2. Otherwise, look for the first or last 60% of the quote. Found means **≈ Partly matched**.
3. Otherwise the chip gets a dashed border and a "not found" warning.

**Sections, figures and tables.** The heading or caption text from `structure.json` is searched in the PDF text to find its page. Without LaTeX source, a heading line such as `3.2 Optimizer` is matched by pattern instead.

**Jumping.** Clicking a chip opens the page and maps the normalised match back to the spans of the PDF.js text layer, so the exact sentence is highlighted.

### 6. Other features built on the same text
- **Skim**: Claude picks 3 to 5 sentences each for goal, method and results. The server drops any sentence it cannot find in `paper.txt` and fixes wrong page numbers before saving `skim.json`.
- **Abstract page pointers**: each abstract sentence is linked to the body page that shares the most rare words with it (IDF-weighted overlap; links only above a 0.4 threshold).
- **AI overview**: the same retrieval and citation rules, with a fixed blog structure. Saved as `blog.md`.
- **Similar papers and For You**: TF-IDF vectors over titles and abstracts with cosine similarity (`recommend.py`). No model calls.

## Project layout

```text
server.py      HTTP server, arXiv sync, Claude Code bridge, import
betaxiv.sh     Start / stop / restart the server in a tmux session
*.command      Double-click Start / Stop launchers for macOS Finder
app/           Source and icon for betaXiv.app (built by ./betaxiv.sh app)
extension/     Browser extension: highlights, notes, translate on any page; Explain in a side panel; opens arXiv papers in betaXiv
recommend.py   For You ranking and similar papers
texsrc.py      Reads section structure from arXiv LaTeX sources
webpage.py     Saves a web page as a PDF (and a static copy) via headless Chrome (DevTools protocol)
static/        Front end (index.html, app.js, style.css), no build step; bridge.js is injected
               into live web pages and talks to the reader through postMessage
static/m/      Phone web app (add to home screen); same API as the desktop reader
data/          Your local library (created on first run, not in git)
```

## Acknowledgements and notes

- **Design**: the reading experience (PDF beside an AI assistant, cited answers, blog-style overviews) is inspired by [alphaXiv](https://www.alphaxiv.org). betaXiv is an independent, self-hosted take on that idea, with its own code and branding; it is not affiliated with alphaXiv.
- **arXiv**: paper metadata and PDFs come from arXiv's public API. Thank you to arXiv for use of its open access interoperability. Each paper keeps its own license.
- **Personal use**: betaXiv runs locally for one person. Likes, comments and view counts are private and stay in `data/`; saved web pages and imported PDFs are for your own reading.
- **AI output**: answers are generated through your Claude Code install and can be wrong. Citations are checked against the PDF, but verify anything important in the paper itself.

Third-party libraries, fetched from public CDNs by the server and kept in `~/Library/Application Support/betaxiv/vendor` (on Linux `~/.local/share/betaxiv/vendor`): PDF.js (Apache-2.0), marked (MIT), KaTeX (MIT); fonts Inter and Source Serif 4 (SIL OFL) from Google Fonts. Local mode uses OpenBMB's MiniCPM5 (Apache-2.0) through llama.cpp (MIT), both downloaded by `offline-setup`, not part of this repository.

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). The license covers betaXiv's own code only, not papers, web pages or anything else you read with it.

# betaXiv

A self-hosted arXiv paper reader: the PDF on the left, an AI assistant on the right. Its interaction design is inspired by [alphaXiv](https://www.alphaxiv.org).
The AI is your own local [Claude Code](https://claude.com/claude-code) CLI. betaXiv needs no API key, has no account system, and keeps everything on your computer.

## Requirements

- Python 3.9 or newer (standard library only, nothing to `pip install`)
- Claude Code installed and signed in. Check with `claude --version`.
- A modern browser. PDF.js, marked and KaTeX load from a CDN, so the first page load needs internet.
- Optional: Google Chrome, Chromium, Edge or Brave, only for saving web pages (see below).

## Quick start

```bash
git clone <this repo> betaxiv
cd betaxiv
python3 server.py
```

Open <http://localhost:8787>.

On the first run it pulls a starter set of papers from arXiv (the OLMo papers) so the feed is not empty. Use another port with `python3 server.py --port 9000`.

If chat answers fail with an auth error, run `claude auth login` once and try again.

## Using it

### Find and add papers
- **Search box**: type keywords, or paste an arXiv ID or URL (`2402.00838`, `https://arxiv.org/abs/2402.00838`) to open that paper directly.
- **Web pages**: paste any other URL (a blog post, a project page with no paper) and press Enter. See [Save a web page](#save-a-web-page).
- **Sync** (top bar): fetch papers from arXiv by ID, URL or search query.
- **Explore**:
  - *For You*: ranked from what you save, read and like.
  - *Hot*, *New*, *Most viewed*.
  - "Show fewer papers like this" teaches For You what to skip.

### Save a web page
Some write-ups are only a blog post or a project page, with no arXiv paper. Paste its URL into the search box and press Enter.
- betaXiv renders the page with a local headless Chrome (in a throwaway profile that never touches your own browser) and saves it as a PDF. This takes about 10 to 20 seconds.
- It then opens like any paper. Reader, highlights, chat, skim and the AI overview all work. The title and description come from the page's metadata, and **Original page ↗** links back to it.
- Saving the same URL again refreshes the copy.
- Pages that need a login, or that load content only as you scroll, may come out incomplete.

### Read a paper
Click a paper to open the reader.
- **Abstract / Paper** switch:
  - The Abstract view shows the AI overview (a blog-style write-up with figures and formulas), the table of contents and similar papers.
  - The Paper view is the PDF.
- In the PDF:
  - Links and references are clickable. After a jump, "↩ Back" returns you to where you were.
  - Page arrows, zoom and fit-to-width are in the toolbar.
- **Select text** to get a popover:
  - *Ask* about the passage.
  - *Explain*, *Translate*, *Comment* or *Copy* it.
  - Save it as a highlight in one of four colors.
  - Switch to *Note* to attach a note to it.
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
- **Smart / Fast** picks the model. The menu shows the real model names, read from your Claude Code install.

  | Mode | Model | Use it for |
  |---|---|---|
  | **Smart** | Your Claude Code default model (or `CLAUDE_MODEL`, if set) | Harder questions |
  | **Fast** | Latest Sonnet | Quick lookups |

- Type **@** to bring up to four other papers from your library into the conversation, for example to compare them.
- Follow-up questions keep context: each paper's chat resumes the same Claude Code session.

### Your library
**Bookmarks** (top bar) lists everything you saved.
- Folders and reading statuses (*To read*, *Reading*, *Read*) are in the sidebar.
- Library views sort by *Recently added*, *Newest*, *Title* or *Last opened*.
- On any paper card:
  - ☆ Save bookmarks it.
  - 📁 Organize files it into folders.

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
| `CLAUDE_MODEL` | Claude Code's default | Model for *Smart* mode, e.g. `opus` or a full model ID |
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

The server listens on `127.0.0.1` only, so it is not reachable from other machines.

## How the AI works

For each request, the server runs this in the paper's folder:

```bash
claude -p --output-format stream-json
```

- Claude may only use read-only tools (`Read`, `Glob`, `Grep`).
- It reads `paper.pdf`, plus the LaTeX source when arXiv has it, and streams its answer to the browser over server-sent events.
- Quotes in the answer are verified against the PDF's text before they are shown as verified.

## Project layout

```text
server.py      HTTP server, arXiv sync, Claude Code bridge, import
recommend.py   For You ranking and similar papers
texsrc.py      Reads section structure from arXiv LaTeX sources
static/        Front end (index.html, app.js, style.css), no build step
data/          Your local library (created on first run, not in git)
```

## Acknowledgements and notes

- **Design**: the reading experience (PDF beside an AI assistant, cited answers, blog-style overviews) is inspired by [alphaXiv](https://www.alphaxiv.org). betaXiv is an independent, self-hosted take on that idea, with its own code and branding; it is not affiliated with alphaXiv.
- **arXiv**: paper metadata and PDFs come from arXiv's public API. Thank you to arXiv for use of its open access interoperability. Each paper keeps its own license.
- **Personal use**: betaXiv runs locally for one person. Likes, comments and view counts are private and stay in `data/`; saved web pages and imported PDFs are for your own reading.
- **AI output**: answers are generated through your Claude Code install and can be wrong. Citations are checked against the PDF, but verify anything important in the paper itself.

Third-party libraries, loaded from CDNs: PDF.js (Apache-2.0), marked (MIT), KaTeX (MIT), Inter and Source Serif 4 fonts (SIL OFL).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). The license covers betaXiv's own code only, not papers, web pages or anything else you read with it.

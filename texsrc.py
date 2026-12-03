"""Turn an arXiv LaTeX source bundle into a structured outline (stdlib only).

arXiv serves the author's source at https://arxiv.org/e-print/<id> as a gzipped tar,
a single gzipped .tex, or (when no source exists) a PDF. We read the archive in
memory only (nothing is extracted to disk), flatten \\input/\\include, then walk the
document numbering sections (1, 1.2, A.1 after \\appendix), figures and tables the
way LaTeX's default counters do, and resolve \\ref/\\cref to those numbers.

Output:
  paper_structure.md  — readable source text with official numbering, for Claude
  structure.json      — [{kind: section|figure|table, num, title|caption, level}] for the UI
"""
import gzip
import io
import os
import posixpath
import re
import tarfile

MAX_FILE = 5 * 1024 * 1024
MAX_TOTAL = 40 * 1024 * 1024
TEXT_EXT = (".tex", ".ltx", ".bbl")


# ------------------------------------------------------------------ archive → {path: text}
def read_bundle(data):
    """Return {relative path: text} for TeX files in an e-print payload, or {} if none."""
    if data[:4] == b"%PDF":
        return {}
    raw = data
    if data[:2] == b"\x1f\x8b":
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as g:
                raw = g.read(MAX_TOTAL + 1)
        except OSError:
            return {}
        if len(raw) > MAX_TOTAL:
            return {}
    files = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as tar:
            total = 0
            for m in tar.getmembers():
                name = posixpath.normpath(m.name.lstrip("/"))
                if not m.isfile() or name.startswith("..") or not name.lower().endswith(TEXT_EXT):
                    continue
                if m.size > MAX_FILE or total + m.size > MAX_TOTAL:
                    continue
                total += m.size
                f = tar.extractfile(m)
                if f:
                    files[name] = f.read().decode("utf-8", "replace")
    except tarfile.TarError:
        txt = raw[:MAX_FILE].decode("utf-8", "replace")
        if "\\begin{document}" in txt or "\\documentclass" in txt:
            files["main.tex"] = txt
    return files


# ------------------------------------------------------------------ helpers
def strip_comments(s):
    return re.sub(r"(?<!\\)%.*", "", s)


def read_group(s, i, open_="{", close="}"):
    """s[i] == open_ → (content, index after the closing brace). Tolerates unbalanced input."""
    if i >= len(s) or s[i] != open_:
        return "", i
    depth, j = 0, i
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == open_:
            depth += 1
        elif c == close:
            depth -= 1
            if depth == 0:
                return s[i + 1:j], j + 1
        j += 1
    return s[i + 1:], len(s)


def skip_ws(s, i):
    while i < len(s) and s[i] in " \t\n":
        i += 1
    return i


def plain(s):
    """Rough LaTeX → plain text, for titles/captions shown in the UI and matched against the PDF."""
    s = re.sub(r"\\(?:label|cite[a-zA-Z]*|ref|cref|Cref|autoref|footnote|vspace|hspace|includegraphics)\*?(\[[^\]]*\])?\{[^{}]*\}", "", s)
    s = re.sub(r"\\(?:textbf|textit|emph|texttt|textsc|mathrm|mathbf|text|underline|textsf)\{([^{}]*)\}", r"\1", s)
    s = re.sub(r"\\[a-zA-Z]+\*?", " ", s)
    s = s.replace("~", " ").replace("$", "")
    s = re.sub(r"[{}]", "", s)
    return re.sub(r"\s+", " ", s).strip()


def find_main(files):
    cands = [n for n, t in files.items() if n.endswith((".tex", ".ltx")) and "\\begin{document}" in strip_comments(t)]
    if not cands:
        return None
    # prefer the largest one (main files that \input others still contain \begin{document})
    return max(cands, key=lambda n: ("\\documentclass" in files[n], len(files[n])))


def flatten(files, name, depth=0, seen=None):
    seen = seen or set()
    if name in seen or depth > 12:
        return ""
    seen.add(name)
    text = strip_comments(files.get(name, ""))
    base = posixpath.dirname(name)

    def resolve(m):
        arg = m.group(1).strip()
        for cand in (arg, arg + ".tex", posixpath.join(base, arg), posixpath.join(base, arg + ".tex")):
            cand = posixpath.normpath(cand)
            if cand in files:
                return "\n" + flatten(files, cand, depth + 1, seen) + "\n"
        return ""

    return re.sub(r"\\(?:input|include|subfile)\s*\{([^}]+)\}", resolve, text)


# ------------------------------------------------------------------ main parser
SEC_LEVELS = {"section": 1, "subsection": 2, "subsubsection": 3}
FLOAT_ENVS = r"figure\*?|table\*?|wrapfigure|wraptable|SCfigure|SCtable|sidewaystable|sidewaysfigure"
TOKEN = re.compile(
    r"\\(section|subsection|subsubsection)(\*?)\s*(?=[\[{])"
    r"|\\appendix\b"
    r"|\\begin\{(" + FLOAT_ENVS + r")\}"
    r"|\\captionof\s*\{(figure|table)\}"
    r"|\\label\s*\{([^}]*)\}"
)


def letters(n):
    out = ""
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def expand_macros(tex):
    """Expand argument-free author macros like \\newcommand{\\olmo}{OLMo 2\\xspace}."""
    macros = {}
    for m in re.finditer(r"\\(?:re)?newcommand\*?\s*\{?\s*\\([a-zA-Z]+)\s*\}?\s*(?=\{)|\\def\s*\\([a-zA-Z]+)\s*(?=\{)", tex):
        name = m.group(1) or m.group(2)
        val, _ = read_group(tex, m.end())
        if len(val) < 200 and "#" not in val:
            macros[name] = val.replace("\\xspace", "").replace("\\@", "")
    if not macros:
        return tex
    pat = re.compile(r"\\(" + "|".join(sorted(map(re.escape, macros), key=len, reverse=True)) + r")(?![a-zA-Z])(\{\})?")
    b = tex.find("\\begin{document}")
    head, body = (tex[:b], tex[b:]) if b >= 0 else ("", tex)
    title_m = re.search(r"\\title.*", head)
    for _ in range(3):  # nested macros
        body = pat.sub(lambda mm: macros[mm.group(1)], body)
    if title_m:
        t = title_m.group(0)
        for _ in range(3):
            t = pat.sub(lambda mm: macros[mm.group(1)], t)
        head = head[:title_m.start()] + t + head[title_m.end():]
    return head + body


def parse(tex):
    tex = expand_macros(tex)
    title = ""
    m = re.search(r"\\title\s*(\[[^\]]*\])?\s*\{", tex)
    if m:
        title = plain(read_group(tex, m.end() - 1)[0])
    b = tex.find("\\begin{document}")
    e = tex.rfind("\\end{document}")
    body = tex[b + len("\\begin{document}"): e if e > b else None] if b >= 0 else tex

    sec = [0, 0, 0]
    appendix = False
    nfig = ntab = 0
    items, labels = [], {}
    out = []  # (position, replacement-text, end) segments to splice into the body
    last_sec_end = -10_000
    last_sec = None
    i = 0
    while True:
        m = TOKEN.search(body, i)
        if not m:
            break
        if m.group(1):  # section command
            level, starred = SEC_LEVELS[m.group(1)], bool(m.group(2))
            j = skip_ws(body, m.end())
            if j < len(body) and body[j] == "[":
                _, j = read_group(body, j, "[", "]")
                j = skip_ws(body, j)
            heading, j = read_group(body, j)
            htxt = plain(heading)
            if starred:
                out.append((m.start(), "\n" + "#" * (level + 1) + " " + htxt + "\n", j))
            else:
                sec[level - 1] += 1
                for k in range(level, 3):
                    sec[k] = 0
                top = letters(sec[0]) if appendix else str(sec[0])
                num = ".".join([top] + [str(x) for x in sec[1:level]])
                items.append({"kind": "section", "num": num, "title": htxt, "level": level})
                last_sec, last_sec_end = num, j
                out.append((m.start(), "\n" + "#" * (level + 1) + " " + num + " " + htxt + "\n", j))
            i = j
        elif m.group(0).startswith("\\appendix"):
            appendix, sec = True, [0, 0, 0]
            out.append((m.start(), "\n# Appendix\n", m.end()))
            i = m.end()
        elif m.group(3):  # float environment
            env = m.group(3)
            end_tok = "\\end{%s}" % env
            j = body.find(end_tok, m.end())
            j = len(body) if j < 0 else j + len(end_tok)
            chunk = body[m.end(): j - len(end_tok)]
            kind = "table" if "table" in env.lower() else "figure"
            # a figure env may hold \captionof{table}; subcaptions don't bump the main counter
            capm = None
            for cm in re.finditer(r"\\caption(?:of\s*\{(figure|table)\})?\s*(\[[^\]]*\])?\s*\{", chunk):
                capm = cm
            if capm:
                if capm.group(1):
                    kind = capm.group(1)
                caption = read_group(chunk, capm.end() - 1)[0]
                if kind == "table":
                    ntab += 1
                    num = str(ntab)
                else:
                    nfig += 1
                    num = str(nfig)
                cap = plain(caption)
                items.append({"kind": kind, "num": num, "caption": cap})
                for lm in re.finditer(r"\\label\s*\{([^}]*)\}", chunk):
                    labels[lm.group(1)] = (kind, num)
                label = "Table" if kind == "table" else "Figure"
                rep = "\n> **%s %s:** %s\n" % (label, num, cap)
                if kind == "table":
                    tab = re.search(r"\\begin\{(tabular\*?|tabularx|longtable)\}.*?\\end\{\1\}", chunk, re.S)
                    if tab:
                        rep += "\n```latex\n%s\n```\n" % tab.group(0).strip()[:6000]
                out.append((m.start(), rep, j))
            else:
                out.append((m.start(), "", j))
            i = j
        elif m.group(4):  # \captionof outside a float (e.g. in minipage)
            kind = m.group(4)
            j = skip_ws(body, m.end())
            if j < len(body) and body[j] == "[":
                _, j = read_group(body, j, "[", "]")
            cap_raw, j = read_group(body, skip_ws(body, j))
            if kind == "table":
                ntab += 1
                num = str(ntab)
            else:
                nfig += 1
                num = str(nfig)
            cap = plain(cap_raw)
            items.append({"kind": kind, "num": num, "caption": cap})
            lm = re.match(r"\s*\\label\s*\{([^}]*)\}", body[j:j + 200])
            if lm:
                labels[lm.group(1)] = (kind, num)
            out.append((m.start(), "\n> **%s %s:** %s\n" % (kind.title(), num, cap), j))
            i = j
        else:  # \label
            lab = m.group(5)
            if last_sec and m.start() - last_sec_end < 300 and not lab.lower().startswith(("eq", "fig", "tab")):
                labels[lab] = ("section", last_sec)
            out.append((m.start(), "", m.end()))
            i = m.end()

    # splice replacements
    parts, pos = [], 0
    for start, rep, end in out:
        if start < pos:
            continue
        parts.append(body[pos:start])
        parts.append(rep)
        pos = end
    parts.append(body[pos:])
    text = "".join(parts)

    def ref(mm):
        cmd, keys = mm.group(1), [k.strip() for k in mm.group(2).split(",")]
        res = []
        for k in keys:
            kind, num = labels.get(k, (None, None))
            if not kind:
                res.append("[ref]")
            elif cmd == "ref":
                res.append(num)
            else:
                res.append({"section": "Section ", "figure": "Figure ", "table": "Table "}[kind] + num)
        return ", ".join(res)

    text = re.sub(r"\\(ref|autoref|cref|Cref)\*?\s*\{([^}]*)\}", ref, text)
    text = re.sub(r"\\cite[a-zA-Z]*\*?(\[[^\]]*\])*\s*\{[^}]*\}", "[cite]", text)
    text = text.replace("~", " ")
    text = re.sub(r"\n{3,}", "\n\n", text)
    md = ("# " + title + "\n\n" if title else "") + text.strip() + "\n"
    return md, items


def build(data, out_dir):
    """Parse an e-print payload; write paper_structure.md + structure.json. Returns items or None."""
    import json
    files = read_bundle(data)
    main = find_main(files) if files else None
    if not main:
        return None
    md, items = parse(flatten(files, main))
    if not any(it["kind"] == "section" for it in items):
        return None
    with open(os.path.join(out_dir, "paper_structure.md"), "w") as f:
        f.write(md)
    with open(os.path.join(out_dir, "structure.json"), "w") as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
    return items

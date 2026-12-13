#!/usr/bin/env python3
"""betaXiv — an open-source, self-hosted arXiv paper reader.

Backend: Python stdlib only.
  * arXiv sync (export.arxiv.org Atom API) -> data/papers.json
  * PDF cache  (arxiv.org/pdf/<id>)          -> data/papers/<id>/paper.pdf
  * AI chat / overview blog via the local `claude` CLI (Claude Code, -p mode),
    streamed to the browser as Server-Sent Events.
  * Comments / likes / bookmarks stored locally as JSON.

Run:  python3 server.py  [--port 8787]
"""
import difflib
import hashlib
import hmac
import secrets
import shutil
import glob
import json
import os
import re
import subprocess
import sys
import threading
import unicodedata
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import socketserver
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import recommend
import texsrc
import webpage
import html as htmllib
import uuid

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
DATA = os.path.join(ROOT, "data")
PAPERS_DIR = os.path.join(DATA, "papers")
DB_FILE = os.path.join(DATA, "papers.json")
os.makedirs(PAPERS_DIR, exist_ok=True)

CLAUDE_BIN = os.environ.get("CLAUDE_BIN", "claude")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "")  # empty = Claude Code default
UA = "betaXiv/0.1 (local paper reader)"
MODE_MODEL = {"smart": None, "fast": "sonnet"}  # None = Claude Code's own default
_models = {}  # mode -> full model id, as Claude Code reports it


def model_label(mid):
    """claude-fable-5-2 -> Claude Fable 5.2; anything unexpected is shown as is"""
    m = re.match(r"claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$", mid or "")
    if not m:
        return mid or ""
    return "Claude " + m.group(1).capitalize() + " " + m.group(2) + ("." + m.group(3) if m.group(3) else "")


def probe_model(mode):
    """Ask the CLI which model a mode resolves to: it names it in its init event,
    which comes before any request, so the process is stopped right there."""
    alias = MODE_MODEL[mode] or CLAUDE_MODEL or None
    cmd = [CLAUDE_BIN, "-p", "--output-format", "stream-json", "--verbose"] + (["--model", alias] if alias else []) + ["--", "."]
    try:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, text=True, cwd=DATA)
        try:
            for line in p.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                if ev.get("type") == "system" and ev.get("model"):
                    _models[mode] = ev["model"]
                    break
        finally:
            p.kill(); p.wait()
    except OSError as e:
        sys.stderr.write("model probe failed: %s\n" % e)
ATOM = "{http://www.w3.org/2005/Atom}"
TRANSLATE_MODEL = os.environ.get("BETAXIV_TRANSLATE_MODEL", "haiku")  # small and fast; the prompt gives it the sentence


# ----------------------------------------------------------------- offline (no network)
# With --offline, betaXiv runs on this computer with no network. Claude Code is called just as online, but
# pointed at a model on this computer (MiniCPM5, through llama.cpp's llama-server, which speaks the same
# API), so chat, Explain, Overview and Translate all work, reading the paper with the same tools.
# The model starts with the first request (or at once in local mode) and stops after a while unused.
OFFLINE = "--offline" in sys.argv or os.environ.get("BETAXIV_OFFLINE") == "1"
MODELS_DIR = os.path.expanduser("~/Library/Application Support/betaxiv/models" if sys.platform == "darwin"
                                else "~/.local/share/betaxiv/models")
LOCAL_MODEL = os.environ.get("BETAXIV_LOCAL_MODEL") or os.path.join(MODELS_DIR, "MiniCPM5-15B-A2.5B-Q4_K_M.gguf")
LOCAL_LABEL = os.environ.get("BETAXIV_LOCAL_LABEL") or ("MiniCPM5 15B" if "MiniCPM5-15B" in LOCAL_MODEL
                                                        else os.path.basename(LOCAL_MODEL).rsplit(".", 1)[0])
LOCAL_CONTEXT = int(os.environ.get("BETAXIV_LOCAL_CONTEXT") or 65536)  # room for a whole paper and the chat
LOCAL_MODEL_PORT = int(os.environ.get("BETAXIV_LOCAL_MODEL_PORT") or 8790)
LOCAL_MODEL_IDLE = 600  # seconds unused before the model is stopped again
WARM = "--warm" in sys.argv  # local mode: the model loads at once and stays loaded until betaXiv stops
_local = {"proc": None, "used": 0.0, "state": "off"}  # state: off, loading, ready, failed
_local_lock = threading.Lock()


# The pages' libraries (PDF.js, marked, KaTeX) come from public CDNs through /vendor/<host>/<path>: the
# first request fetches the file and keeps a copy here, so the reader works with no network afterwards.
VENDOR_DIR = os.path.join(os.path.dirname(MODELS_DIR), "vendor")
VENDOR_HOSTS = ("cdnjs.cloudflare.com", "cdn.jsdelivr.net")
VENDOR_TYPES = {".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf"}
VENDOR_PAGES = ("index.html", "app.js", "m/index.html", "m/m.js")  # where to find what to keep, for --prefetch


def vendor_file(host, path):
    """The local copy of https://<host>/<path>, fetched the first time. Raises if it can't be had."""
    if host not in VENDOR_HOSTS or ".." in path or os.path.splitext(path)[1] not in VENDOR_TYPES:
        raise ValueError("not a vendored file")
    f = os.path.join(VENDOR_DIR, host, path)
    if not os.path.exists(f):
        with urllib.request.urlopen("https://%s/%s" % (host, path), timeout=30) as r:
            data = r.read()
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f + ".part", "wb") as o:
            o.write(data)
        os.replace(f + ".part", f)
    return f


def prefetch_vendor():
    """Keep a copy of every library the pages use, and the fonts KaTeX's stylesheet names, for offline reading."""
    got = set()
    for page in VENDOR_PAGES:
        for host, path in re.findall(r"/vendor/([\w.-]+)/([^\"'\s)]+)", open(os.path.join(STATIC, page), encoding="utf-8").read()):
            got.add((host, path))
    for host, path in sorted(got):
        f = vendor_file(host, path)
        if f.endswith(".css"):  # its fonts, named relative to it
            for rel in set(re.findall(r"url\(([^)'\"]+\.(?:woff2|woff|ttf))\)", open(f, encoding="utf-8").read())):
                vendor_file(host, os.path.normpath(os.path.join(os.path.dirname(path), rel)))
    return len(got)


# ----------------------------------------------------------------- syncing local mode back
# What you do in local mode (Mac, offline) goes back to your library on the server when the Mac reaches it again:
# new papers (with their PDF), highlights and notes, bookmark / status / folders / tags, and how far you read.
# Only what changed here since the last sync is sent, so nothing is sent twice and nothing done on the server is undone.
SYNC_FIELDS = ("bookmarked", "status", "liked", "folders", "tags")
SYNC_STATE = os.path.join(DATA, "sync_state.json")


def _digest(x):
    return hashlib.sha256(json.dumps(x, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


# Chat history: chat.json holds the conversation in progress ("messages") and earlier ones ("archive", newest
# first). New chat moves the current one into the archive; any archived one can be opened again. Each
# conversation has an id, the same on the server and the Mac, so local mode's chats can be merged in.
CHAT_KEEP = 100  # archived conversations kept per paper


def conv_id(msgs, cid=None):
    if cid:
        return cid
    if not msgs:
        return None
    m = msgs[0]  # old chats have no id: derive one both machines agree on
    return "c" + _digest("%s|%s" % (m.get("ts", 0), m.get("text", "")))[:12]


def chat_convs(chat):
    """Every conversation in a chat.json, the current one first: [{id, messages, session_id, ts}]."""
    out = []
    if chat.get("messages"):
        out.append({"id": conv_id(chat["messages"], chat.get("id")), "messages": chat["messages"],
                    "session_id": chat.get("session_id"), "current": True})
    for c in chat.get("archive") or []:
        if c.get("messages"):
            out.append({**c, "id": conv_id(c["messages"], c.get("id"))})
    return out


def archive_current(chat):
    """Move the conversation in progress into the archive (New chat, or opening an older one)."""
    msgs = chat.get("messages") or []
    if msgs:
        chat.setdefault("archive", []).insert(0, {"id": conv_id(msgs, chat.get("id")), "messages": msgs,
                                                  "session_id": chat.get("session_id"), "ts": msgs[-1].get("ts", 0)})
        del chat["archive"][CHAT_KEEP:]
    chat["messages"], chat["session_id"] = [], None
    chat.pop("id", None)
    return chat


def chat_summary(chat):
    """The chat for the reader: the whole current conversation, and one line for each archived one."""
    out = {k: v for k, v in chat.items() if k != "archive"}
    out["archive"] = [{"id": c["id"], "ts": c.get("ts") or c["messages"][-1].get("ts", 0),
                       "title": next((m.get("text") or m.get("quote") or "" for m in c["messages"] if m.get("role") == "user"), "")[:140],
                       "n": sum(1 for m in c["messages"] if m.get("role") == "user")}
                      for c in chat_convs(chat) if not c.get("current")]
    out["archive"].sort(key=lambda c: -c["ts"])
    return out


def merge_chats(d, convs):
    """Server side: add local mode's conversations to this paper's chat. One continued here and there is kept
    twice; one only extended in local mode takes the new messages."""
    cf = os.path.join(d, "chat.json")
    chat = read_json(cf, {"messages": []})
    key = lambda m: (m.get("role"), m.get("ts"), m.get("text"))
    for c in convs:
        msgs = [m for m in (c.get("messages") or []) if isinstance(m, dict)]
        cid = conv_id(msgs, c.get("id"))
        if not msgs or not cid:
            continue
        cur = chat_convs(chat)
        ex = next((x for x in cur if x["id"] == cid), None)
        if ex:
            old = ex["messages"]
            if [key(m) for m in msgs[:len(old)]] != [key(m) for m in old]:
                cid = cid + "-" + _digest(str([key(m) for m in msgs]))[:6]  # went different ways: keep both
                if any(x["id"] == cid for x in cur):
                    continue
                ex = None
            elif len(msgs) <= len(old):
                continue  # nothing new
        if ex and ex.get("current"):
            chat["messages"], chat["id"] = msgs, cid
        elif ex:
            for a in chat.get("archive", []):
                if conv_id(a.get("messages") or [], a.get("id")) == cid:
                    a.update({"id": cid, "messages": msgs, "ts": msgs[-1].get("ts", 0)})
        elif not chat.get("messages"):
            chat.update({"messages": msgs, "id": cid, "session_id": None})
        else:
            chat.setdefault("archive", []).append({"id": cid, "messages": msgs, "session_id": None,
                                                   "ts": msgs[-1].get("ts", 0)})
            chat["archive"].sort(key=lambda a: -a.get("ts", 0))
            del chat["archive"][CHAT_KEEP:]
    write_json(cf, chat)


def chat_digests(d):
    return {c["id"]: _digest([(m.get("role"), m.get("ts"), m.get("text")) for m in c["messages"]])
            for c in chat_convs(read_json(os.path.join(d, "chat.json"), {"messages": []}))}


def merge_in(body):
    """Server side: apply one paper's changes from local mode."""
    pid = safe_id(str(body.get("id", "")))
    with _lock:
        db = load_db()
        p = db["papers"].get(pid)
        if p is None:
            return {"error": "unknown paper", "id": pid}
        f = body.get("fields") or {}
        promote(p)
        p["offline"] = True  # you used it offline, so it stays available offline
        if "bookmarked" in f:
            p["bookmarked"] = bool(f["bookmarked"])
        if "liked" in f and bool(f["liked"]) != bool(p.get("liked")):
            p["liked"] = bool(f["liked"])
            p["likes"] = max(0, p.get("likes", 0) + (1 if p["liked"] else -1))
        if f.get("status") in ("", "to-read", "reading", "read"):
            p["status"] = f["status"]
        for k in ("folders", "tags"):  # what you added here is added there; what you removed here is removed there
            if k in f:
                cur = set(p.get(k) or [])
                p[k] = sorted((cur | set(f[k].get("add", []))) - set(f[k].get("remove", [])))
        for fo in p.get("folders", []):
            if fo not in db.setdefault("folders", []):
                db["folders"].append(fo)
        save_db(db)
        d = paper_dir(pid)
        if body.get("annotations") or body.get("deleted"):
            af = os.path.join(d, "annotations.json")
            anns = {a["id"]: a for a in read_json(af, [])}
            for a in body.get("annotations") or []:
                if isinstance(a, dict) and a.get("id"):
                    anns[a["id"]] = a
            for i in body.get("deleted") or []:
                anns.pop(i, None)
            write_json(af, sorted(anns.values(), key=lambda a: (a.get("page", 0), a.get("ts", 0))))
        if isinstance(body.get("notes"), str):
            nf = os.path.join(d, "notes.md")
            cur = open(nf).read() if os.path.exists(nf) else ""
            if not cur.strip() or _digest(cur) == body.get("notes_base"):
                text = body["notes"]  # unchanged there since the last sync: take this version
            else:  # changed in both places: keep both
                text = cur.rstrip() + "\n\n---\n*Written in local mode:*\n\n" + body["notes"]
            with open(nf, "w") as fh:
                fh.write(text[:200000])
        pos = body.get("position")
        if isinstance(pos, dict):
            pf = os.path.join(d, "position.json")
            if pos.get("t", 0) > read_json(pf, {}).get("t", 0):
                write_json(pf, pos)
        if isinstance(body.get("chats"), list):
            merge_chats(d, body["chats"])
    return {"ok": True, "id": pid}


def brief(pid):
    """What betaXiv knows about a paper, for the extension's card on arXiv."""
    db = load_db()
    p = db["papers"].get(pid) or db["papers"].get(base_id(pid))
    out = {"known": bool(p), "all_folders": db.get("folders", [])}
    if p:
        d = os.path.join(PAPERS_DIR, base_id(p["id"]).replace("/", "_"))
        out.update({"id": p["id"], "library": p.get("source") == "library", "bookmarked": bool(p.get("bookmarked")),
                    "status": p.get("status") or "", "folders": p.get("folders", []),
                    "position": read_json(os.path.join(d, "position.json"), None)})
    return out


def save_paper(body):
    """Bookmark an arXiv paper and choose its folders, from the extension's card; adds it to the library first if needed."""
    pid = safe_id(str(body.get("id", "")))
    db = load_db()
    if pid not in db["papers"] and base_id(pid) not in db["papers"]:
        if not sync(ids=[pid]):
            return {"error": "Could not get this paper from arXiv"}
    with _lock:
        db = load_db()
        p = db["papers"].get(pid) or db["papers"][base_id(pid)]
        promote(p)
        if "bookmarked" in body:
            p["bookmarked"] = bool(body["bookmarked"])
        if isinstance(body.get("folders"), list):
            p["folders"] = sorted({str(f).strip()[:80] for f in body["folders"] if str(f).strip()})
            for f in p["folders"]:
                if f not in db.setdefault("folders", []):
                    db["folders"].append(f)
        save_db(db)
    return brief(p["id"])


# Papers marked "Available offline" are copied to the Mac ahead of time (sync_down), so local mode has them.
OFFLINE_FILES = ("paper.pdf", "paper.txt", "structure.json", "annotations.json", "notes.md", "position.json", "chat.json",
                 "comments.json", "skim.json", "blog.md", "meta.json", "page.html")


def offline_list():
    """Server side: the papers marked Available offline, and the files each has, for the Mac to copy."""
    db = load_db()
    out = []
    for pid, p in db["papers"].items():
        if not p.get("offline"):
            continue
        d = os.path.join(PAPERS_DIR, base_id(pid).replace("/", "_"))
        files = {}
        for n in OFFLINE_FILES:
            f = os.path.join(d, n)
            if os.path.exists(f):
                st = os.stat(f)
                files[n] = "%d-%d" % (st.st_size, int(st.st_mtime))
        out.append({"id": pid, "paper": p, "files": files})
    return {"folders": db.get("folders", []), "papers": out}


def _local_changes(pid, p, d, st):
    """Mac side: has this paper changed here since it was last synced?"""
    if not st:
        return True
    anns = {a["id"]: _digest(a) for a in read_json(os.path.join(d, "annotations.json"), []) if a.get("id")}
    nf = os.path.join(d, "notes.md")
    notes = open(nf).read() if os.path.exists(nf) else ""
    pos = read_json(os.path.join(d, "position.json"), None) or {}
    chats = chat_digests(d)
    return ({k: p.get(k) for k in SYNC_FIELDS} != st.get("fields") or anns != st.get("ann", {}) or
            _digest(notes) != st.get("notes", _digest("")) or pos.get("t", 0) > st.get("pos_t", 0) or
            any(st.get("chat", {}).get(i) != v for i, v in chats.items()))


def sync_down(base="http://localhost:8787", say=print):
    """Mac side: copy the papers marked Available offline from the server, and drop the ones no longer marked.
    Run after sync_up, so nothing done here is lost; a paper with changes not yet sent is left as it is."""
    def get(path):
        with urllib.request.urlopen(base + path, timeout=300) as r:
            return r.read()
    if json.loads(get("/api/status")).get("offline"):
        return {"skipped": "not connected to the server"}
    lst = json.loads(get("/api/offline/list"))
    state = read_json(SYNC_STATE, {})
    got, removed, kept = [], [], []
    with _lock:
        db = load_db()
    remote_ids = set()
    for item in lst["papers"]:
        pid, rp = item["id"], item["paper"]
        remote_ids.add(pid)
        d = os.path.join(PAPERS_DIR, base_id(pid).replace("/", "_"))
        st = state.get(pid, {})
        lp = db["papers"].get(pid)
        if lp and _local_changes(pid, lp, d, st):
            kept.append(rp.get("title") or pid)  # not sent yet: the next sync sends it first
            continue
        have = st.get("files", {})
        new = [n for n, v in item["files"].items() if have.get(n) != v or not os.path.exists(os.path.join(d, n))]
        if new:
            os.makedirs(d, exist_ok=True)
            say("  %s (%s)" % ((rp.get("title") or pid)[:70], ", ".join(new)))
        for n in new:
            data = get("/api/offline/file/%s/%s" % (urllib.parse.quote(pid, safe=""), n))
            with open(os.path.join(d, n + ".part"), "wb") as fh:
                fh.write(data)
            os.replace(os.path.join(d, n + ".part"), os.path.join(d, n))
        for n in set(have) - set(item["files"]):  # gone there (a note cleared, say)
            if os.path.exists(os.path.join(d, n)):
                os.remove(os.path.join(d, n))
        db["papers"][pid] = rp
        anns = {a["id"]: _digest(a) for a in read_json(os.path.join(d, "annotations.json"), []) if a.get("id")}
        nf = os.path.join(d, "notes.md")
        pos = read_json(os.path.join(d, "position.json"), None) or {}
        state[pid] = {"fields": {k: rp.get(k) for k in SYNC_FIELDS}, "ann": anns,
                      "notes": _digest(open(nf).read() if os.path.exists(nf) else ""), "pos_t": pos.get("t", 0),
                      "chat": chat_digests(d), "files": item["files"]}
        if new:
            got.append(rp.get("title") or pid)
    for pid in [i for i in db["papers"] if i not in remote_ids]:
        d = os.path.join(PAPERS_DIR, base_id(pid).replace("/", "_"))
        if pid in state and not _local_changes(pid, db["papers"][pid], d, state[pid]):
            removed.append(db["papers"].pop(pid).get("title") or pid)  # no longer marked offline there
            state.pop(pid, None)
            shutil.rmtree(d, ignore_errors=True)
    db["folders"] = lst["folders"]  # the same folders as your library
    with _lock:
        save_db(db)
    write_json(SYNC_STATE, state)
    return {"got": got, "removed": removed, "kept": kept, "total": len(remote_ids)}


def sync_up(base="http://localhost:8787"):
    """Mac side: send what changed in local mode to the server at base (reached through the tunnel)."""
    def call(path, data=None, raw=None, headers=None):
        req = urllib.request.Request(base + path, data=raw if raw is not None else (json.dumps(data).encode() if data is not None else None),
                                     headers={"Content-Type": "application/json", **(headers or {})})
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    if call("/api/status").get("offline"):
        return {"skipped": "not connected to the server"}
    lock = os.path.join(DATA, "sync.lock")
    try:
        os.mkdir(lock)  # one sync at a time
    except FileExistsError:
        if time.time() - os.path.getmtime(lock) < 600:
            return {"skipped": "another sync is running"}
    try:
        state = read_json(SYNC_STATE, {})
        sent, failed = [], []
        for pid, p in load_db()["papers"].items():
            if pid.startswith("web-"):
                continue
            d = os.path.join(PAPERS_DIR, base_id(pid).replace("/", "_"))
            st = state.get(pid, {})
            fields = {k: p.get(k) for k in SYNC_FIELDS}
            anns = {a["id"]: a for a in read_json(os.path.join(d, "annotations.json"), []) if a.get("id")}
            nf = os.path.join(d, "notes.md")
            notes = open(nf).read() if os.path.exists(nf) else ""
            pos = read_json(os.path.join(d, "position.json"), None)
            body = {"id": pid, "fields": {}}
            old = st.get("fields", {})
            for k in ("bookmarked", "status", "liked"):
                if fields[k] != old.get(k) and (k in old or fields[k]):
                    body["fields"][k] = fields[k] or ("" if k == "status" else False)
            for k in ("folders", "tags"):
                now, was = set(fields[k] or []), set(old.get(k) or [])
                if now != was:
                    body["fields"][k] = {"add": sorted(now - was), "remove": sorted(was - now)}
            seen = st.get("ann", {})
            body["annotations"] = [a for i, a in anns.items() if seen.get(i) != _digest(a)]
            body["deleted"] = [i for i in seen if i not in anns]
            if _digest(notes) != st.get("notes", _digest("")):
                body["notes"], body["notes_base"] = notes, st.get("notes", "")
            if pos and pos.get("t", 0) > st.get("pos_t", 0):
                body["position"] = pos
            chats = chat_digests(d)
            seen_chat = st.get("chat", {})
            if any(seen_chat.get(i) != v for i, v in chats.items()):
                body["chats"] = [{"id": c["id"], "messages": c["messages"]}
                                 for c in chat_convs(read_json(os.path.join(d, "chat.json"), {"messages": []}))
                                 if seen_chat.get(c["id"]) != chats[c["id"]]]
            if not (body["fields"] or body["annotations"] or body["deleted"] or "notes" in body or "position" in body
                    or "chats" in body):
                continue
            try:
                if not call("/api/brief/" + urllib.parse.quote(pid)).get("known"):  # not in the library there yet
                    pdf = os.path.join(d, "paper.pdf")
                    if p.get("local") and os.path.exists(pdf):
                        meta = {k: p.get(k) for k in ("title", "abstract", "authors", "date") if p.get(k)}
                        with open(pdf, "rb") as fh:
                            call("/api/upload-pdf?meta=" + urllib.parse.quote(json.dumps(meta)), raw=fh.read(),
                                 headers={"Content-Type": "application/pdf", "Origin": base})
                    else:
                        call("/api/sync", {"ids": base_id(pid)})
                r = call("/api/merge", body)
                if r.get("error"):
                    raise RuntimeError(r["error"])
            except Exception as e:
                failed.append("%s (%s)" % (p.get("title") or pid, e))
                continue
            state[pid] = {"fields": fields, "ann": {i: _digest(a) for i, a in anns.items()}, "notes": _digest(notes),
                          "pos_t": (pos or {}).get("t", 0), "chat": chats, "files": st.get("files", {})}
            write_json(SYNC_STATE, state)
            sent.append(p.get("title") or pid)
        return {"sent": sent, "failed": failed}
    finally:
        os.rmdir(lock)


_children = set()  # Claude Code runs in progress


def local_model_url():
    """The local model's address, starting it if needed (a few seconds the first time)."""
    with _local_lock:
        _local["used"] = time.time()
        p = _local["proc"]
        if p and p.poll() is None:
            return "http://127.0.0.1:%d" % LOCAL_MODEL_PORT
        exe = shutil.which("llama-server") or next((b for b in ("/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server")
                                                     if os.path.exists(b)), None)
        if not exe:
            raise RuntimeError("Offline, betaXiv needs llama.cpp (brew install llama.cpp); see the README, \"Offline\".")
        if not os.path.exists(LOCAL_MODEL):
            raise RuntimeError("The offline model is not downloaded yet: ./betaxiv.sh offline-setup (README, \"Offline\").")
        _local["state"] = "loading"
        _local["proc"] = subprocess.Popen(
            [exe, "-m", LOCAL_MODEL, "--host", "127.0.0.1", "--port", str(LOCAL_MODEL_PORT), "-c", str(LOCAL_CONTEXT),
             # one request at a time and a compact context cache, so the model and a long paper fit a 24 GB Mac
             "-np", "1", "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0", "-ngl", "99", "--jinja"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        url = "http://127.0.0.1:%d" % LOCAL_MODEL_PORT
        for _ in range(240):  # loading takes a few seconds
            if _local["proc"].poll() is not None:
                _local["state"] = "failed"
                raise RuntimeError("The offline model did not start (not enough free memory?).")
            try:
                with urllib.request.urlopen(url + "/health", timeout=2) as r:
                    if r.status == 200:
                        break
            except Exception:
                pass
            time.sleep(0.25)
        _local["state"] = "ready"
        if not WARM:
            threading.Thread(target=_stop_local_model_when_idle, daemon=True).start()
        return url


def stop_local_model(*_):
    for c in list(_children):  # a chat still running would keep the model busy after betaXiv stops
        if c.poll() is None:
            c.kill()
    p = _local["proc"]
    if p and p.poll() is None:
        p.terminate()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
    _local["proc"], _local["state"] = None, "off"


def model_state():
    if _local["state"] == "off" and not os.path.exists(LOCAL_MODEL):
        return "missing"
    return _local["state"]


def _stop_local_model_when_idle():
    while True:
        time.sleep(30)
        with _local_lock:
            p = _local["proc"]
            if not p or p.poll() is not None:
                return
            if time.time() - _local["used"] > LOCAL_MODEL_IDLE:
                p.terminate()
                _local["proc"], _local["state"] = None, "off"
                return


def claude_env():
    """The environment for a Claude Code run: as it is online; offline, pointed at the model on this computer."""
    if not OFFLINE:
        return None
    url = local_model_url()
    with _local_lock:
        _local["used"] = time.time()
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN")}
    # no claude.ai connectors: their tools would be sent with every turn and fill the local model's context
    env.update({"ANTHROPIC_BASE_URL": url, "ANTHROPIC_AUTH_TOKEN": "local", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                "ENABLE_CLAUDEAI_MCP_SERVERS": "false",
                # the local model's real window, so Claude Code compacts in time and reads a long paper in parts
                "CLAUDE_CODE_MAX_CONTEXT_TOKENS": str(LOCAL_CONTEXT), "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "80",
                "CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS": "8000",
                "DISABLE_TELEMETRY": "1", "DISABLE_AUTOUPDATER": "1", "DISABLE_ERROR_REPORTING": "1"})
    return env


def local_cmd(cmd):
    """Offline, name the local model in place of a Claude model: Claude Code then uses the window set above."""
    if not OFFLINE:
        return cmd
    name = "local-" + os.path.basename(LOCAL_MODEL).rsplit(".", 1)[0].lower()
    cmd = list(cmd)
    if "--model" not in cmd:
        cmd[1:1] = ["--model", name]
    for i, a in enumerate(cmd[:-1]):
        if a == "--model":
            cmd[i + 1] = name
    return cmd


def translate(text, lang="Chinese", context=""):
    """Just the translation of a selected word or passage, short enough to keep as a note."""
    text = re.sub(r"\s+", " ", text).strip()[:1500]
    lang = re.sub(r"[^\w \-()]", "", lang)[:40] or "Chinese"
    context = re.sub(r"\s+", " ", context).strip()[:600]
    short = len(text.split()) <= 4
    think = False  # the model writes a paraphrase first, then the translation on the last line
    if short and context:
        # small models do best with just the sentence the word sits in, and the question asked about that sentence
        k = context.find(text)
        if k >= 0:
            a = max(context.rfind(x, 0, k) for x in (". ", "? ", "! ", "; ", "\u201c"))
            b = [context.find(x, k + len(text)) for x in (". ", "? ", "! ", "; ")]
            b = min([x for x in b if x >= 0] or [len(context)])
            sentence = context[a + 1 if a >= 0 else 0:b + 1].strip()
        else:
            sentence = context
        prompt = (
            f"Sentence: {sentence}\n\n"
            f"What does \"{text}\" mean in this sentence? Reply in exactly two lines.\n"
            f"Line 1: a short English paraphrase of \"{text}\" as used here (a few words, e.g. 'run, function').\n"
            f"Line 2: the {lang} word a good translator would use for that meaning, as short as possible "
            "(for Chinese usually 2 to 6 characters), and nothing else."
        )
        think = True
    elif short:
        prompt = (f"Give the {lang} translation of \"{text}\", as short as possible (for Chinese usually 2 to 6 characters). "
                  "Reply with that translation only: no quotes, no pinyin, no explanation, no original word.")
    else:
        prompt = (
            (f"Context, for reference only (do not translate it): {context}\n\n" if context else "")
            + f"Translate the following text into {lang}, faithfully and concisely, using the context to choose the right "
            "meaning of each word. Reply with the translation only: no quotes, no explanation, no original text.\n\n"
            + f"Text: {text}"
        )
    cmd = [CLAUDE_BIN, "-p", "--output-format", "text", "--model", TRANSLATE_MODEL,
           "--system-prompt", "You are a translator for a reader. You reply in exactly the format asked, with no preamble, "
           "labels, quotes or extra explanation.",
           "--disallowedTools", "Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "NotebookEdit", "Task"]
    if OFFLINE:
        cmd += ["--tools", "", "--strict-mcp-config"]  # a translation needs none, and a short prompt is read faster
    r = subprocess.run(local_cmd(cmd) + ["--", prompt], capture_output=True, text=True, timeout=180 if OFFLINE else 90, cwd=DATA,
                       stdin=subprocess.DEVNULL, env=claude_env())
    out = r.stdout.strip()
    if r.returncode != 0 or not out:
        raise RuntimeError((r.stderr or out or "translation failed").strip()[:300])
    if think:
        out = [l for l in out.splitlines() if l.strip()][-1]
        out = re.sub(r"^\s*(line\s*2\s*[:：]|2[.:：)]\s*)", "", out, flags=re.I)
    out = out.strip().strip('"“”「」').strip()
    return out[:2000]
ARXIV_NS = "{http://arxiv.org/schemas/atom}"

DEFAULT_SYNC_QUERY = 'ti:OLMo OR ti:"OLMo 2" OR ti:OLMoE OR ti:Olmo'

_lock = threading.Lock()
_chat_procs = {}  # paper id -> the Claude Code process answering in its chat, so Stop can end it


# ----------------------------------------------------------------- storage
def load_db():
    if not os.path.exists(DB_FILE):
        return {"papers": {}}
    with open(DB_FILE) as f:
        return json.load(f)


def save_db(db):
    tmp = DB_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(db, f, indent=1, ensure_ascii=False)
    os.replace(tmp, DB_FILE)


LOCAL_RE = r"ax-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
# browser pages allowed to push private PDFs into this library (the bookmarklet runs there)
UPLOAD_ORIGINS = {"https://www.alphaxiv.org", "https://alphaxiv.org"}
MAX_UPLOAD = 100 * 1024 * 1024
# the betaXiv browser extension (its ID is fixed by the "key" in extension/manifest.json); it may call
# only the web-notes and translate endpoints. Add other IDs (e.g. a store build) with BETAXIV_EXTENSION_IDS.
EXTENSION_ORIGINS = {"chrome-extension://" + i for i in
                     ["pmcldmpbfeppablhbddgllkdbdeimhjd"] + os.environ.get("BETAXIV_EXTENSION_IDS", "").split(",") if i.strip()}
EXTENSION_PATHS = ("/api/translate", "/api/webchat", "/api/webnotes")
WEBNOTES = os.path.join(DATA, "webnotes")


def webnotes_file(url):
    return os.path.join(WEBNOTES, hashlib.sha256(url.encode()).hexdigest()[:32] + ".json")


def webnotes_edit(body):
    """Highlights and notes on any web page, kept per URL: {url, title, items: [{id, text, prefix, suffix, color, note}]}."""
    url = str(body.get("url", ""))[:2000]
    if not re.match(r"https?://", url):
        raise ValueError("bad url")
    f = webnotes_file(url)
    with _lock:
        doc = read_json(f, {"url": url, "title": "", "items": []})
        act = body.get("action", "add")
        clip = lambda v, k: str(v or "")[:k]
        if act == "add":
            doc["items"].append({"id": "w%d" % int(time.time() * 1000), "text": clip(body.get("text"), 3000),
                                 "prefix": clip(body.get("prefix"), 64), "suffix": clip(body.get("suffix"), 64),
                                 "color": clip(body.get("color") or "yellow", 10), "note": clip(body.get("note"), 5000),
                                 "ts": int(time.time())})
        elif act == "update":
            for a in doc["items"]:
                if a["id"] == body.get("id"):
                    for k in ("note", "color"):
                        if k in body:
                            a[k] = clip(body[k], 5000)
        elif act == "delete":
            doc["items"] = [a for a in doc["items"] if a["id"] != body.get("id")]
        if body.get("title"):
            doc["title"] = clip(body["title"], 400)
        doc["updated"] = int(time.time())
        if doc["items"]:
            os.makedirs(WEBNOTES, exist_ok=True)
            write_json(f, doc)
        elif os.path.exists(f):
            os.remove(f)
    return doc


def is_local(pid):
    return bool(re.fullmatch(LOCAL_RE, pid))


def _person(a):
    """'Surowiecki, James, 1967-' -> 'James Surowiecki'."""
    parts = [x.strip() for x in a.split(",") if x.strip() and not re.fullmatch(r"[\d\s\-–.?]+", x.strip())]
    return " ".join(reversed(parts[:2])) if len(parts) >= 2 else (parts[0] if parts else "")


def pdf_meta(data, filename=""):
    """Best-effort title / authors / year for an uploaded PDF: the file name first when it has the
    'Title -- Author -- ...' shape many book files use, then the PDF's own metadata (via pdfinfo, if installed)."""
    out = {}
    stem = re.sub(r"\.pdf$", "", os.path.basename(filename), flags=re.I).strip()
    info = {}
    try:
        r = subprocess.run(["pdfinfo", "-"], input=data, capture_output=True, timeout=20)
        for line in r.stdout.decode("utf-8", "replace").splitlines():
            k, _, v = line.partition(":")
            info[k.strip()] = v.strip()
    except Exception:
        pass
    if " -- " in stem:
        bits = [b.strip() for b in stem.split(" -- ")]
        out["title"] = re.sub(r"\s+_\s+", ": ", bits[0])
        if len(bits) > 1:
            out["authors"] = [_person(a) for a in re.split(r";|&| and ", bits[1]) if _person(a)]
    t = info.get("Title", "")
    if not out.get("title"):
        out["title"] = t if t and not re.fullmatch(r"(untitled|microsoft word.*|.*\.(docx?|tex|pdf))", t, re.I) else stem.replace("_", " ")
    if not out.get("authors") and info.get("Author"):
        out["authors"] = [_person(a) for a in re.split(r";|&| and ", info["Author"]) if _person(a)]
    y = re.search(r"\b(1[5-9]\d\d|20\d\d)\b", " -- ".join(stem.split(" -- ")[2:])) if " -- " in stem else None
    if y:
        out["date"] = y.group(1) + "-01-01T00:00:00Z"
    return out


def safe_id(pid):
    pid = pid.strip()
    if is_local(pid):
        return pid
    if not re.fullmatch(r"[A-Za-z\-\.]*/?\d{4}\.\d{4,5}(v\d+)?|[a-z\-]+/\d{7}(v\d+)?", pid):
        raise ValueError("bad arXiv id: %r" % pid)
    return pid


def base_id(pid):
    return re.sub(r"v\d+$", "", pid)


def paper_dir(pid):
    d = os.path.join(PAPERS_DIR, base_id(pid).replace("/", "_"))
    os.makedirs(d, exist_ok=True)
    return d


def read_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, obj):
    with open(path, "w") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)


# ----------------------------------------------------------------- arXiv
def http_get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def parse_atom(xml_bytes):
    root = ET.fromstring(xml_bytes)
    out = []
    for e in root.findall(ATOM + "entry"):
        raw_id = e.findtext(ATOM + "id", "")
        if "/abs/" not in raw_id:
            continue
        full = raw_id.split("/abs/")[1]
        m = re.match(r"(.*?)(v\d+)?$", full)
        pid, ver = m.group(1), (m.group(2) or "v1")
        cats = [c.get("term") for c in e.findall(ATOM + "category")]
        prim = e.find(ARXIV_NS + "primary_category")
        out.append({
            "id": pid,
            "version": ver,
            "title": " ".join(e.findtext(ATOM + "title", "").split()),
            "abstract": " ".join(e.findtext(ATOM + "summary", "").split()),
            "authors": [a.findtext(ATOM + "name", "") for a in e.findall(ATOM + "author")],
            "published": e.findtext(ATOM + "published", ""),
            "updated": e.findtext(ATOM + "updated", ""),
            "categories": cats,
            "primary": prim.get("term") if prim is not None else (cats[0] if cats else ""),
            "comment": " ".join((e.findtext(ARXIV_NS + "comment") or "").split()),
        })
    return out


def arxiv_query(search=None, ids=None, max_results=30):
    params = {"start": 0, "max_results": max_results}
    if ids:
        params["id_list"] = ",".join(ids)
    if search:
        params["search_query"] = search
        params["sortBy"] = "submittedDate"
        params["sortOrder"] = "descending"
    url = "https://export.arxiv.org/api/query?" + urllib.parse.urlencode(params)
    return parse_atom(http_get(url))


STOP_WORDS = set("a an and are as at be by for from how in into is it of on or the to via what when with without".split())
# words people add to a title from memory that the real title often lacks
GENERIC_WORDS = set("paper report technical tech survey study model models approach towards toward new novel using based method".split())
_search_cache = {}


def norm_words(t):
    return re.sub(r"[^\w]+", " ", unicodedata.normalize("NFKD", t).lower()).split()


def search_arxiv(q):
    """Papers on arXiv whose title matches q, best match first; forgiving about punctuation, word order and a typo."""
    q = re.sub(r"\s+", " ", q).strip()[:300]
    words = [w for w in norm_words(q) if w not in STOP_WORDS][:10]
    if not words:
        return []
    key = " ".join(words)
    hit = _search_cache.get(key)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    def run(search, n):
        url = "https://export.arxiv.org/api/query?" + urllib.parse.urlencode(
            {"search_query": search, "start": 0, "max_results": n, "sortBy": "relevance"})
        try:
            return parse_atom(http_get(url, timeout=25))
        except Exception as e:
            sys.stderr.write("arXiv search failed: %s\n" % e)
            return []
    found = run(" AND ".join("ti:%s" % w for w in words), 15)       # every word in the title, in any order
    def more(search, n):
        time.sleep(1)  # arXiv API etiquette
        seen = {p["id"] for p in found}
        return [p for p in run(search, n) if p["id"] not in seen]
    core = [w for w in words if w not in GENERIC_WORDS]
    if len(found) < 5 and core and len(core) < len(words):            # "... technical report" the title does not say
        found += more(" AND ".join("ti:%s" % w for w in core), 15)
    if len(found) < 5 and len(words) > 1:                             # a typo or a missing word: any of them
        found += more(" OR ".join("ti:%s" % w for w in words), 40)
    qn = " ".join(norm_words(q))
    titles = {p["id"]: set(norm_words(p["title"])) for p in found}
    has = lambda tw, w: w in tw or any(x.startswith(w) for x in tw)
    # a word that few of the results share (e.g. "minimax") tells more than one most share (e.g. "report")
    weight = {w: 1 / (1 + sum(has(tw, w) for tw in titles.values())) + (0 if w in GENERIC_WORDS else 0.5) for w in words}
    total = sum(weight.values())
    def score(p):
        t = " ".join(norm_words(p["title"]))
        overlap = sum(weight[w] for w in words if has(titles[p["id"]], w)) / total
        return overlap * 3 + difflib.SequenceMatcher(None, qn, t).ratio() + (1 if qn in t else 0)
    found.sort(key=score, reverse=True)
    found = found[:12]
    _search_cache[key] = (time.time(), found)
    return found


KEEP_FIELDS = ("likes", "liked", "bookmarked", "views", "status", "folders", "tags", "added_at", "source", "dismissed", "opened_at",
               "offline")


def sync(search=None, ids=None, max_results=30, tag=None, folder_map=None, source="library"):
    """folder_map: {arxiv_id: [folder names]} applied after fetching."""
    found = []
    if ids:
        for i in range(0, len(ids), 50):  # arXiv id_list batches
            found += arxiv_query(ids=ids[i:i + 50], max_results=50)
            if i + 50 < len(ids):
                time.sleep(3)  # arXiv API etiquette
    else:
        found = arxiv_query(search=search, max_results=max_results)
    folder_map = folder_map or {}
    with _lock:
        db = load_db()
        db.setdefault("folders", [])
        for p in found:
            old = db["papers"].get(p["id"], {})
            for k in KEEP_FIELDS:
                if k in old:
                    p[k] = old[k]
            p.setdefault("likes", 0)
            p.setdefault("views", 0)
            p.setdefault("added_at", int(time.time()))
            p["tags"] = sorted(set(p.get("tags", [])) | ({tag} if tag else set()))
            fs = set(p.get("folders", [])) | set(folder_map.get(p["id"], []))
            p["folders"] = sorted(fs)
            for f in fs:
                if f not in db["folders"]:
                    db["folders"].append(f)
            # "discover" = fetched by the recommender, not yet in your library
            if source == "library" or old.get("source", "discover") == "library" and old:
                p["source"] = "library"
            else:
                p["source"] = old.get("source", "discover")
            p["synced_at"] = int(time.time())
            db["papers"][p["id"]] = p
        save_db(db)
    return found


# ----------------------------------------------------------------- recommendations
def build_recommender(db=None):
    db = db or load_db()
    papers = db["papers"]
    return recommend.Recommender(papers, recommend.load_extras(PAPERS_DIR, papers.keys()))


def refresh_discover():
    rec = build_recommender()
    q = recommend.discover_query(rec)
    if not q:
        return {"fetched": 0, "query": None}
    found = sync(search=q, max_results=40, source="discover")
    with _lock:
        db = load_db()
        db["discover_at"] = int(time.time())
        db["discover_query"] = q
        save_db(db)
    return {"fetched": len(found), "query": q}


def promote(p):
    """Interacting with a discovered paper moves it into your library."""
    p["source"] = "library"


# ----------------------------------------------------------------- library import
ID_RE = re.compile(r"(?<![\d.])(\d{4}\.\d{4,5})(?:v\d+)?(?![\d])")


def ids_in(text):
    out = []
    for m in ID_RE.finditer(str(text)):
        if m.group(1) not in out:
            out.append(m.group(1))
    return out


def parse_library(text, default_folder=None):
    """Turn an exported library into {arxiv_id: [folders]}.

    Accepts:
      * JSON: {"folders": {"Name": [ids|urls|{id..}]}} / {"Name": [...]} /
              [{"id"|"arxiv_id"|"url": ..., "folder"|"folders"|"collection": ...}]
      * Markdown/plain text: lines '# Folder name' start a folder, any arXiv IDs/URLs below go into it
      * BibTeX, CSV, HTML (e.g. a saved library page): every arXiv ID found
    """
    result = {}

    def add(pid, folder):
        lst = result.setdefault(pid, [])
        if folder and folder not in lst:
            lst.append(folder)

    text = text.strip()
    data = None
    if text[:1] in "[{":
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = None
    if data is not None:
        def walk(node, folder):
            if isinstance(node, str):
                for i in ids_in(node):
                    add(i, folder)
            elif isinstance(node, list):
                for x in node:
                    walk(x, folder)
            elif isinstance(node, dict):
                f = node.get("folder") or node.get("collection") or node.get("list")
                fs = node.get("folders") or node.get("collections")
                pid_src = " ".join(str(node.get(k, "")) for k in ("id", "arxiv_id", "arxivId", "paperId", "url", "link", "universal_paper_id"))
                pids = ids_in(pid_src)
                if pids:
                    names = []
                    if isinstance(f, str):
                        names.append(f)
                    if isinstance(fs, list):
                        names += [x if isinstance(x, str) else x.get("name", "") for x in fs]
                    for pid in pids:
                        add(pid, folder)
                        for n in names:
                            if n:
                                add(pid, n)
                    return
                for k, v in node.items():
                    if k in ("folders", "collections", "lists") and isinstance(v, dict):
                        for name, items in v.items():
                            walk(items, name)
                    elif k in ("folders", "collections", "lists") and isinstance(v, list):
                        for fo in v:
                            if isinstance(fo, dict):
                                walk(fo.get("papers") or fo.get("items") or fo.get("ids") or [], fo.get("name") or fo.get("title") or folder)
                    elif isinstance(v, (list, dict)) and k not in ("papers", "items", "ids", "bookmarks"):
                        walk(v, k)
                    else:
                        walk(v, folder)
        walk(data, default_folder)
    else:
        folder = default_folder
        for line in text.splitlines():
            h = re.match(r"^\s*#{1,6}\s+(.+?)\s*$", line)
            if h and not ids_in(h.group(1)):
                folder = h.group(1)
                continue
            for i in ids_in(line):
                add(i, folder)
    return result


def ensure_pdf(pid):
    d = paper_dir(pid)
    path = os.path.join(d, "paper.pdf")
    if is_local(pid):
        if not os.path.exists(path):
            raise RuntimeError("the PDF for this private paper is missing; import it again")
        return path
    if not os.path.exists(path) or os.path.getsize(path) < 1000:
        data = http_get("https://arxiv.org/pdf/" + pid, timeout=120)
        if not data.startswith(b"%PDF"):
            raise RuntimeError("arXiv did not return a PDF for " + pid)
        with open(path + ".part", "wb") as f:
            f.write(data)
        os.replace(path + ".part", path)
    return path


def ensure_tex(pid):
    """Fetch + parse the arXiv LaTeX source once. Returns structure items, or None if no source."""
    if is_local(pid):
        return None
    d = paper_dir(pid)
    sj = os.path.join(d, "structure.json")
    if os.path.exists(sj):
        return read_json(sj, [])
    if os.path.exists(os.path.join(d, "nosrc")):
        return None
    raw = os.path.join(d, "eprint.bin")  # kept compressed, never extracted to disk
    if not os.path.exists(raw):
        data = http_get("https://arxiv.org/e-print/" + pid, timeout=120)
        with open(raw, "wb") as f:
            f.write(data)
    with open(raw, "rb") as f:
        data = f.read()
    try:
        items = texsrc.build(data, d)
    except Exception as e:
        sys.stderr.write("tex parse failed for %s: %s\n" % (pid, e))
        items = None
    if items is None:
        open(os.path.join(d, "nosrc"), "w").close()
    return items


# ----------------------------------------------------------------- Claude Code
CITE_RULES = (
    "Citations: back every factual statement about the paper with a citation in exactly this form: "
    "[[p.N \"verbatim quote\"]] where N is the page number from the '=== Page N ===' marker and the quote is "
    "4-15 consecutive words copied EXACTLY from that page (same words, same order, original language). "
    "The reader app checks every quote against the PDF and turns it into a clickable jump link; a quote that is "
    "not verbatim is flagged to the reader as unverified. Put citations right after the claim they support. "
)

STRUCT_RULES = (
    "Structure: if ./paper_structure.md exists, it is the paper's LaTeX source converted to text with the "
    "official numbering of sections, figures and tables (figure/table captions and LaTeX tables included). Use it "
    "to understand the paper's organisation and to read tables precisely. When you mention a section, figure or "
    "table, write it as a tag: [[sec:3.2]], [[fig:4]], [[tab:2]] (numbers exactly as in paper_structure.md; "
    "appendix sections look like [[sec:A.1]]). The app turns these into links that jump to that place in the PDF. "
    "Always use these tags instead of writing 'Section 3.2' or 'Table 2' as plain text. "
    "Quotes inside [[p.N \"...\"]] must still be copied from paper.txt, because they are checked against the PDF text. "
)

SYSTEM_CHAT = (
    "You are the research assistant inside betaXiv, an arXiv paper reader. In your working directory: "
    "./paper.txt is the full text of the paper split by '=== Page N ===' markers whose numbers match the "
    "PDF viewer's pages; ./paper.pdf is the original PDF (use it only to inspect figures or tables the text "
    "extraction garbles; if paper.txt is missing, read the PDF instead); ./meta.json is metadata.\n"
    "Accuracy rules:\n"
    "1. Never answer about the paper from memory. Before answering, locate the relevant passages in paper.txt "
    "(Grep for key terms, then Read the surrounding lines).\n"
    "2. " + CITE_RULES + "\n"
    "3. If the paper does not state something, say so plainly instead of guessing. If you add background "
    "knowledge that is not in the paper, label it 'Outside the paper:'.\n"
    "4. Copy numbers exactly as the paper writes them and cite where they appear.\n"
    "5. " + STRUCT_RULES + "\n"
    "Use Markdown and LaTeX ($...$, $$...$$) for math. Be concise. Answer in the language the user writes in, "
    "but keep quotes in the paper's original language."
)

SYSTEM_BLOG = (
    "You write the 'Overview' blog post for a paper on betaXiv, an arXiv reader. ./paper.txt holds the full "
    "text split by '=== Page N ===' markers (./paper.pdf is the original; read it if paper.txt is missing). "
    "Read the whole paper first. Then output ONLY the blog post in Markdown, no preamble. Structure: a "
    "one-paragraph TL;DR; '## Background & Motivation'; '## Method' (with key equations in LaTeX $$...$$ where "
    "useful); '## Key Results' (include a Markdown table of headline numbers); '## Why It Matters'; "
    "'## Limitations & Open Questions'. Aim for ~900-1300 words, accurate to the paper, accessible to an ML "
    "grad student. " + CITE_RULES + "Cite each key number and claim, but not inside tables or headings. " + STRUCT_RULES
)


SYSTEM_SKIM = (
    "You help a reader skim a paper on betaXiv. ./paper.txt holds the full text split by '=== Page N ===' "
    "markers. Read it, then pick the sentences that best state the paper's GOAL (problem, aim, contribution), "
    "its METHOD (what they actually do or build) and its RESULTS (main findings, headline numbers). Choose 3-5 "
    "sentences of each type from across the whole paper, not only the abstract. Each quote must be ONE complete "
    "sentence copied character-for-character from paper.txt (fix only line-break hyphenation), and 'page' must be "
    "the page marker it appears under. Output ONLY a JSON array, no prose and no code fence, like: "
    '[{"type":"goal","page":1,"quote":"..."},{"type":"method","page":3,"quote":"..."}]'
)


def _norm(s):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", s).lower())


def abstract_from_text(first_pages):
    """Best-effort abstract for private uploads: the text after an 'Abstract' heading on the first pages."""
    t = "\n".join(first_pages)
    m = re.search(r"(?im)^\s*(?:a\s?b\s?s\s?t\s?r\s?a\s?c\s?t)\b[\s.:\u2014-]*", t)
    if not m:
        return ""
    rest = t[m.end():]
    end = re.search(r"(?im)^\s*(?:(?:1|I)\.?\s+introduction|introduction\s*$|keywords?\b|index terms\b|ccs concepts\b|categories and subject descriptors|pvldb reference format|acm reference format)", rest)
    body = rest[:end.start()] if end else rest[:2500]
    body = re.sub(r"-\n(?=[a-z])", "", body)  # join hyphenated line breaks
    body = re.sub(r"\s+", " ", body).strip()
    return body[:3000] if len(body) > 200 else ""


def page_texts(pid):
    f = os.path.join(paper_dir(pid), "paper.txt")
    if not os.path.exists(f):
        return []
    with open(f) as fh:
        parts = re.split(r"^=== Page (\d+) ===\s*$", fh.read(), flags=re.M)
    return [_norm(parts[i + 1]) for i in range(1, len(parts) - 1, 2)]


def check_skim(pid, items):
    """Keep only quotes that really are in the paper; fix the page when the model got it wrong."""
    pages, out = page_texts(pid), []
    for it in items:
        if not isinstance(it, dict) or it.get("type") not in ("goal", "method", "result"):
            continue
        q = str(it.get("quote", "")).strip()
        n = _norm(q)
        if len(n) < 12:
            continue
        try:
            pg = int(it.get("page") or 0)
        except (TypeError, ValueError):
            pg = 0
        if pages:
            probe = n[:max(40, int(len(n) * 0.6))]
            hits = [i + 1 for i, t in enumerate(pages) if probe in t]
            if not hits:
                continue
            if pg not in hits:
                pg = hits[0]
        out.append({"type": it["type"], "page": pg, "quote": q})
    return out


# Offline the model is small and remembers about 64K tokens, less than a long paper: it must read sparingly
LOCAL_BUDGET = (
    "\n\nYou run on a small model on this computer, with a short memory (about %d tokens), and the paper may be "
    "longer than that. Never read the whole of paper.txt. Grep it for one to three key terms (with a few lines of "
    "context), Read only the line ranges you need (offset and limit, at most 150 lines each), use at most six tool "
    "calls in all, then answer from what you found."
)


def session_here(sid):
    """Whether Claude Code on this machine has this conversation (sessions stay on the machine that ran them)."""
    root = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    sid = re.sub(r"[^\w-]", "", str(sid))
    return bool(sid) and bool(glob.glob(os.path.join(root, "projects", "*", sid + ".jsonl")))


def claude_cmd(system, session_id=None, model=None, add_dirs=()):
    if OFFLINE:
        system += LOCAL_BUDGET % LOCAL_CONTEXT
    cmd = [
        CLAUDE_BIN, "-p",
        "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--append-system-prompt", system,
        "--allowedTools", "Read", "Glob", "Grep",
        "--disallowedTools", "Bash", "Edit", "Write", "WebFetch", "WebSearch", "NotebookEdit",
    ]
    if model or CLAUDE_MODEL:
        cmd += ["--model", model or CLAUDE_MODEL]
    if OFFLINE:  # the local model reads every tool's description on each turn: send only the three it may use
        cmd += ["--tools", "Read,Glob,Grep", "--strict-mcp-config"]
    for extra in add_dirs:
        cmd += ["--add-dir", extra]
    if session_id:
        cmd += ["--resume", session_id]
    return cmd


def run_claude_stream(pid, prompt, system, session_id=None, model=None, add_dirs=(), on_start=None):
    """Yield ('text', str) / ('tool', str) / ('session', id) / ('error', str) / ('done', None)."""
    d = paper_dir(pid)
    ensure_pdf(pid)
    try:
        ensure_tex(pid)
    except Exception as e:
        sys.stderr.write("no LaTeX structure for %s: %s\n" % (pid, e))
    db = load_db()
    meta = db["papers"].get(pid) or db["papers"].get(base_id(pid)) or {"id": pid}
    write_json(os.path.join(d, "meta.json"), meta)
    yield from stream_cmd(claude_cmd(system, session_id, model, add_dirs) + ["--", prompt], d, on_start)


def stream_cmd(cmd, cwd, on_start=None):
    """Run a `claude -p --output-format stream-json --include-partial-messages` command and yield its events.
    If the caller stops early (the reader pressed Stop or went away), the process is ended."""
    try:
        env = claude_env()  # offline: the model on this computer
    except RuntimeError as e:
        yield ("error", str(e))
        return
    proc = subprocess.Popen(local_cmd(cmd), cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                            text=True, bufsize=1, env=env)
    _children.add(proc)
    if on_start:
        on_start(proc)
    try:
        yield from _stream_events(proc)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        _children.discard(proc)


def _stream_events(proc):
    got_text = False
    for line in proc.stdout:
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        t = ev.get("type")
        if t == "system" and ev.get("session_id"):
            yield ("session", ev["session_id"])
        elif t == "stream_event":
            e = ev.get("event", {})
            if e.get("type") == "content_block_delta" and e.get("delta", {}).get("type") == "text_delta":
                got_text = True
                yield ("text", e["delta"]["text"])
            elif e.get("type") == "content_block_start":
                cb = e.get("content_block", {})
                if cb.get("type") == "tool_use":
                    yield ("tool", cb.get("name", "tool"))
                elif cb.get("type") == "text" and got_text:
                    yield ("text", "\n\n")
        elif t == "result":
            if ev.get("session_id"):
                yield ("session", ev["session_id"])
            if ev.get("is_error"):
                yield ("error", str(ev.get("result") or "Claude Code returned an error"))
    proc.wait()
    if proc.returncode not in (0, None) and not got_text and proc.returncode > 0:
        err = proc.stderr.read()[-800:]
        yield ("error", "claude exited %s: %s" % (proc.returncode, err))
    yield ("done", None)


# ----------------------------------------------------------------- side panel (browser extension)
EXPLAIN_MODEL = os.environ.get("BETAXIV_EXPLAIN_MODEL", "haiku")
WEBCHAT_DIR = os.path.join(DATA, "webchat")  # Claude Code keeps the sessions; nothing else is written here


def webchat_cmd(body):
    lang = re.sub(r"[^\w \-()]", "", str(body.get("lang") or ""))[:40] or "Chinese"
    one = lambda k, n: re.sub(r"\s+", " ", str(body.get(k) or "")).strip()[:n]
    quote, context, question = one("quote", 3000), one("context", 1200), one("message", 4000)
    sid = re.sub(r"[^\w-]", "", str(body.get("session_id") or ""))[:80]
    parts = []
    if not sid:
        page = re.sub(r"[ \t]+", " ", str(body.get("page_text") or "")).strip()[:40000]
        parts.append("Web page: %s\nURL: %s" % (one("title", 300), one("url", 1000)))
        if page:
            parts.append('Text of the page:\n"""\n%s\n"""' % page)
    if quote:
        parts.append('The reader selected:\n"""\n%s\n"""' % quote + ('\nAround it: "%s"' % context if context else ""))
    parts.append(question or "Explain the selected text as it is used here: what it means or refers to, and for a term, "
                 "acronym or name, what it is. Keep it short: a few plain sentences.")
    system = ("You help a reader understand the web page they are reading, in a side panel next to it. Answer in %s, "
              "plainly and briefly, using the page text when it helps. Light markdown is fine (bold, lists, `code`); "
              "no headings and no preamble." % lang)
    cmd = [CLAUDE_BIN, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
           "--model", EXPLAIN_MODEL, "--system-prompt", system,
           "--disallowedTools", "Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "NotebookEdit", "Task"]
    if OFFLINE:
        cmd += ["--tools", "", "--strict-mcp-config"]
    if sid:
        cmd += ["--resume", sid]
    return cmd + ["--", "\n\n".join(parts)]


# ----------------------------------------------------------------- web pages
# A blog post or project page with no paper behind it is saved as a PDF by webpage.py (headless
# Chrome rendering the page the way a browser shows it), so reader, chat, skim and overview all work.
def web_id(url):
    return "ax-" + str(uuid.uuid5(uuid.NAMESPACE_URL, url))


def save_web(url):
    u = urllib.parse.urlparse(url)
    if u.scheme not in ("http", "https") or not u.netloc:
        raise ValueError("Only http(s) web pages can be saved")
    pid = web_id(url)
    d = paper_dir(pid)
    try:
        meta = webpage.render(url, os.path.join(d, "paper.pdf"), html_path=os.path.join(d, "page.html"))
    except (OSError, TimeoutError, StopIteration) as e:
        raise RuntimeError("Could not render that page: %s" % e)
    clean = lambda s, k=400: re.sub(r"\s+", " ", htmllib.unescape(str(s or ""))).strip()[:k]
    title = clean(meta.get("title")) or u.netloc + u.path
    authors = [clean(a, 120) for a in re.split(r"\s*(?:,|;| and |·)\s*", meta.get("author", "")) if clean(a, 120)][:30]
    date = meta.get("date", "")
    try:
        date = time.strftime("%Y-%m-%dT00:00:00Z", time.strptime(date[:10], "%Y-%m-%d"))
    except ValueError:
        date = time.strftime("%Y-%m-%dT00:00:00Z")
    host = u.netloc.lower().removeprefix("www.")
    with _lock:
        db = load_db()
        old = db["papers"].get(pid, {})
        p = {"id": pid, "version": "", "title": title, "abstract": clean(meta.get("description"), 4000),
             "authors": authors, "published": date, "updated": date, "categories": ["web"], "primary": "web",
             "comment": "Web page saved from " + host, "local": True, "url": url}
        for k in KEEP_FIELDS:
            if k in old:
                p[k] = old[k]
        p.setdefault("likes", 0)
        p.setdefault("views", 0)
        p.setdefault("added_at", int(time.time()))
        p.setdefault("tags", [])
        p.setdefault("folders", [])
        p["source"] = "library"
        p["bookmarked"] = True
        p["synced_at"] = int(time.time())
        db["papers"][pid] = p
        save_db(db)
    for stale in ("paper.txt", "skim.json", "blog.md"):  # re-saving a page refreshes what was derived from it
        try:
            os.remove(os.path.join(d, stale))
        except OSError:
            pass
    return p


# ----------------------------------------------------------------- live web view
# Saved web pages are shown live, with their own scripts, from a second local port. Being another
# origin, page scripts cannot read betaXiv or call its API (POSTs from other origins are refused).
# A small bridge script (static/bridge.js) talks to the reader with postMessage only.
WEB_PORT = 0
READER_ORIGINS = []
BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"


def live_page(pid):
    """The page's current HTML from its site (or the saved copy when offline), with the bridge injected."""
    p = load_db()["papers"].get(pid) or {}
    url = p.get("url")
    if not url:
        raise KeyError(pid)
    html, live = None, True
    try:
        req = urllib.request.Request(url, headers={"User-Agent": BROWSER_UA, "Accept": "text/html,*/*", "Accept-Encoding": "identity"})
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read(20_000_000)
            cs = r.headers.get_content_charset() or (re.search(rb'<meta[^>]+charset=["\']?([\w-]+)', raw[:4096], re.I) or [None, b"utf-8"])[1].decode()
            html = raw.decode(cs, "replace")
            url = r.geturl()
    except Exception as e:
        sys.stderr.write("live page %s unavailable (%s), using the saved copy\n" % (url, e))
        live = False
        f = os.path.join(paper_dir(pid), "page.html")
        if not os.path.exists(f):
            raise
        html = open(f, encoding="utf-8").read()
    html = re.sub(r'<meta[^>]+http-equiv=["\']?(content-security-policy|refresh)[^>]*>', "", html, flags=re.I)
    bridge = open(os.path.join(STATIC, "bridge.js"), encoding="utf-8").read().replace("__BX_PARENTS__", json.dumps(READER_ORIGINS))
    inject = ("" if re.search(r"<base\s", html, re.I) or not live else '<base href="%s">' % htmllib.escape(url)) + "<script>" + bridge + "</script>"
    m = re.search(r"<head[^>]*>", html, re.I)
    return html[:m.end()] + inject + html[m.end():] if m else inject + html


class WebViewHandler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        pid = urllib.parse.urlparse(self.path).path.strip("/")
        try:
            data = live_page(safe_id(pid)).encode("utf-8")
        except Exception:
            self.send_error(404, "No saved web page with that id")
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "frame-ancestors " + " ".join(READER_ORIGINS))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.send_error(405)


# ----------------------------------------------------------------- phone (Tailscale)
# The server only listens on this Mac (127.0.0.1). To read on your phone, `tailscale serve` passes requests from
# your own tailnet to it over HTTPS. Such requests carry another Host name, and are let in only with the pairing
# token: once from the QR code (?k=...), then from a cookie.
TOKEN_FILE = os.path.join(DATA, "mobile_token")
PAIR_COOKIE = "bx_pair"


def pair_token(new=False):
    if not new and os.path.exists(TOKEN_FILE):
        t = open(TOKEN_FILE).read().strip()
        if t:
            return t
    t = secrets.token_urlsafe(24)
    os.makedirs(DATA, exist_ok=True)
    with open(TOKEN_FILE, "w") as f:
        f.write(t)
    os.chmod(TOKEN_FILE, 0o600)
    return t


# Tailscale's own Mac app needs a VPN extension, which a managed Mac may not allow. The open-source tailscaled can
# instead run as you, in userspace mode, with its socket here (see the README); then the CLI must be pointed at it.
TS_USER_DIR = os.path.expanduser("~/Library/Application Support/betaxiv-tailscale" if sys.platform == "darwin" else "~/.local/share/betaxiv-tailscale")
TS_USER_SOCKET = os.environ.get("TAILSCALE_SOCKET") or os.path.join(TS_USER_DIR, "tailscaled.sock")


def tailscale_bin():
    """The tailscale command to run, as a list (with --socket when a userspace tailscaled is running)."""
    if os.path.exists(TS_USER_SOCKET):  # the open-source CLI (the Mac app's own one ignores --socket)
        for b in ("/opt/homebrew/bin/tailscale", "/usr/local/opt/tailscale/bin/tailscale", "/home/linuxbrew/.linuxbrew/bin/tailscale",
                  os.path.expanduser("~/.local/bin/tailscale")):
            if os.path.exists(b):
                return [b, "--socket=" + TS_USER_SOCKET]
    for b in (shutil.which("tailscale"), "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
        if b and os.path.exists(b):
            return [b]
    return None


def tailscale_info(port):
    """What the phone setup window needs: is Tailscale here and signed in, and is betaXiv shared on the tailnet."""
    b = tailscale_bin()
    if not b:
        return {"installed": False}
    def run(*args):
        try:
            r = subprocess.run([*b, *args], capture_output=True, text=True, timeout=15, stdin=subprocess.DEVNULL)
            return r.returncode, r.stdout, r.stderr
        except Exception as e:
            return 1, "", str(e)
    code, out, err = run("status", "--json")
    try:
        st = json.loads(out)
    except Exception:
        return {"installed": True, "running": False, "error": (err or out).strip()[:300]}
    me = st.get("Self") or {}
    dns = (me.get("DNSName") or "").rstrip(".")
    info = {"installed": True, "running": st.get("BackendState") == "Running", "state": st.get("BackendState"),
            "dns": dns, "ips": me.get("TailscaleIPs") or []}
    code, out, err = run("serve", "status", "--json")
    serving = False
    try:
        cfg = json.loads(out or "{}")
        serving = any(("127.0.0.1:%d" % port) in json.dumps(v) or ("localhost:%d" % port) in json.dumps(v)
                      for v in (cfg.get("Web") or {}).values())
    except Exception:
        pass
    info["serving"] = serving
    return info


SHARE_FLAG = os.path.join(DATA, "mobile_shared")  # present while you want the phone to reach betaXiv


def tailscale_serve(port, on=True):
    if on:
        open(SHARE_FLAG, "w").close()
    elif os.path.exists(SHARE_FLAG):
        os.remove(SHARE_FLAG)
    b = tailscale_bin()
    if not b:
        return {"ok": False, "error": "Tailscale is not installed"}
    args = ["serve", "--bg", str(port)] if on else ["serve", "--https=443", "off"]
    try:
        r = subprocess.run([*b, *args], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "tailscale serve did not answer. It may be waiting for you to enable HTTPS in the Tailscale admin console."}
    out = (r.stdout + "\n" + r.stderr).strip()
    return {"ok": r.returncode == 0, "output": out[-1500:]}


# ----------------------------------------------------------------- HTTP
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        self._pair_cookie = None
        super().__init__(*a, directory=STATIC, **kw)

    def end_headers(self):
        # static app files: always revalidate so edits show up without a hard reload
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        if getattr(self, "_pair_cookie", None):
            self.send_header("Set-Cookie", "%s=%s; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax" % (PAIR_COOKIE, self._pair_cookie))
            self._pair_cookie = None
        super().end_headers()

    # -- who is asking: the desktop on this Mac, or a paired phone
    def is_desktop(self):
        """You, on this computer (or through your SSH tunnel). On a shared machine only the owner-only socket counts:
        anyone logged in there can reach 127.0.0.1."""
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]")
        if host not in ("localhost", "127.0.0.1", "::1"):
            return False
        if isinstance(self.server, UnixHTTPServer):
            return True
        return not SHARED_HOST and self.client_address[0] in ("127.0.0.1", "::1")

    def address_string(self):
        return self.client_address[0] if isinstance(self.client_address, tuple) and self.client_address else "socket"

    def paired(self):
        c = self.headers.get("Cookie") or ""
        m = re.search(r"(?:^|;\s*)%s=([\w-]+)" % PAIR_COOKIE, c)
        return bool(m) and hmac.compare_digest(m.group(1), pair_token())

    def own_origin(self, o):
        """A POST from the page's own site (the phone app on its Tailscale name)."""
        return bool(o) and self.paired() and urllib.parse.urlparse(o).netloc == (self.headers.get("Host") or "")

    def gate(self):
        """True if the request may go on. A phone gets in with ?k=<token> once; that sets a cookie."""
        if self.is_desktop() or self.paired():
            return True
        k = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("k", [""])[0]
        if k and hmac.compare_digest(k, pair_token()):
            self._pair_cookie = k
            return True
        body = ("<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>betaXiv</title>"
                "<body style='font:16px -apple-system,sans-serif;padding:32px;max-width:520px;margin:auto;color:#27272a'>"
                "<h2>Pair this device first</h2><p>On your Mac, open betaXiv and click <b>Phone</b> in the top bar. "
                "Scan the QR code with this phone, or open the link it shows.</p></body>").encode()
        self.send_response(401)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return False

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # -- helpers
    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def sse_start(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

    def sse(self, event, data):
        self.wfile.write(("event: %s\ndata: %s\n\n" % (event, json.dumps(data, ensure_ascii=False))).encode())
        self.wfile.flush()

    # -- routes
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        path, q = u.path, urllib.parse.parse_qs(u.query)
        if not self.gate():
            return
        try:
            m = re.fullmatch(r"/vendor/([\w.-]+)/(.+)", path)
            if m:
                try:
                    f = vendor_file(m.group(1), m.group(2))
                except ValueError:
                    return self.send_error(404)
                except OSError:
                    return self.send_error(503, "offline, and this file is not kept here yet")
                with open(f, "rb") as fh:
                    data = fh.read()
                self.send_response(200)
                self.send_header("Content-Type", VENDOR_TYPES[os.path.splitext(f)[1]])
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "public, max-age=31536000, immutable")  # versioned paths
                self.end_headers()
                self.wfile.write(data)
                return
            if path == "/m":
                self.send_response(302)
                self.send_header("Location", "/m/" + ("?" + u.query if u.query else ""))
                self.end_headers()
                return
            if path == "/m/manifest.webmanifest":
                # opened from the home screen, the app starts with the token, so it pairs itself again if needed
                start = "/m/?k=" + pair_token() if self.paired() or self._pair_cookie else "/m/"
                return self.send_json({"name": "betaXiv", "short_name": "betaXiv", "start_url": start, "scope": "/m/",
                                       "display": "standalone", "background_color": "#ffffff", "theme_color": "#ffffff",
                                       "icons": [{"src": "/apple-touch-icon.png", "sizes": "180x180", "type": "image/png"}]})
            if path == "/api/mobile":
                if not self.is_desktop():
                    return self.send_json({"error": "only from this Mac"}, 403)
                return self.send_json({"token": pair_token(), "port": HTTP_PORT,
                                       "tailscale": tailscale_info(HTTP_PORT)})
            if path == "/api/webnotes":
                o = self.headers.get("Origin")
                if o and o not in READER_ORIGINS and o not in EXTENSION_ORIGINS:
                    return self.send_json({"error": "cross-origin request refused"}, 403)
                if q.get("url"):
                    return self.send_json(read_json(webnotes_file(q["url"][0]), {"url": q["url"][0], "items": []}))
                pages = [read_json(os.path.join(WEBNOTES, n), {}) for n in sorted(os.listdir(WEBNOTES))] if os.path.isdir(WEBNOTES) else []
                return self.send_json([{"url": p.get("url"), "title": p.get("title", ""), "count": len(p.get("items", [])),
                                        "updated": p.get("updated", 0)} for p in pages if p.get("items")])
            if path == "/api/offline/list":
                if not self.is_desktop():
                    return self.send_json({"error": "only from your own computer"}, 403)
                return self.send_json(offline_list())
            m = re.fullmatch(r"/api/offline/file/([^/]+)/([a-z_]+\.[a-z]+)", path)
            if m:  # one file of a paper marked Available offline, for the Mac to keep
                if not self.is_desktop():
                    return self.send_json({"error": "only from your own computer"}, 403)
                pid, name = safe_id(urllib.parse.unquote(m.group(1))), m.group(2)
                if name not in OFFLINE_FILES or not load_db()["papers"].get(pid, {}).get("offline"):
                    return self.send_error(404)
                f = os.path.join(paper_dir(pid), name)
                if not os.path.exists(f):
                    return self.send_error(404)
                with open(f, "rb") as fh:
                    data = fh.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                return self.wfile.write(data)
            if path == "/api/status":
                return self.send_json({"offline": OFFLINE, "model": model_state() if OFFLINE else "off"})
            if path == "/api/models":
                if OFFLINE:  # every choice is the model on this computer
                    return self.send_json({m: {"id": os.path.basename(LOCAL_MODEL), "label": LOCAL_LABEL + " · on this Mac"}
                                           for m in MODE_MODEL})
                for m in MODE_MODEL:
                    if m not in _models:
                        probe_model(m)
                return self.send_json({m: {"id": _models.get(m, ""), "label": model_label(_models.get(m, ""))} for m in MODE_MODEL})
            if path == "/api/search":
                found = search_arxiv((q.get("q") or [""])[0])
                db = load_db()["papers"]
                return self.send_json([{**p, "in_library": db.get(p["id"], {}).get("source") == "library"} for p in found])
            if path == "/api/papers":
                db = load_db()
                lib = [p for p in db["papers"].values() if p.get("source", "library") == "library"]
                now = time.time()
                for p in lib:
                    p["hot"] = round(recommend.hot_score(p, now), 5)
                return self.send_json(sorted(lib, key=lambda p: p["published"], reverse=True))
            if path == "/api/recommend":
                db = load_db()
                rec = build_recommender(db)
                if not rec.has_profile():
                    return self.send_json({"cold": True, "items": [], "interests": []})
                items = []
                for r in rec.for_you(limit=int(q.get("limit", ["40"])[0])):
                    p = dict(db["papers"][r["id"]])
                    p.update(rec=r)
                    items.append(p)
                return self.send_json({"cold": False, "items": items, "interests": rec.top_terms(12),
                                       "categories": rec.top_categories(3), "discover_at": db.get("discover_at"),
                                       "discover_query": db.get("discover_query")})
            m = re.fullmatch(r"/api/brief/(.+)", path)
            if m:  # what betaXiv knows about a paper, for the extension's card on arXiv; changes nothing
                return self.send_json(brief(safe_id(m.group(1))))
            m = re.fullmatch(r"/api/paper/(.+)/structure", path)
            if m:
                try:
                    items = ensure_tex(safe_id(m.group(1)))
                except Exception as e:
                    return self.send_json({"available": False, "items": [], "error": str(e)})
                return self.send_json({"available": items is not None, "items": items or []})
            m = re.fullmatch(r"/api/similar/(.+)", path)
            if m:
                pid = safe_id(m.group(1))
                db = load_db()
                rec = build_recommender(db)
                out = []
                for s in rec.similar(pid, k=int(q.get("k", ["6"])[0])):
                    p = db["papers"][s["id"]]
                    out.append({"id": p["id"], "title": p["title"], "authors": p["authors"][:3], "published": p["published"],
                                "sim": s["sim"], "source": p.get("source", "library")})
                return self.send_json(out)
            if path == "/api/folders":
                return self.send_json(load_db().get("folders", []))
            m = re.fullmatch(r"/api/paper/(.+)", path)
            if m:
                pid = safe_id(m.group(1))
                with _lock:
                    db = load_db()
                    p = db["papers"].get(pid)
                    if p:
                        p["views"] = p.get("views", 0) + 1
                        p["opened_at"] = int(time.time())
                        promote(p)
                        save_db(db)
                if not p:
                    sync(ids=[pid])
                    p = load_db()["papers"].get(base_id(pid))
                if not p:
                    return self.send_json({"error": "not found"}, 404)
                d = paper_dir(pid)
                p = dict(p)
                p["has_blog"] = os.path.exists(os.path.join(d, "blog.md"))
                p["has_web"] = bool(p.get("url")) and os.path.exists(os.path.join(d, "page.html"))
                if p["has_web"] and WEB_PORT:
                    host = (self.headers.get("Host") or "localhost").rsplit(":", 1)[0]
                    p["web_origin"] = "http://%s:%d" % (host if host in ("localhost", "127.0.0.1") else "localhost", WEB_PORT)
                p["comments"] = read_json(os.path.join(d, "comments.json"), [])
                p["chat"] = chat_summary(read_json(os.path.join(d, "chat.json"), {"messages": []}))
                p["annotations"] = read_json(os.path.join(d, "annotations.json"), [])
                p["position"] = read_json(os.path.join(d, "position.json"), None)  # where you left off reading
                p["has_text"] = os.path.exists(os.path.join(d, "paper.txt"))
                nf = os.path.join(d, "notes.md")
                p["notes_text"] = open(nf).read() if os.path.exists(nf) else ""
                return self.send_json(p)
            m = re.fullmatch(r"/api/web/(.+)", path)
            if m:  # the saved copy of a web page, shown in a sandboxed iframe; scripts can never run in it
                f = os.path.join(paper_dir(safe_id(m.group(1))), "page.html")
                if not os.path.exists(f):
                    return self.send_json({"error": "no saved page"}, 404)
                with open(f, "rb") as fh:
                    data = fh.read()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Content-Security-Policy", "script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; frame-ancestors 'self'")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                return self.wfile.write(data)
            m = re.fullmatch(r"/api/pdf/(.+)", path)
            if m:
                pdf = ensure_pdf(safe_id(m.group(1)))
                st = os.stat(pdf)  # a re-saved web page or re-imported upload must not be served from cache
                etag = '"%x-%x"' % (int(st.st_mtime), st.st_size)
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.end_headers()
                    return
                # byte ranges let PDF.js show the first pages before the whole file arrives (slow links, phones)
                size, start, end = st.st_size, 0, st.st_size - 1
                rm = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
                partial = bool(rm and (rm.group(1) or rm.group(2)) and self.headers.get("If-Range", etag) == etag)
                if partial:
                    if rm.group(1):
                        start, end = int(rm.group(1)), min(int(rm.group(2) or size - 1), size - 1)
                    else:
                        start = max(0, size - int(rm.group(2)))
                    if start > end:
                        self.send_response(416)
                        self.send_header("Content-Range", "bytes */%d" % size)
                        self.end_headers()
                        return
                with open(pdf, "rb") as f:
                    f.seek(start)
                    data = f.read(end - start + 1)
                self.send_response(206 if partial else 200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Accept-Ranges", "bytes")
                if partial:
                    self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("ETag", etag)
                self.end_headers()
                return self.wfile.write(data)
            m = re.fullmatch(r"/api/skim/(.+)", path)
            if m:
                pid = safe_id(m.group(1))
                f = os.path.join(paper_dir(pid), "skim.json")
                if os.path.exists(f) and not q.get("regen"):
                    return self.send_json({"items": read_json(f, []), "cached": True})
                if not q.get("run"):
                    return self.send_json({"items": None})
                return self.stream_skim(pid, f)
            m = re.fullmatch(r"/api/blog/(.+)", path)
            if m:
                pid = safe_id(m.group(1))
                f = os.path.join(paper_dir(pid), "blog.md")
                if os.path.exists(f) and not q.get("regen"):
                    with open(f) as fh:
                        return self.send_json({"markdown": fh.read(), "cached": True})
                return self.stream_blog(pid, f)
            if path.startswith("/api/"):
                return self.send_json({"error": "no route"}, 404)
            if path.startswith("/abs/") or path == "/bookmarks":
                self.path = "/index.html"
            return super().do_GET()
        except (BrokenPipeError, ConnectionResetError):  # the client went away (PDF.js cancels requests)
            pass
        except Exception as e:
            try:
                self.send_json({"error": str(e)}, 500)
            except Exception:
                pass

    def cors_origin(self):
        o = self.headers.get("Origin", "")
        return o if o in UPLOAD_ORIGINS else None

    def do_OPTIONS(self):
        if not self.gate():
            return
        path = urllib.parse.urlparse(self.path).path
        o = self.cors_origin()
        if path != "/api/upload-private" or not o:
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", o)
        self.send_header("Access-Control-Allow-Methods", "POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")
        self.end_headers()

    def upload_private(self, own=False):
        """Raw PDF body + ?meta=<json>.
        own=False: sent by the bookmarklet from the user's own alphaXiv tab (CORS allowlist).
        own=True: a PDF from your computer, uploaded from the reader itself (same origin)."""
        o = self.headers.get("Origin", "") if own else self.cors_origin()
        if own and o not in READER_ORIGINS:
            o = None
        def reply(obj, code=200):
            body = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            if o:
                self.send_header("Access-Control-Allow-Origin", o)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(body)
        if not o:
            return reply({"error": "origin not allowed"}, 403)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_UPLOAD:
            return reply({"error": "bad size"}, 413)
        data = self.rfile.read(n)
        if not data.startswith(b"%PDF"):
            return reply({"error": "not a PDF"}, 400)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        meta = json.loads((q.get("meta") or ["{}"])[0])
        if own:
            # same file -> same id, so uploading it twice does not make a duplicate
            pid = "ax-" + str(uuid.uuid5(uuid.NAMESPACE_OID, "pdf:" + hashlib.sha256(data).hexdigest()))
            meta = {**pdf_meta(data, str(meta.get("filename", ""))), **{k: v for k, v in meta.items() if v and k != "filename"}}
        else:
            pid = safe_id("ax-" + str(meta.get("uuid", "")).lower())
        d = paper_dir(pid)
        with open(os.path.join(d, "paper.pdf.part"), "wb") as f:
            f.write(data)
        os.replace(os.path.join(d, "paper.pdf.part"), os.path.join(d, "paper.pdf"))
        clean = lambda s, k=400: re.sub(r"\s+", " ", str(s or "")).strip()[:k]
        date = clean(meta.get("date"), 40) or time.strftime("%Y-%m-%dT00:00:00Z")
        folders = [clean(f, 80) for f in (meta.get("folders") or []) if clean(f, 80)]
        status = meta.get("status") if meta.get("status") in ("to-read", "reading", "read") else None
        with _lock:
            db = load_db()
            db.setdefault("folders", [])
            old = db["papers"].get(pid, {})
            p = {"id": pid, "version": "", "title": clean(meta.get("title")) or "Untitled upload",
                 "abstract": clean(meta.get("abstract"), 4000), "authors": [clean(a, 120) for a in (meta.get("authors") or [])][:60],
                 "published": date, "updated": date, "categories": [], "primary": "private",
                 "comment": "Uploaded from your computer" if own else "Private upload imported from alphaXiv", "local": True}
            for k in KEEP_FIELDS:
                if k in old:
                    p[k] = old[k]
            p.setdefault("likes", 0)
            p.setdefault("views", 0)
            p.setdefault("added_at", int(time.time()))
            p.setdefault("tags", [])
            p["folders"] = sorted(set(p.get("folders", [])) | set(folders))
            for f in p["folders"]:
                if f not in db["folders"]:
                    db["folders"].append(f)
            if status:
                p["status"] = status
            p["source"] = "library"
            p["bookmarked"] = True
            p["synced_at"] = int(time.time())
            db["papers"][pid] = p
            save_db(db)
        return reply({"ok": True, "id": pid, "bytes": n})

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        o = self.headers.get("Origin")
        if not self.gate():
            return
        if o and o in EXTENSION_ORIGINS and path not in EXTENSION_PATHS:
            return self.send_json({"error": "not allowed for the extension"}, 403)
        if path.startswith("/api/mobile/"):
            if not self.is_desktop() or (o and o not in READER_ORIGINS):
                return self.send_json({"error": "only from this Mac"}, 403)
            port = HTTP_PORT
            if path == "/api/mobile/unpair":
                pair_token(new=True)
                return self.send_json({"ok": True, "token": pair_token()})
            if path in ("/api/mobile/serve", "/api/mobile/unserve"):
                r = tailscale_serve(port, on=path.endswith("/serve"))
                r["tailscale"] = tailscale_info(port)
                return self.send_json(r)
        if o and self.own_origin(o) and path not in ("/api/upload-private", "/api/upload-pdf"):
            o = None  # the phone app, on its own site
        if o and o not in READER_ORIGINS and o not in EXTENSION_ORIGINS and path != "/api/upload-private":
            # another site (or a web page shown in the reader) tried to call the API from the browser
            return self.send_json({"error": "cross-origin request refused"}, 403)
        if path in ("/api/upload-private", "/api/upload-pdf"):
            try:
                return self.upload_private(own=path == "/api/upload-pdf")
            except Exception as e:
                try:
                    self.send_json({"error": str(e)}, 500)
                except Exception:
                    pass
                return
        try:
            body = self.body_json()
            if path == "/api/save":
                return self.send_json(save_paper(body))
            if path == "/api/merge":
                if not self.is_desktop():
                    return self.send_json({"error": "only from your own computer"}, 403)
                return self.send_json(merge_in(body))
            if path == "/api/sync":
                raw = [i for i in re.split(r"[\s,]+", body.get("ids", "")) if i.strip()]
                ids = [safe_id(re.sub(r"^(https?://)?(www\.)?(arxiv|alphaxiv)\.org/(abs|pdf|overview)/", "", i).removesuffix(".pdf")) for i in raw]
                search = body.get("query") or (None if ids else DEFAULT_SYNC_QUERY)
                found = sync(search=search, ids=ids or None, max_results=int(body.get("max", 30)), tag=body.get("tag"))
                return self.send_json({"synced": len(found), "ids": [p["id"] for p in found]})
            if path == "/api/add-web":
                try:
                    p = save_web(str(body.get("url", "")).strip())
                except (ValueError, RuntimeError, subprocess.TimeoutExpired) as e:
                    return self.send_json({"error": str(e)}, 400)
                return self.send_json({"ok": True, "id": p["id"], "title": p["title"]})
            if path == "/api/webnotes":
                try:
                    return self.send_json(webnotes_edit(body))
                except ValueError as e:
                    return self.send_json({"error": str(e)}, 400)
            if path == "/api/webchat":
                return self.stream_webchat(body)
            if path == "/api/translate":
                try:
                    t = translate(str(body.get("text", "")), str(body.get("lang") or "Chinese"), str(body.get("context") or ""))
                except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
                    return self.send_json({"error": str(e) or "translation failed"}, 502)
                return self.send_json({"text": t})
            if path == "/api/import":
                fmap = parse_library(body.get("text", ""), (body.get("folder") or "").strip() or None)
                for extra in body.get("extra_ids") or []:  # library papers that sit in no folder
                    for i in ids_in(str(extra)):
                        fmap.setdefault(i, [])
                if not fmap:
                    return self.send_json({"error": "No arXiv IDs found in the imported data."}, 400)
                found = sync(ids=list(fmap), folder_map=fmap)
                got = {p["id"] for p in found}
                status = {k: v for k, v in (body.get("status") or {}).items() if v in ("to-read", "reading", "read")}
                with _lock:  # an imported library is a set of bookmarks
                    db = load_db()
                    for k in got:
                        if k in db["papers"]:
                            db["papers"][k]["bookmarked"] = True
                    for k, v in status.items():
                        p = db["papers"].get(k) or db["papers"].get(base_id(k))
                        if p:
                            p["status"] = v
                    save_db(db)
                return self.send_json({"synced": len(got), "found": len(fmap), "status_set": len(status),
                                       "missing": [i for i in fmap if i not in got],
                                       "folders": sorted({f for fs in fmap.values() for f in fs})})
            if path == "/api/folders":
                act, name = body.get("action"), (body.get("name") or "").strip()[:80]
                with _lock:
                    db = load_db()
                    fl = db.setdefault("folders", [])
                    if act == "create" and name and name not in fl:
                        fl.append(name)
                    elif act == "delete":
                        db["folders"] = [f for f in fl if f != name]
                        for p in db["papers"].values():
                            p["folders"] = [f for f in p.get("folders", []) if f != name]
                    elif act == "rename":
                        new = (body.get("to") or "").strip()[:80]
                        if new:
                            db["folders"] = [new if f == name else f for f in fl]
                            for p in db["papers"].values():
                                p["folders"] = [new if f == name else f for f in p.get("folders", [])]
                    save_db(db)
                return self.send_json(db["folders"])
            m = re.fullmatch(r"/api/paper/(.+)/meta", path)
            if m:
                pid = safe_id(m.group(1))
                with _lock:
                    db = load_db()
                    p = db["papers"][pid]
                    promote(p)
                    if "status" in body:
                        p["status"] = body["status"] if body["status"] in ("", "to-read", "reading", "read") else ""
                    if "folders" in body:
                        p["folders"] = sorted({str(f)[:80] for f in body["folders"]})
                        for f in p["folders"]:
                            if f not in db.setdefault("folders", []):
                                db["folders"].append(f)
                    if "tags" in body:
                        p["tags"] = sorted({str(t).strip()[:40] for t in body["tags"] if str(t).strip()})
                    save_db(db)
                return self.send_json(p)
            if path == "/api/discover":
                return self.send_json(refresh_discover())
            m = re.fullmatch(r"/api/paper/(.+)/dismiss", path)
            if m:
                pid = safe_id(m.group(1))
                with _lock:
                    db = load_db()
                    p = db["papers"][pid]
                    p["dismissed"] = not p.get("dismissed", False)
                    save_db(db)
                return self.send_json(p)
            m = re.fullmatch(r"/api/paper/(.+)/text", path)
            if m:
                pages = [str(t) for t in body.get("pages", [])][:2000]
                txt = "".join("=== Page %d ===\n%s\n\n" % (i + 1, t.strip()) for i, t in enumerate(pages))
                if 0 < len(txt) < 20_000_000:
                    pid = safe_id(m.group(1))
                    with open(os.path.join(paper_dir(pid), "paper.txt"), "w") as f:
                        f.write(txt)
                    if is_local(pid):  # private uploads come without an abstract
                        with _lock:
                            db = load_db()
                            p = db["papers"].get(pid)
                            if p is not None and len(p.get("abstract") or "") < 40:
                                p["abstract"] = abstract_from_text(pages[:2])
                                save_db(db)
                return self.send_json({"ok": True, "pages": len(pages)})
            m = re.fullmatch(r"/api/paper/(.+)/annotations", path)
            if m:
                pid = safe_id(m.group(1))
                f = os.path.join(paper_dir(pid), "annotations.json")
                with _lock:
                    anns = read_json(f, [])
                    act = body.get("action", "add")
                    if act == "add":
                        anns.append({
                            "id": "a%d" % int(time.time() * 1000), "page": int(body["page"]),
                            "rects": body.get("rects", [])[:200], "text": body.get("text", "")[:3000],
                            "color": body.get("color", "yellow"), "note": body.get("note", "")[:5000],
                            "ts": int(time.time()),
                        })
                    elif act == "update":
                        for a in anns:
                            if a["id"] == body.get("id"):
                                for k in ("note", "color"):
                                    if k in body:
                                        a[k] = body[k]
                    elif act == "delete":
                        anns = [a for a in anns if a["id"] != body.get("id")]
                    write_json(f, anns)
                return self.send_json(anns)
            m = re.fullmatch(r"/api/paper/(.+)/position", path)
            if m:  # where you left off reading, on any device: page, and how far down it (0–1)
                pid = safe_id(m.group(1))
                try:
                    pos = {"page": max(1, int(body.get("page") or 1)),
                           "frac": round(min(1.0, max(0.0, float(body.get("frac") or 0))), 4), "t": int(time.time())}
                except (TypeError, ValueError):
                    return self.send_json({"error": "bad position"}, 400)
                f = os.path.join(paper_dir(pid), "position.json")
                write_json(f + ".tmp", pos)
                os.replace(f + ".tmp", f)
                return self.send_json(pos)
            m = re.fullmatch(r"/api/paper/(.+)/offline", path)
            if m:  # Available offline: the Mac keeps a copy for local mode
                pid = safe_id(m.group(1))
                with _lock:
                    db = load_db()
                    p = db["papers"][pid]
                    promote(p)
                    p["offline"] = bool(body.get("on", not p.get("offline")))
                    save_db(db)
                if p["offline"] and not pid.startswith("web-"):
                    threading.Thread(target=lambda: ensure_pdf(pid), daemon=True).start()
                return self.send_json(p)
            m = re.fullmatch(r"/api/paper/(.+)/(like|bookmark)", path)
            if m:
                pid, act = safe_id(m.group(1)), m.group(2)
                with _lock:
                    db = load_db()
                    p = db["papers"][pid]
                    promote(p)
                    if act == "like":
                        p["liked"] = not p.get("liked", False)
                        p["likes"] = max(0, p.get("likes", 0) + (1 if p["liked"] else -1))
                    else:
                        p["bookmarked"] = not p.get("bookmarked", False)
                    save_db(db)
                return self.send_json(p)
            m = re.fullmatch(r"/api/paper/(.+)/comments", path)
            if m:
                pid = safe_id(m.group(1))
                f = os.path.join(paper_dir(pid), "comments.json")
                with _lock:
                    cs = read_json(f, [])
                    c = {
                        "id": "c%d" % int(time.time() * 1000),
                        "author": (body.get("author") or "You")[:60],
                        "text": body.get("text", "")[:5000],
                        "quote": body.get("quote", "")[:1000],
                        "page": body.get("page"),
                        "parent": body.get("parent"),
                        "votes": 0,
                        "ts": int(time.time()),
                    }
                    cs.append(c)
                    write_json(f, cs)
                return self.send_json(cs)
            m = re.fullmatch(r"/api/paper/(.+)/comments/(c\d+)/vote", path)
            if m:
                pid = safe_id(m.group(1))
                f = os.path.join(paper_dir(pid), "comments.json")
                with _lock:
                    cs = read_json(f, [])
                    for c in cs:
                        if c["id"] == m.group(2):
                            c["votes"] += int(body.get("delta", 1))
                    write_json(f, cs)
                return self.send_json(cs)
            m = re.fullmatch(r"/api/paper/(.+)/notes", path)
            if m:
                with open(os.path.join(paper_dir(safe_id(m.group(1))), "notes.md"), "w") as fh:
                    fh.write(str(body.get("text", ""))[:200000])
                return self.send_json({"ok": True})
            m = re.fullmatch(r"/api/chat/(.+)/stop", path)
            if m:
                proc = _chat_procs.get(safe_id(m.group(1)))
                if proc and proc.poll() is None:
                    proc.kill()
                return self.send_json({"ok": True})
            m = re.fullmatch(r"/api/chat/(.+)/reset", path)
            if m:  # New chat: the current conversation goes into the history
                cf = os.path.join(paper_dir(safe_id(m.group(1))), "chat.json")
                with _lock:
                    chat = archive_current(read_json(cf, {"messages": []}))
                    write_json(cf, chat)
                return self.send_json(chat_summary(chat))
            m = re.fullmatch(r"/api/chat/(.+)/(open|forget)", path)
            if m:  # open an earlier conversation (the current one goes into the history), or delete one
                cf = os.path.join(paper_dir(safe_id(m.group(1))), "chat.json")
                cid = str(body.get("id") or "")
                with _lock:
                    chat = read_json(cf, {"messages": []})
                    arch = chat.get("archive") or []
                    i = next((k for k, a in enumerate(arch) if conv_id(a.get("messages") or [], a.get("id")) == cid), None)
                    if i is None:
                        return self.send_json({"error": "That conversation is no longer here"}, 404)
                    a = arch.pop(i)
                    if m.group(2) == "open":
                        archive_current(chat)
                        chat.update({"messages": a.get("messages") or [], "session_id": a.get("session_id"), "id": cid})
                    write_json(cf, chat)
                return self.send_json(chat_summary(chat))
            m = re.fullmatch(r"/api/chat/(.+)", path)
            if m:
                return self.stream_chat(safe_id(m.group(1)), body)
            return self.send_json({"error": "no route"}, 404)
        except (BrokenPipeError, ConnectionResetError):  # the client went away (PDF.js cancels requests)
            pass
        except Exception as e:
            try:
                self.send_json({"error": str(e)}, 500)
            except Exception:
                pass

    # -- streaming endpoints
    def stream_chat(self, pid, body):
        d = paper_dir(pid)
        chat_file = os.path.join(d, "chat.json")
        chat = read_json(chat_file, {"messages": []})
        question = body.get("message", "").strip()
        quote = body.get("quote", "").strip()
        prompt = question
        if quote:
            prompt = 'Regarding this passage from the paper%s:\n"""\n%s\n"""\n\n%s' % (
                (" (page %s)" % body["page"]) if body.get("page") else "", quote, question or "Explain this passage.")
        history = ""
        if isinstance(body.get("edit_index"), int):
            # the reader edited an earlier question: drop it and everything after it, and start a new Claude Code
            # session that is told what was said before it
            k = max(0, min(body["edit_index"], len(chat["messages"])))
            chat["messages"] = chat["messages"][:k]
            chat["session_id"] = None
        elif chat.get("session_id") and not session_here(chat["session_id"]):
            # the chat began on another machine (the server, or the Mac in local mode): its Claude Code session is
            # not here, so start one here and tell it what was said
            chat["session_id"] = None
        if not chat.get("session_id") and chat["messages"]:
            turns = []
            for m in chat["messages"]:
                t = (m.get("text") or "").strip()
                if m.get("role") == "user" and m.get("quote"):
                    t = '(about the passage "%s") %s' % (m["quote"][:600], t)
                turns.append(("Reader: " if m.get("role") == "user" else "You: ") + t[:3000])
            while turns and sum(len(t) for t in turns) > 15000:
                turns.pop(0)
            if turns:
                history = ("[Earlier in this conversation about the paper, for context:]\n\n" + "\n\n".join(turns)
                           + "\n\n[The reader now asks:]\n\n")
        prompt = history + prompt
        mode = "fast" if body.get("mode") == "fast" else "smart"
        model = MODE_MODEL[mode]
        add_dirs, ref_meta = [], []
        db = load_db()["papers"]
        for rid in (body.get("refs") or [])[:4]:
            try:
                rid = safe_id(rid)
                ensure_pdf(rid)
            except Exception:
                continue
            rd = paper_dir(rid)
            add_dirs.append(rd)
            rp = db.get(rid) or db.get(base_id(rid)) or {}
            ref_meta.append({"id": rid, "title": rp.get("title", rid)})
            has_txt = os.path.exists(os.path.join(rd, "paper.txt"))
            prompt += "\n\n[The user also attached arXiv:%s \"%s\". Its files are in %s (%s). Read it before " \
                      "answering. Cite the CURRENT paper with [[p.N \"...\"]] tags as usual; for the attached paper, " \
                      "name it and give its page in plain text, e.g. (%s, p.4), without [[...]] tags.]" % (
                          rid, rp.get("title", rid), rd, "paper.txt" if has_txt else "paper.pdf", rid)
        self.sse_start()
        answer, sid = [], chat.get("session_id")
        tools, gone, procs = [], False, []
        def send(ev, data):
            nonlocal gone
            if gone:
                return
            try:
                self.sse(ev, data)
            except (BrokenPipeError, ConnectionResetError):
                gone = True  # the reader pressed Stop: end Claude Code too
        def started(proc):
            procs.append(proc)
            _chat_procs[pid] = proc
        events = run_claude_stream(pid, prompt, SYSTEM_CHAT, sid, model, add_dirs, on_start=started)
        try:
            for kind, val in events:
                if kind == "text":
                    answer.append(val)
                    send("delta", val)
                elif kind == "tool":
                    tools.append(val)
                    send("tool", val)
                elif kind == "session":
                    sid = val
                elif kind == "error":
                    answer.append("\n\n> ⚠️ " + val)
                    send("error", val)
                elif kind == "done":
                    break
                if gone:
                    break
        finally:
            events.close()
            stopped = gone or bool(procs and procs[0].returncode is not None and procs[0].returncode < 0)
            if _chat_procs.get(pid) in procs:
                del _chat_procs[pid]
            if not "".join(answer).strip():
                answer = ["*Stopped.*" if stopped else
                          "> ⚠️ No answer came back from Claude Code. Check that `claude auth login` succeeded, then ask again."]
            chat["session_id"] = sid
            chat["messages"].append({"role": "user", "text": question, "quote": quote, "refs": ref_meta, "ts": int(time.time())})
            chat["messages"].append({"role": "assistant", "text": "".join(answer), "tools": tools, "ts": int(time.time()),
                                     **({"stopped": True} if stopped else {})})
            chat["id"] = conv_id(chat["messages"], chat.get("id"))
            write_json(chat_file, chat)
        send("done", {"session_id": sid, "stopped": stopped})

    def stream_webchat(self, body):
        os.makedirs(WEBCHAT_DIR, exist_ok=True)
        self.sse_start()
        sid = None
        for kind, val in stream_cmd(webchat_cmd(body), WEBCHAT_DIR):
            if kind == "text":
                self.sse("delta", val)
            elif kind == "session":
                sid = val
            elif kind == "error":
                self.sse("error", val)
            elif kind == "done":
                break
        self.sse("done", {"session_id": sid})

    def stream_skim(self, pid, out_file):
        self.sse_start()
        parts = []
        for kind, val in run_claude_stream(pid, "Skim ./paper.txt now and output the JSON array.", SYSTEM_SKIM):
            if kind == "text":
                parts.append(val)
            elif kind == "tool":
                self.sse("tool", val)
            elif kind == "error":
                self.sse("error", val)
            elif kind == "done":
                break
        raw = "".join(parts)
        items = []
        m = re.search(r"\[.*\]", raw, re.S)
        if m:
            try:
                items = check_skim(pid, json.loads(m.group(0)))
            except json.JSONDecodeError:
                self.sse("error", "Could not parse the skim result")
        if items:
            write_json(out_file, items)
        self.sse("done", {"items": items})

    def stream_blog(self, pid, out_file):
        self.sse_start()
        parts = []
        for kind, val in run_claude_stream(pid, "Write the Overview blog post for ./paper.pdf now.", SYSTEM_BLOG):
            if kind == "text":
                parts.append(val)
                self.sse("delta", val)
            elif kind == "tool":
                self.sse("tool", val)
            elif kind == "error":
                self.sse("error", val)
            elif kind == "done":
                break
        md = "".join(parts).strip()
        if len(md) > 200:
            with open(out_file, "w") as f:
                f.write(md)
        self.sse("done", {})


class UnixHTTPServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    """betaXiv on a Unix socket only you can open: how your Mac reaches it on a shared machine (ssh -L 8787:<socket>)."""
    daemon_threads = True

    def server_bind(self):
        if os.path.exists(self.server_address):
            os.remove(self.server_address)
        old = os.umask(0o177)
        try:
            super().server_bind()
        finally:
            os.umask(old)
        os.chmod(self.server_address, 0o600)


# A machine other people log in to (data/shared_host exists): 127.0.0.1 is not just you there, so the TCP port
# needs the pairing key like a phone, and you come in through the socket instead.
HTTP_PORT = 8787  # the TCP port (set in main); the socket server's address is a path
SHARED_HOST = os.path.exists(os.path.join(DATA, "shared_host"))
SOCKET_PATH = os.path.join(DATA, "betaxiv.sock")


def main():
    if "--sync" in sys.argv:  # both ways: send what changed here, then copy the papers marked Available offline
        base = "http://localhost:%s" % os.environ.get("BETAXIV_PORT", "8787")
        try:
            r = sync_up(base)
            if r.get("skipped"):
                print("Sync skipped: %s" % r["skipped"])
                return sys.exit(2)
            if r["sent"]:
                print("Sent %d paper(s) to your library: %s" % (len(r["sent"]), "; ".join(r["sent"][:8])))
            for f in r["failed"]:
                print("Not sent yet:", f)
            print("Copying papers marked Available offline…")
            d = sync_down(base)
        except OSError as e:
            print("Sync stopped: can't reach your library (%s)" % getattr(e, "reason", e))
            return sys.exit(2)
        print("Offline papers: %d on this Mac%s%s%s" % (d["total"], "; updated %d" % len(d["got"]) if d["got"] else "",
              "; removed %d no longer marked" % len(d["removed"]) if d["removed"] else "",
              "; %d kept until their changes are sent" % len(d["kept"]) if d["kept"] else ""))
        return sys.exit(1 if r["failed"] or d["kept"] else 0)
    if "--sync-up" in sys.argv:  # send what changed in local mode to the server (see sync_up)
        try:
            r = sync_up("http://localhost:%s" % os.environ.get("BETAXIV_PORT", "8787"))
        except OSError as e:
            print("Sync skipped: can't reach your library (%s)" % getattr(e, "reason", e))
            return sys.exit(2)
        if r.get("skipped"):
            print("Sync skipped: %s" % r["skipped"])
            return sys.exit(2)  # so the background sync tries again later
        print("Synced %d paper(s) to your library%s" % (len(r["sent"]), (": " + "; ".join(r["sent"][:8])) if r["sent"] else ""))
        for f in r["failed"]:
            print("Not synced yet:", f)
        return sys.exit(1 if r["failed"] else 0)
    if "--prefetch" in sys.argv:  # keep the pages' libraries here, for reading offline
        n = prefetch_vendor()
        return print("kept %d libraries (and their fonts) in %s" % (n, VENDOR_DIR))
    port = 8787
    if "--port" in sys.argv:
        port = int(sys.argv[sys.argv.index("--port") + 1])
    global HTTP_PORT
    HTTP_PORT = port
    if OFFLINE:
        print("Offline: Claude Code runs with %s on this computer" % LOCAL_LABEL)
        import atexit, signal
        atexit.register(stop_local_model)  # never leave the model running behind betaXiv
        for sig in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, lambda *_: sys.exit(0))
        if WARM:
            def warm():
                try:
                    local_model_url()
                    print("%s loaded" % LOCAL_LABEL)
                except Exception as e:
                    print("%s failed to load: %s" % (LOCAL_LABEL, e))
            threading.Thread(target=warm, daemon=True).start()
    elif not load_db()["papers"]:
        try:
            print("First run: syncing OLMo papers from arXiv…")
            sync(search=DEFAULT_SYNC_QUERY, max_results=40, tag="olmo")
        except Exception as e:
            print("initial sync failed:", e)
    def auto_discover():
        db = load_db()
        if time.time() - db.get("discover_at", 0) > 12 * 3600:
            try:
                r = refresh_discover()
                if r["query"]:
                    print("Discover: fetched %d fresh papers for your interests" % r["fetched"])
            except Exception as e:
                print("discover failed:", e)
    if not OFFLINE:  # these need the network
        threading.Thread(target=auto_discover, daemon=True).start()
        threading.Thread(target=lambda: [probe_model(m) for m in MODE_MODEL], daemon=True).start()
    def phone_share():  # starting betaXiv starts phone access again, if you share it
        for _ in range(12):  # Tailscale may still be starting
            if not os.path.exists(SHARE_FLAG):
                return
            ts = tailscale_info(port)
            if ts.get("serving"):
                return print("Phone: shared at https://%s/m/" % ts["dns"])
            if ts.get("running"):
                r = tailscale_serve(port, True)
                return print("Phone: shared at https://%s/m/" % ts["dns"] if r.get("ok") else "Phone: sharing failed: %s" % (r.get("output") or r.get("error")))
            time.sleep(5)
    if not OFFLINE:
        threading.Thread(target=phone_share, daemon=True).start()
    global WEB_PORT, READER_ORIGINS
    READER_ORIGINS = ["http://localhost:%d" % port, "http://127.0.0.1:%d" % port]
    try:  # saved web pages are shown live from the next port (another origin)
        web = ThreadingHTTPServer(("127.0.0.1", port + 1), WebViewHandler)
        WEB_PORT = port + 1
        threading.Thread(target=web.serve_forever, daemon=True).start()
    except OSError as e:
        print("web view port %d unavailable (%s); saved web pages will show their saved copy" % (port + 1, e))
    if SHARED_HOST:
        usrv = UnixHTTPServer(SOCKET_PATH, Handler)
        threading.Thread(target=usrv.serve_forever, daemon=True).start()
        print("Shared machine: your access is the socket %s (the port asks for the pairing key)" % SOCKET_PATH)
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("betaXiv running at http://localhost:%d" % port)
    srv.serve_forever()


if __name__ == "__main__":
    main()

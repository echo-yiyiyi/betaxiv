"""Save a web page as a PDF that looks like it does in a browser (stdlib only).

Plain `chrome --print-to-pdf` prints the page's *print* stylesheet without ever scrolling, so
pages that reveal content on scroll come out blank and lose their colours. Instead this drives a
headless Chrome over the DevTools protocol:

  1. open the page at a desktop width,
  2. scroll to the bottom step by step (fires lazy images and scroll-reveal animations),
  3. finish animations, un-hide anything still invisible, pin fixed/sticky bars into the flow,
  4. print with the *screen* stylesheet and backgrounds.

Chrome runs with a throwaway profile, so it never touches the user's own browser.
"""
import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
]
WIDTH = 1200  # CSS px: wide enough for desktop layouts, narrow enough to read in the side-by-side reader


def find_chrome():
    for c in [os.environ.get("CHROME_BIN", "")] + CANDIDATES:
        if c and os.path.isfile(c):
            return c
        if c and shutil.which(c):
            return shutil.which(c)
    return None


# ------------------------------------------------------------------ minimal WebSocket client
class WS:
    def __init__(self, url, timeout=60):
        u = urllib.parse.urlparse(url)
        self.sock = socket.create_connection((u.hostname, u.port), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((
            "GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % (u.path, u.hostname, u.port, key)).encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("DevTools handshake failed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError("DevTools refused the connection")
        self.buf = head.split(b"\r\n\r\n", 1)[1]

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(1 << 20)
            if not chunk:
                raise ConnectionError("DevTools connection closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, text):
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        hdr = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                               bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else
                               bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.sock.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        msg = b""
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            payload = self._read(n)
            op = b0 & 0x0F
            if op == 0x8:
                raise ConnectionError("DevTools connection closed")
            if op in (0x9, 0xA):  # ping / pong
                continue
            msg += payload
            if b0 & 0x80:
                return msg.decode("utf-8", "replace")


class Tab:
    def __init__(self, ws):
        self.ws, self.n, self.events = ws, 0, []

    def call(self, method, timeout=60, **params):
        self.n += 1
        my = self.n
        self.ws.send(json.dumps({"id": my, "method": method, "params": params}))
        end = time.time() + timeout
        while time.time() < end:
            m = json.loads(self.ws.recv())
            if m.get("id") == my:
                if "error" in m:
                    raise RuntimeError("%s: %s" % (method, m["error"].get("message")))
                return m.get("result", {})
            if "method" in m:
                self.events.append(m["method"])
        raise TimeoutError(method)

    def js(self, expr, timeout=60):
        r = self.call("Runtime.evaluate", timeout=timeout, expression=expr, awaitPromise=True, returnByValue=True)
        return r.get("result", {}).get("value")

    def wait_event(self, name, timeout):
        end = time.time() + timeout
        self.ws.sock.settimeout(1)
        try:
            while time.time() < end:
                if name in self.events:
                    return True
                try:
                    m = json.loads(self.ws.recv())
                except (socket.timeout, TimeoutError):
                    continue
                if "method" in m:
                    self.events.append(m["method"])
        finally:
            self.ws.sock.settimeout(60)
        return False


# ------------------------------------------------------------------ page preparation (runs in the page)
PREPARE = r"""
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const st = document.createElement('style');
  st.textContent = `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;
    transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important}
    *{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}`;
  document.head.appendChild(st);
  document.querySelectorAll('img[loading=lazy]').forEach((i) => i.loading = 'eager');
  document.querySelectorAll('img[data-src],img[data-lazy-src]').forEach((i) => { if (!i.getAttribute('src') || i.src.startsWith('data:')) i.src = i.dataset.src || i.dataset.lazySrc; });
  // walk down the page so lazy content and scroll-reveal animations fire
  let y = 0;
  for (let k = 0; k < 120; k++) {
    const h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (y >= h) break;
    y += innerHeight * 0.8; scrollTo(0, y); await sleep(250);
  }
  await sleep(800);
  scrollTo(0, 0); await sleep(300);
  // fixed overlays that are hidden right now (toasts, menus, modals) stay hidden; visible bars join the flow
  for (const el of document.body.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
    const r = el.getBoundingClientRect();
    const off = r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || r.width * r.height === 0;
    if (cs.position === 'fixed' && (cs.opacity === '0' || cs.visibility === 'hidden' || off)) el.style.setProperty('display', 'none', 'important');
    else el.style.setProperty('position', cs.position === 'sticky' ? 'relative' : 'static', 'important');
  }
  // whatever is still hidden by a reveal effect becomes visible
  for (const el of document.body.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (!el.textContent.trim() && !el.querySelector('img,svg,canvas,video')) continue;
    if (cs.opacity === '0') el.style.setProperty('opacity', '1', 'important');
    if (cs.visibility === 'hidden' && el.getBoundingClientRect().height > 0) el.style.setProperty('visibility', 'visible', 'important');
    if (cs.transform !== 'none' && /reveal|fade|aos|animate|appear|inview|in-view|motion/i.test(el.className + ' ' + [...el.attributes].map((a) => a.name).join(' '))) el.style.setProperty('transform', 'none', 'important');
  }
  // skip links and similar screen-reader helpers
  document.querySelectorAll('a[href^="#"]').forEach((a) => { if (/^skip to/i.test(a.textContent.trim())) a.remove(); });
  await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
  const meta = (...names) => { for (const n of names) { const m = document.querySelector(`meta[name="${n}"],meta[property="${n}"]`); if (m && m.content.trim()) return m.content.trim(); } return ''; };
  return {
    title: meta('og:title', 'twitter:title', 'citation_title') || document.title || '',
    description: meta('og:description', 'description', 'twitter:description'),
    author: [...document.querySelectorAll('meta[name="citation_author"]')].map((m) => m.content).join('; ') || meta('author', 'article:author'),
    date: meta('article:published_time', 'citation_publication_date', 'citation_date', 'date'),
  };
})()
"""


# A static copy of the prepared page for the reader's "Web" view: no scripts or event handlers,
# absolute URLs, canvases frozen as images, external links opening in a new tab.
SNAPSHOT = r"""
(() => {
  const live = [...document.querySelectorAll('canvas')].map((c) => { try { return c.toDataURL('image/png'); } catch (e) { return null; } });
  const d = document.documentElement.cloneNode(true);
  [...d.querySelectorAll('canvas')].forEach((c, i) => {
    if (!live[i]) return;
    const img = document.createElement('img'); img.src = live[i];
    img.style.cssText = c.style.cssText; img.width = c.width; img.height = c.height; img.className = c.className;
    c.replaceWith(img);
  });
  d.querySelectorAll('script,noscript,base,meta[http-equiv],link[rel=preload][as=script],link[rel=modulepreload],link[rel=manifest],iframe,object,embed').forEach((e) => e.remove());
  const abs = (u) => { try { return new URL(u, location.href).href; } catch (e) { return u; } };
  d.querySelectorAll('*').forEach((e) => {
    for (const a of [...e.attributes]) {
      if (/^on/i.test(a.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) e.removeAttribute(a.name);
    }
  });
  d.querySelectorAll('[src]').forEach((e) => e.setAttribute('src', abs(e.getAttribute('src'))));
  d.querySelectorAll('[poster]').forEach((e) => e.setAttribute('poster', abs(e.getAttribute('poster'))));
  d.querySelectorAll('[srcset]').forEach((e) => e.setAttribute('srcset', e.getAttribute('srcset').split(',').map((part) => { const [u, ...rest] = part.trim().split(/\s+/); return [abs(u), ...rest].join(' '); }).join(', ')));
  d.querySelectorAll('link[href]').forEach((e) => e.setAttribute('href', abs(e.getAttribute('href'))));
  d.querySelectorAll('a[href]').forEach((e) => {
    const h = e.getAttribute('href');
    if (h.startsWith('#')) return;  // in-page anchors keep working inside the copy
    e.setAttribute('href', abs(h)); e.setAttribute('target', '_blank'); e.setAttribute('rel', 'noopener');
  });
  const fixCss = (css) => css.replace(/url\(\s*(['"]?)(?!data:|https?:|#)([^'")]+)\1\s*\)/g, (m, q, u) => `url(${q}${abs(u)}${q})`);
  d.querySelectorAll('style').forEach((e) => { e.textContent = fixCss(e.textContent); });
  d.querySelectorAll('[style]').forEach((e) => e.setAttribute('style', fixCss(e.getAttribute('style'))));
  return '<!doctype html>\n' + d.outerHTML;
})()
"""


def render(url, pdf_path, timeout=120, html_path=None):
    """Render `url` to `pdf_path` (and a static copy to `html_path`). Returns page metadata."""
    chrome = find_chrome()
    if not chrome:
        raise RuntimeError("Saving web pages needs Google Chrome, Chromium or Edge installed (or set CHROME_BIN)")
    prof = tempfile.mkdtemp(prefix="betaxiv-chrome-")
    proc = subprocess.Popen(
        [chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
         "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + prof,
         "--window-size=%d,900" % WIDTH, "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True)
    try:
        port, end = None, time.time() + 30
        while time.time() < end and port is None:  # Chrome writes the port it picked to its profile
            try:
                with open(os.path.join(prof, "DevToolsActivePort")) as f:
                    port = int(f.readline().strip())
            except (OSError, ValueError):
                if proc.poll() is not None:
                    raise RuntimeError("Chrome exited: " + proc.stderr.read()[-300:])
                time.sleep(0.1)
        if port is None:
            raise RuntimeError("Chrome did not start")
        targets = json.load(urllib.request.urlopen("http://127.0.0.1:%d/json/list" % port, timeout=10))
        page = next(t for t in targets if t.get("type") == "page")
        tab = Tab(WS(page["webSocketDebuggerUrl"]))
        tab.call("Page.enable")
        tab.call("Emulation.setDeviceMetricsOverride", width=WIDTH, height=900, deviceScaleFactor=1, mobile=False)
        tab.call("Emulation.setEmulatedMedia", media="screen")
        nav = tab.call("Page.navigate", url=url)
        if nav.get("errorText"):
            raise RuntimeError("Could not open the page: " + nav["errorText"])
        tab.wait_event("Page.loadEventFired", 45)
        time.sleep(1.0)
        meta = tab.js(PREPARE, timeout=timeout) or {}
        if html_path:
            html = tab.js(SNAPSHOT, timeout=timeout) or ""
            if html:
                with open(html_path + ".part", "w", encoding="utf-8") as f:
                    f.write(html)
                os.replace(html_path + ".part", html_path)
        # paper wide enough for the desktop layout; the reader scales pages to fit
        w_in = WIDTH / 96
        res = tab.call("Page.printToPDF", timeout=timeout, printBackground=True, paperWidth=w_in, paperHeight=w_in * 1.3,
                       marginTop=0.25, marginBottom=0.25, marginLeft=0, marginRight=0, preferCSSPageSize=False)
        data = base64.b64decode(res["data"])
        if not data.startswith(b"%PDF") or len(data) < 1000:
            raise RuntimeError("Chrome could not render that page")
        part = pdf_path + ".part"
        with open(part, "wb") as f:
            f.write(data)
        os.replace(part, pdf_path)
        try:
            tab.call("Browser.close", timeout=5)
        except Exception:
            pass
        return {k: re.sub(r"\s+", " ", str(v or "")).strip() for k, v in meta.items()}
    finally:
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(prof, ignore_errors=True)

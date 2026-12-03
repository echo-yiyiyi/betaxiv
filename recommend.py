"""betaXiv recommender — local, explainable, stdlib only.

1. Interest profile: every paper you interact with (save, like, reading status, folders,
   highlights, chat, views) adds its TF-IDF vector (title + abstract, unigrams + bigrams)
   to your profile, weighted by how strong the signal is. "Not interested" subtracts.
2. For You: candidates (your library + a "discover" pool of fresh arXiv papers fetched
   from your top interests) are ranked by
       0.70 * cosine(profile, paper) + 0.15 * category match + 0.15 * freshness
   and each result says which of your papers it is most similar to.
3. Hot: engagement with time decay, (engagement + 1) / (age_days + 2) ** 1.2.
"""
import json
import math
import os
import re
import time
from collections import Counter, defaultdict

STOP = set("""
a an and are as at be been being between both but by can could do does done each for from had has have how however i if in
into is it its it's itself more most much new no not of on one only or other our out over paper papers propose proposed
same show shows shown such than that the their them then there these they this those through to two under up upon us use
used uses using via was we were what when where which while who why will with within without would yet also across based
approach approaches method methods model models result results task tasks work new study studies first further different
large language llm llms data training trained performance large-scale state-of-the-art sota recent significantly
research science sciences scientific accelerating commercial importance important details detail community truly
including includes include included released release releases better best potential like become becomes size fully
access available availability make makes making provide provides provided demonstrate demonstrates find finds found
key important impact critical crucial effective effectively efficient improve improves improved improvement
achieve achieves achieving across many several various wide widely well strong stronger strongly high higher
low lower often remain remains still known little understood understanding particular particularly given
introduce introduces introduced present presents presented release open-source open fully-open evaluate evaluated
evaluation evaluations experiments experiment experimental analysis analyze analyses study framework frameworks
problem problems challenge challenges question questions novel existing prior previous previously current currently
three four five six time times way ways lead leads leading set sets type types level levels number numbers
competitive powerful built build builds building outperform outperforms matching match matches models' it's we're they're range terms term case cases example examples order able ability abilities whether
""".split())

TOKEN = re.compile(r"[a-z][a-z0-9\-]+")


def tokens(text):
    words = [w.strip("-") for w in TOKEN.findall(text.lower())]
    words = [w for w in words if len(w) > 2 and w not in STOP]
    grams = list(words)
    grams += [words[i] + " " + words[i + 1] for i in range(len(words) - 1) if words[i] != words[i + 1]]
    return grams


def doc_text(p):
    return (p.get("title", "") + " ") * 2 + p.get("abstract", "")  # title counts double


def age_days(p, now):
    try:
        t = time.mktime(time.strptime(p.get("published", "")[:10], "%Y-%m-%d"))
        return max(0.0, (now - t) / 86400)
    except Exception:
        return 365.0


def signal_weight(p, extra):
    """How much a paper tells us about the user's interests (negative = dislike)."""
    if p.get("dismissed"):
        return -3.0
    w = 0.0
    w += 3.0 if p.get("bookmarked") else 0
    w += 2.0 if p.get("liked") else 0
    w += {"read": 2.0, "reading": 2.0, "to-read": 1.5}.get(p.get("status") or "", 0)
    w += 1.5 if p.get("folders") else 0
    w += min(3.0, 0.5 * extra.get("annotations", 0))
    w += 2.0 if extra.get("chat", 0) else 0
    w += min(1.0, 0.3 * p.get("views", 0))
    return w


class Recommender:
    def __init__(self, papers, extras):
        """papers: {id: paper}; extras: {id: {"annotations": n, "chat": n}}"""
        self.papers = papers
        self.now = time.time()
        tf = {pid: Counter(tokens(doc_text(p))) for pid, p in papers.items()}
        df = Counter()
        for c in tf.values():
            df.update(c.keys())
        n = max(1, len(tf))
        self.idf = {t: math.log((n + 1) / (d + 0.5)) for t, d in df.items()}
        self.df, self.n = df, n
        self.vec = {}
        for pid, c in tf.items():
            v = {t: (1 + math.log(k)) * self.idf[t] for t, k in c.items() if df[t] < n * 0.6}
            norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
            self.vec[pid] = {t: x / norm for t, x in v.items()}

        self.weights = {pid: signal_weight(p, extras.get(pid, {})) for pid, p in papers.items()}
        prof = defaultdict(float)
        cats = defaultdict(float)
        for pid, w in self.weights.items():
            if not w:
                continue
            for t, x in self.vec[pid].items():
                prof[t] += w * x
            for c in papers[pid].get("categories", []):
                cats[c] += w
        prof = {t: x for t, x in prof.items() if x > 0}
        norm = math.sqrt(sum(x * x for x in prof.values())) or 1.0
        self.profile = {t: x / norm for t, x in prof.items()}
        total = sum(max(0, x) for x in cats.values()) or 1.0
        self.cat_pref = {c: max(0, x) / total for c, x in cats.items()}
        self.seeds = [pid for pid, w in self.weights.items() if w >= 1.5]

    @staticmethod
    def cos(a, b):
        if len(a) > len(b):
            a, b = b, a
        return sum(x * b.get(t, 0.0) for t, x in a.items())

    def has_profile(self):
        return bool(self.profile)

    def top_terms(self, k=12):
        # bigrams are more specific ("mixture experts" > "experts"), so give them a boost
        min_df = 2 if self.n >= 5 else 1  # a topic should be shared by 2+ papers, not a one-off phrase
        terms = sorted(((t, x) for t, x in self.profile.items() if self.df.get(t, 0) >= min_df),
                       key=lambda kv: -kv[1] * (1.3 if " " in kv[0] else 1.0))
        out, seen = [], set()
        for t, _ in terms:
            if any(t in s or s in t for s in seen):
                continue
            seen.add(t)
            out.append(t)
            if len(out) >= k:
                break
        return out

    def top_categories(self, k=3):
        return [c for c, _ in sorted(self.cat_pref.items(), key=lambda kv: -kv[1])[:k]]

    def explain(self, pid):
        best, score = None, 0.0
        for s in self.seeds:
            if s == pid:
                continue
            c = self.cos(self.vec[pid], self.vec[s])
            if c > score:
                best, score = s, c
        return best, score

    def for_you(self, limit=40):
        out = []
        for pid, p in self.papers.items():
            if p.get("dismissed") or p.get("status") == "read" or self.weights.get(pid, 0) >= 3:
                continue  # skip disliked, finished, and papers you already saved/liked
            sim = self.cos(self.vec[pid], self.profile)
            catm = max((self.cat_pref.get(c, 0) for c in p.get("categories", [])), default=0)
            fresh = math.exp(-age_days(p, self.now) / 120)
            score = 0.70 * sim + 0.15 * min(1.0, catm * 2) + 0.15 * fresh
            out.append((score, pid))
        out.sort(reverse=True)
        res = []
        for score, pid in out[:limit]:
            seed, s = self.explain(pid)
            matched = sorted(((self.vec[pid].get(t, 0) * x, t) for t, x in self.profile.items()
                              if t in self.vec[pid]), reverse=True)[:3]
            res.append({"id": pid, "score": round(score, 4),
                        "because": seed and {"id": seed, "title": self.papers[seed]["title"], "sim": round(s, 3)},
                        "terms": [t for _, t in matched]})
        return res

    def similar(self, pid, k=6):
        if pid not in self.vec:
            return []
        out = sorted(((self.cos(self.vec[pid], v), q) for q, v in self.vec.items() if q != pid), reverse=True)
        return [{"id": q, "sim": round(s, 3)} for s, q in out[:k] if s > 0.03]


def hot_score(p, now=None):
    now = now or time.time()
    eng = 4 * p.get("likes", 0) + 3 * bool(p.get("bookmarked")) + p.get("views", 0) + 2 * bool(p.get("folders"))
    return (eng + 1) / (age_days(p, now) + 2) ** 1.2


def discover_query(rec, n_terms=6):
    """Build an arXiv API search query from the strongest interest terms + categories."""
    terms = rec.top_terms(n_terms)
    if not terms:
        return None
    parts = []
    for t in terms:
        q = '"%s"' % t if " " in t else t
        parts.append("ti:%s OR abs:%s" % (q, q))
    query = "(" + " OR ".join(parts) + ")"
    cats = rec.top_categories(3)
    if cats:
        query += " AND (" + " OR ".join("cat:" + c for c in cats) + ")"
    return query


def load_extras(papers_dir, ids):
    out = {}
    for pid in ids:
        d = os.path.join(papers_dir, pid.replace("/", "_"))
        e = {}
        try:
            with open(os.path.join(d, "annotations.json")) as f:
                e["annotations"] = len(json.load(f))
        except Exception:
            pass
        try:
            with open(os.path.join(d, "chat.json")) as f:
                e["chat"] = len(json.load(f).get("messages", []))
        except Exception:
            pass
        out[pid] = e
    return out

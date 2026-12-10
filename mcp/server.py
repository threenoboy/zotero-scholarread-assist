#!/usr/bin/env python3
"""文献库只读 MCP server（stdio，零第三方依赖，纯标准库）。

定位：只读插件导出的 dataset 目录，启动时在本地缓存目录自建 SQLite FTS5 派生索引；
不直连 zotero.sqlite，不写 Zotero，不调外部 API，不暴露任何写/删工具。

数据发现优先级：
  1. 环境变量 LIT_DATASET_DIR 指向的 dataset 目录；
  2. 环境变量 ZOTERO_PROFILE_DIR 下的 scholarread-assist/dataset；
  3. 默认 Zotero Profile 目录下 Profiles/*/scholarread-assist/dataset 候选扫描。

派生缓存（可随时删除重建）放在 用户目录/.lit-mcp/<路径指纹>/lit-cache.sqlite，
不回写插件出口目录。

传输：stdio，stdout 只走 JSON-RPC（换行分隔），日志一律 stderr。
"""
import json
import os
import re
import sys
import sqlite3
import hashlib
import math
from pathlib import Path

PROTOCOL_VERSION = "2025-06-18"
MAX_CHARS = 25000
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
SNIPPET_CHARS = 240

# 层级权重：全文块相关度打折，摘要 / 提炼 / 人类笔记优先于纯正文。
LAYER_WEIGHT = {"abstract": 1.0, "digest": 1.2, "humanNote": 1.1, "nodeSummary": 1.3, "note": 1.0, "fulltext": 0.6}

# 参与 TF-IDF 近义检索的提炼层（不扫 18 万全文块，控制规模与噪声）。
SUMMARY_LAYERS = ("abstract", "digest", "humanNote", "nodeSummary", "note")

# 极简停用词（中英混排的学术语料）。
_STOP = {
    "a", "an", "the", "of", "for", "and", "to", "in", "on", "with", "by", "from",
    "is", "are", "was", "were", "be", "been", "being", "using", "used", "use",
    "method", "methods", "study", "studies", "results", "result", "show", "shows",
    "this", "that", "these", "those", "we", "they", "it", "its", "as", "at",
    "between", "each", "our", "your", "his", "her", "she", "he", "you", "my",
    "also", "can", "may", "more", "than", "which", "what", "when", "how", "into",
    "onto", "about", "under", "over", "other", "some", "such", "any", "not", "fig",
    "figure", "et", "al", "http", "https", "com", "www", "doi", "paper", "article",
}


def log(msg):
    print(f"[lit-mcp] {msg}", file=sys.stderr, flush=True)


def _clean_text(v):
    """递归去除孤立代理字符（源数据坏字符），避免 UTF-8 编码失败。"""
    if isinstance(v, str):
        return v.encode("utf-8", "ignore").decode("utf-8")
    if isinstance(v, list):
        return [_clean_text(x) for x in v]
    if isinstance(v, dict):
        return {k: _clean_text(x) for k, x in v.items()}
    return v


def trunc(text):
    if len(text) <= MAX_CHARS:
        return text
    return (text[:MAX_CHARS] +
            f"\n\n[已截断：原 {len(text)} 字符，取前 {MAX_CHARS}。请缩小 limit 或用 offset 分页]")


def ok(result_obj):
    return {"content": [{"type": "text",
                         "text": trunc(json.dumps(result_obj, ensure_ascii=False, indent=2))}],
            "isError": False}


def err(message, next_step=""):
    text = message + (f"\n下一步：{next_step}" if next_step else "")
    return {"content": [{"type": "text", "text": text}], "isError": True}


# ---------------- 数据目录发现 ----------------

def _env_candidates():
    cands = []
    env = os.environ.get("LIT_DATASET_DIR")
    if env:
        cands.append(Path(env))
    prof = os.environ.get("ZOTERO_PROFILE_DIR")
    if prof:
        cands.append(Path(prof) / "scholarread-assist" / "dataset")
    home = Path.home()
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", str(home / "AppData/Roaming"))) / "Zotero/Zotero/Profiles"
    elif sys.platform == "darwin":
        base = home / "Library/Application Support/Zotero/Zotero/Profiles"
    else:
        base = home / ".zotero/zotero/Profiles"
    if base.exists():
        for p in base.glob("*/scholarread-assist/dataset"):
            cands.append(p)
    return cands


def find_dataset():
    for d in _env_candidates():
        try:
            if (d / "manifest.json").exists():
                return d.resolve()
        except OSError:
            continue
    return None


def _cache_dir(ds):
    h = hashlib.sha1(str(ds).encode("utf-8")).hexdigest()[:12]
    p = Path.home() / ".lit-mcp" / h
    p.mkdir(parents=True, exist_ok=True)
    return p


# ---------------- 库加载与派生索引 ----------------

SCHEMA_ITEMS = """
CREATE TABLE items(
  key TEXT PRIMARY KEY, itemID INTEGER, itemType TEXT, title TEXT,
  authors TEXT, year TEXT, publicationTitle TEXT, DOI TEXT, url TEXT,
  abstract TEXT, tags TEXT, collections TEXT, status TEXT,
  abstract_chars INTEGER, digest_chars INTEGER, note_count INTEGER,
  fulltext_chars INTEGER, chunk_count INTEGER, contentHash TEXT, version INTEGER
)"""

SCHEMA_CHUNKS = """
CREATE VIRTUAL TABLE chunks USING fts5(
  chunkId UNINDEXED, key UNINDEXED, layer UNINDEXED, section,
  noteKey UNINDEXED, chars UNINDEXED, text, tokenize='trigram'
)"""

SCHEMA_CHUNK_META = """
CREATE TABLE chunk_meta(
  rowid INTEGER PRIMARY KEY, key TEXT, layer TEXT, noteKey TEXT
)
"""
SCHEMA_CHUNK_META_IDX = """
CREATE INDEX idx_meta_key ON chunk_meta(key);
CREATE INDEX idx_meta_layer ON chunk_meta(layer);
CREATE INDEX idx_meta_note ON chunk_meta(noteKey)
"""

SCHEMA_NOTES = """
CREATE TABLE notes(
  noteKey TEXT PRIMARY KEY, parentKey TEXT, collections TEXT,
  chars INTEGER, text TEXT
)"""

SCHEMA_NOTES_FTS = """
CREATE VIRTUAL TABLE notes_fts USING fts5(
  noteKey UNINDEXED, parentKey UNINDEXED, text, tokenize='trigram'
)"""

SCHEMA_TAG = "CREATE TABLE tag_index(tag TEXT, key TEXT)"
SCHEMA_META = "CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT)"


class Library:
    def __init__(self, ds):
        self.ds = ds
        self.items_dir = ds / "items"
        self.notes_dir = ds / "notes"
        self.rules = {"synonyms": {}, "treeSpec": {}, "feeds": [], "directions": ""}
        self.syn_map = {}
        self.tree_nodes = {}
        self.tree_order = []
        self.db = None
        self.ready = False
        self.error = ""
        # TF-IDF 提炼层近义索引（进程内内存，重启重建）。
        self.tfidf_docs = None
        self.tfidf_idf = None
        self._tfidf_built = False

    # ---- 索引构建 ----

    def _fingerprint(self):
        mf = self.ds / "manifest.json"
        try:
            man = json.loads(mf.read_text(encoding="utf-8"))
            counts = man.get("counts", {}) or {}
            return "|".join([
                str(man.get("generatedAt", "")),
                str(counts.get("items", 0)),
                str(counts.get("notes", 0)),
                str(man.get("pluginVersion", "")),
            ])
        except Exception as e:  # noqa: BLE001
            return f"err:{e}"

    def connect(self):
        if self.db is not None:
            return True
        if not self.items_dir.exists():
            self.error = f"数据集目录无效：{self.ds}"
            return False
        cache = _cache_dir(self.ds) / "lit-cache.sqlite"
        self.db = sqlite3.connect(str(cache))
        self.db.row_factory = sqlite3.Row
        ok_idx = self._ensure_index()
        self._load_tree()
        return ok_idx

    def _ensure_index(self):
        fp = self._fingerprint()
        existing = None
        try:
            row = self.db.execute("SELECT v FROM meta WHERE k='fp'").fetchone()
            existing = row[0] if row else None
        except sqlite3.OperationalError:
            existing = None

        if existing != fp:
            log("派生缓存缺失或数据集已变更，重建 FTS5 索引…")
            self.db.executescript("""
                DROP TABLE IF EXISTS items; DROP TABLE IF EXISTS chunks;
                DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS notes_fts;
                DROP TABLE IF EXISTS chunk_meta; DROP TABLE IF EXISTS tag_index;
                DROP TABLE IF EXISTS meta;
            """)
            self.db.execute(SCHEMA_ITEMS)
            self.db.execute(SCHEMA_CHUNKS)
            self.db.execute(SCHEMA_NOTES)
            self.db.execute(SCHEMA_NOTES_FTS)
            self.db.execute(SCHEMA_CHUNK_META)
            self.db.executescript(SCHEMA_CHUNK_META_IDX)
            self.db.execute(SCHEMA_TAG)
            self.db.execute(SCHEMA_META)
            self._load_all()
            self.db.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('fp',?)", (fp,))
            self.db.commit()
        else:
            log("派生缓存有效，直接复用。")
            self._load_rules()
        self.ready = True
        return True

    def _load_rules(self):
        rf = self.ds / "rules.json"
        if rf.exists():
            try:
                self.rules = json.loads(rf.read_text(encoding="utf-8"))
            except Exception as e:  # noqa: BLE001
                log(f"rules.json 解析失败，按无规则处理：{e}")
        self.syn_map = {}
        for canon, variants in (self.rules.get("synonyms") or {}).items():
            self.syn_map[str(canon).lower()] = canon
            for v in variants or []:
                self.syn_map[str(v).lower()] = canon

    def _load_all(self):
        self._load_rules()
        # 条目
        item_files = sorted(self.items_dir.glob("*.json"))
        for f in item_files:
            try:
                rec = json.loads(f.read_text(encoding="utf-8"))
                rec = _clean_text(rec)
            except Exception as e:  # noqa: BLE001
                log(f"跳过坏条目 {f.name}: {e}")
                continue
            key = rec.get("key") or f.stem
            mats = rec.get("materials", {}) or {}
            ab = mats.get("abstract", {}) or {}
            dg = mats.get("digest", {}) or {}
            ft = mats.get("fulltext", {}) or {}
            hn = mats.get("humanNotes", []) or []
            chunks = rec.get("chunks", []) or []
            self.db.execute(
                "INSERT OR REPLACE INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (key, rec.get("itemID"), rec.get("itemType", ""), rec.get("title", ""),
                 json.dumps(rec.get("authors", []), ensure_ascii=False), rec.get("year", ""),
                 rec.get("publicationTitle", ""), rec.get("DOI", ""), rec.get("url", ""),
                 rec.get("abstract", ""), json.dumps(rec.get("tags", []), ensure_ascii=False),
                 json.dumps(rec.get("collections", []), ensure_ascii=False), rec.get("status", ""),
                 ab.get("chars", 0), dg.get("chars", 0), len(hn), ft.get("chars", 0),
                 len(chunks), rec.get("contentHash", ""), rec.get("version", 0)))
            for ch in chunks:
                cur = self.db.execute(
                    "INSERT INTO chunks(chunkId,key,layer,section,noteKey,chars,text) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (ch.get("chunkId", ""), key, ch.get("layer", ""), ch.get("section", ""),
                     ch.get("noteKey", ""), ch.get("chars", 0), ch.get("text", "")))
                self.db.execute(
                    "INSERT INTO chunk_meta(rowid,key,layer,noteKey) VALUES(?,?,?,?)",
                    (cur.lastrowid, key, ch.get("layer", ""), ch.get("noteKey", "")))
            for t in rec.get("tags", []) or []:
                if t:
                    self.db.execute("INSERT INTO tag_index VALUES(?,?)", (t, key))
        # 笔记
        note_files = sorted(self.notes_dir.glob("*.json")) if self.notes_dir.exists() else []
        for f in note_files:
            try:
                n = json.loads(f.read_text(encoding="utf-8"))
                n = _clean_text(n)
            except Exception as e:  # noqa: BLE001
                log(f"跳过坏笔记 {f.name}: {e}")
                continue
            nk = n.get("noteKey") or f.stem
            self.db.execute(
                "INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?)",
                (nk, n.get("parentKey", ""),
                 json.dumps(n.get("collections", []), ensure_ascii=False),
                 n.get("chars", 0), n.get("text", "")))
            self.db.execute("INSERT INTO notes_fts(noteKey,parentKey,text) VALUES(?,?,?)",
                            (nk, n.get("parentKey", ""), n.get("text", "")))
            # 笔记 / 综述切块并入统一 chunks 表，供通用关键词与分块检索（key 留空，noteKey 定位）。
            for ch in (n.get("chunks") or []):
                cur = self.db.execute(
                    "INSERT INTO chunks(chunkId,key,layer,section,noteKey,chars,text) VALUES(?,?,?,?,?,?,?)",
                    (ch.get("chunkId", ""), "", ch.get("layer", ""), ch.get("section", ""), nk,
                     ch.get("chars", 0), ch.get("text", "")))
                self.db.execute(
                    "INSERT INTO chunk_meta(rowid,key,layer,noteKey) VALUES(?,?,?,?)",
                    (cur.lastrowid, "", ch.get("layer", ""), nk))


    # ---- 树结构（L1 导航 / L2 子树范围） ----

    def _load_tree(self):
        self.tree_nodes = {}
        self.tree_order = []
        tf = self.ds / "index-trees.json"
        if not tf.exists():
            return
        try:
            data = json.loads(tf.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            log(f"index-trees.json 解析失败，按无树处理：{e}")
            return
        for v in data.get("views", []) or []:
            path = v.get("path") or []
            path_str = v.get("pathStr") or " > ".join(path)
            if not path_str:
                continue
            children = v.get("children", []) or []
            desc = v.get("descendantKeys") or []
            node = {
                "path": path, "pathStr": path_str,
                "name": v.get("name") or (path[-1] if path else path_str),
                "parentPath": v.get("parentPath", "") or "",
                "children": children,
                "depth": v.get("depth", len(path)),
                "description": v.get("description", "") or "",
                "keywords": v.get("keywords", []) or [],
                "summary": v.get("summary", "") or "",
                "noteKey": v.get("noteKey", "") or "",
                "count": v.get("count", 0) or 0,
                "keys": v.get("keys", []) or [],
                "descendantKeys": desc,
                "descendantCount": v.get("descendantCount", len(desc)) or len(desc),
            }
            self.tree_nodes[path_str] = node
            self.tree_order.append(path_str)
        # 旧快照无 children/descendantKeys：按路径前缀补齐邻接与后代聚合。
        for p, n in self.tree_nodes.items():
            if not n["parentPath"] and n["path"]:
                n["parentPath"] = " > ".join(n["path"][:-1])
            if not n["children"]:
                n["children"] = [q for q in self.tree_order
                                 if self.tree_nodes[q]["path"][:-1] == n["path"]]
            if not n["descendantKeys"]:
                prefix = p + " > "
                keys = set(n["keys"])
                for q, m in self.tree_nodes.items():
                    if q != p and q.startswith(prefix):
                        keys.update(m["keys"])
                n["descendantKeys"] = sorted(keys)
                n["descendantCount"] = len(keys)

    def descendant_keys(self, path_str):
        """返回子树（含自身及全部后代）条目 key 集合；空路径=全库(None)。"""
        if not path_str:
            return None
        node = self.tree_nodes.get(path_str)
        if not node:
            return set()
        return set(node["descendantKeys"] or node["keys"])

    @staticmethod
    def _one_line(text):
        text = (text or "").strip()
        if not text:
            return ""
        m = re.split(r"[。！？!?\n]", text, maxsplit=1)
        line = (m[0] if m else text).strip()
        return line[:120] + ("…" if len(line) > 120 else "")

    def _first_snippet(self, key, layer):
        r = self.db.execute(
            "SELECT c.text FROM chunks c JOIN chunk_meta m ON m.rowid=c.rowid "
                    "WHERE m.key=? AND m.layer=? ORDER BY c.chunkId LIMIT 1",
            (key, layer)).fetchone()
        return self._one_line(r["text"]) if r else ""

    def search_papers(self, query, subtree=None, limit=DEFAULT_LIMIT):
        terms = self._split_terms(query)
        allowed = self.descendant_keys((subtree or "").strip())
        cand = {}

        def add(key, why):
            if allowed is not None and key not in allowed:
                return
            cand.setdefault(key, set()).add(why)

        if terms:
            title_like = " OR ".join(["title LIKE ?"] * len(terms))
            rows = self.db.execute(
                "SELECT key FROM items WHERE " + title_like,
                [f"%{t}%" for t in terms]).fetchall()
            for r in rows:
                add(r["key"], "title")
            like = " OR ".join(["text LIKE ?"] * len(terms))
            rows = self.db.execute(
                "SELECT DISTINCT key FROM chunks WHERE layer IN ('digest','humanNote') AND (" + like + ")",
                [f"%{t}%" for t in terms]).fetchall()
            for r in rows:
                add(r["key"], "note")
        elif allowed is not None:
            for k in allowed:
                cand.setdefault(k, set())

        out = []
        candKeys = list(cand.keys())
        meta, snip = {}, {}
        for bi in range(0, len(candKeys), 500):
            batch = candKeys[bi:bi + 500]
            ph = ",".join("?" * len(batch))
            mrows = self.db.execute(
                "SELECT key,title,year,authors FROM items WHERE key IN (%s)" % ph, batch).fetchall()
            for r in mrows: meta[r["key"]] = r
            srows = self.db.execute(
                "SELECT m.key,m.layer,c.text FROM chunks c JOIN chunk_meta m ON m.rowid=c.rowid "
                "WHERE m.layer IN ('digest','humanNote') AND m.key IN (%s) "
                "ORDER BY m.key,m.layer,c.chunkId" % ph, batch).fetchall()
            for r in srows:
                if r["key"] not in snip:
                    snip[r["key"]] = self._one_line(r["text"])
        for key, why in cand.items():
            row = meta.get(key)
            if not row:
                continue
            out.append({
                "key": key, "title": row["title"], "year": row["year"],
                "authors": json.loads(row["authors"] or "[]"),
                "match": sorted(why), "summary": snip.get(key, ""),
            })
        out.sort(key=lambda x: x["title"] or "")
        return out[:limit]

    def search_fulltext(self, keys, query, limit=DEFAULT_LIMIT):
        terms = self._split_terms(query)
        keys = [k for k in (keys or []) if k]
        if not keys:
            return [], "未提供 keys"
        ph = ",".join("?" * len(keys))
        if terms:
            like = " OR ".join(["text LIKE ?"] * len(terms))
            rows = self.db.execute(
                "SELECT c.chunkId,m.key,c.section,c.text,c.chars FROM chunks c JOIN chunk_meta m ON m.rowid=c.rowid "
                "WHERE m.layer='fulltext' AND m.key IN (%s) AND (%s)" % (ph, like),
                keys + [f"%{t}%" for t in terms]).fetchall()
        else:
            rows = self.db.execute(
                "SELECT c.chunkId,m.key,c.section,c.text,c.chars FROM chunks c JOIN chunk_meta m ON m.rowid=c.rowid "
                "WHERE m.layer='fulltext' AND m.key IN (%s)" % ph, keys).fetchall()
        out = []
        for r in rows[:limit]:
            out.append({"chunkId": r["chunkId"], "key": r["key"],
                        "section": r["section"] or "", "chars": r["chars"],
                        "snippet": self._snippet(r["text"], terms)})
        return out, "fulltext 限定 keys"

    # ---- 同义词展开 ----

    def expand_terms(self, word):
        w = word.lower().strip()
        canon = self.syn_map.get(w)
        terms = {word}
        if canon:
            terms.add(canon)
            for v in self.rules.get("synonyms", {}).get(canon, []) or []:
                terms.add(str(v))
        return [t for t in terms if t and t.strip()]

    # ---- 过滤 ----

    def restricted_keys(self, tag=None, tree=None, item_type=None, year=None,
                        author=None, publication=None, title=None):
        """返回允许的 key 集合。
        None = 未传任何过滤（全库）；set() = 过滤后为空（不得退化为全库）。
        tree 一律按 index-trees.json 的后代聚合（descendantKeys），不再用路径 LIKE。
        """
        has_filter = any([tag, tree, item_type, year, author, publication, title])
        if not has_filter:
            return None
        # tree 口径：后代聚合；节点不存在 → 空集。
        tree_keys = None
        if tree:
            tree_keys = self.descendant_keys(tree)
            if not tree_keys:
                return set()
        sql = "SELECT DISTINCT key FROM items WHERE 1=1"
        args = []
        if item_type:
            sql += " AND itemType=?"; args.append(item_type)
        if year:
            sql += " AND year=?"; args.append(str(year))
        if tag:
            sql += " AND key IN (SELECT key FROM tag_index WHERE tag=?)"; args.append(tag)
        if author:
            sql += " AND authors LIKE ?"; args.append("%" + author + "%")
        if publication:
            sql += " AND publicationTitle LIKE ?"; args.append("%" + publication + "%")
        if title:
            sql += " AND title LIKE ?"; args.append("%" + title + "%")
        rows = self.db.execute(sql, args).fetchall()
        keys = {r[0] for r in rows}
        if tree_keys is not None:
            keys &= tree_keys
        return keys

    # ---- 检索 ----

    @staticmethod
    def _split_terms(query):
        parts = re.findall(r"[A-Za-z0-9][A-Za-z0-9_\-]*|[\u4e00-\u9fff]+", query or "")
        return [p for p in parts if p.strip()]

    @staticmethod
    def _stem(w):
        """轻量英文词干：归并单复数 / 时态 / 动名词的常见变体。"""
        w = w.lower()
        if len(w) > 4 and w.endswith("ies"):
            w = w[:-3] + "y"
        elif len(w) > 3 and w.endswith("es"):
            w = w[:-2]
        elif len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        elif len(w) > 4 and w.endswith("ing"):
            w = w[:-3]
        elif len(w) > 3 and w.endswith("ed"):
            w = w[:-2]
        return w

    @staticmethod
    def _tokens(text):
        """英文词（词干 + 原形，去停用词）+ 中文二元字组，供 TF-IDF 使用。"""
        toks = []
        for m in re.findall(r"[A-Za-z][A-Za-z0-9_\-]*|[\u4e00-\u9fff]+", text or ""):
            if re.match(r"[A-Za-z]", m):
                w = m.lower()
                if w in _STOP or len(w) < 2:
                    continue
                toks.append(Library._stem(w))
                toks.append(w)
            else:
                s = m
                if len(s) == 1:
                    toks.append(s)
                else:
                    for i in range(len(s) - 1):
                        toks.append(s[i:i + 2])
        return toks

    @staticmethod
    def _fts_phrase(term):
        return '"' + term.replace('"', '""') + '"'

    def search_chunks(self, query, tag=None, tree=None, item_type=None, year=None,
                       author=None, publication=None, title=None,
                       limit=DEFAULT_LIMIT, offset=0):
        terms = self._split_terms(query)
        filters = {"tag": tag or None, "tree": tree or None,
                   "itemType": item_type or None, "year": year or None,
                   "author": author or None, "publication": publication or None,
                   "title": title or None}
        if not terms:
            return [], {"scope": "空查询", "filters": filters, "scoped_count": 0, "matched": 0}
        allowed = self.restricted_keys(tag, tree, item_type, year, author, publication, title)
        if allowed is not None and len(allowed) == 0:
            return [], {"scope": "过滤后无候选（条件过窄，或路径/标签不存在）",
                        "filters": filters, "scoped_count": 0, "matched": 0}
        scoped = None if allowed is None else len(allowed)

        expanded = []
        for t in terms:
            expanded.extend(self.expand_terms(t))
        fts_q = " AND ".join(self._fts_phrase(t) for t in expanded)

        rows = []
        use_fts = True
        try:
            sql = ("SELECT chunkId,key,layer,section,noteKey,chars,text,bm25(chunks) AS rank "
                   "FROM chunks WHERE chunks MATCH ?")
            if allowed is not None:
                sql += " AND key IN (%s)" % ",".join("?" * len(allowed))
            sql += " ORDER BY rank LIMIT ? OFFSET ?"
            args = [fts_q] + (list(allowed) if allowed is not None else []) + [limit + offset, offset]
            rows = self.db.execute(sql, args).fetchall()
        except sqlite3.OperationalError:
            use_fts = False
            rows = []

        # FTS 无结果（短词 / trigram 未命中）→ 子串包含回退。
        if not rows:
            like = " OR ".join(["text LIKE ?"] * len(terms))
            sql = ("SELECT chunkId,key,layer,section,noteKey,chars,text,0 AS rank FROM chunks "
                   "WHERE " + like)
            if allowed is not None:
                sql += " AND key IN (%s)" % ",".join("?" * len(allowed))
            sql += " LIMIT ? OFFSET ?"
            args = [f"%{t}%" for t in terms] + (list(allowed) if allowed is not None else []) + [limit + offset, offset]
            rows = self.db.execute(sql, args).fetchall()

        scored = []
        for r in rows:
            weight = LAYER_WEIGHT.get(r["layer"], 1.0)
            rel = (-r["rank"] if use_fts else 0.0) * weight
            scored.append((rel, r, "fts" if use_fts else "like"))
        scored.sort(key=lambda x: x[0], reverse=True)
        page = scored[offset:offset + limit]
        out = []
        have = set()
        for rel, r, src in page:
            out.append({
                "chunkId": r["chunkId"], "key": r["key"], "layer": r["layer"],
                "section": r["section"] or "", "noteKey": r["noteKey"] or "",
                "chars": r["chars"], "score": round(rel, 4), "source": src,
                "snippet": self._snippet(r["text"], terms)
            })
            have.add(r["chunkId"])

        # 词面命中不足 → 提炼层 TF-IDF 近义补位（仅提炼层，不扫全文）。
        if len(out) < limit:
            for d in self.search_tfidf(query, allowed, limit * 2):
                if len(out) >= limit:
                    break
                if d["chunkId"] in have:
                    continue
                out.append(d)
                have.add(d["chunkId"])

        methods = ["FTS5(trigram)"]
        if len(expanded) > len(terms):
            methods.append("同义词归并")
        if any(x["source"] == "tfidf" for x in out):
            methods.append("TF-IDF 近义")
        meta = {"scope": " + ".join(methods), "filters": filters,
                "scoped_count": scoped, "matched": len(out)}
        return out, meta

    @staticmethod
    def _snippet(text, terms):
        text = text or ""
        if len(text) <= SNIPPET_CHARS:
            return text
        low = text.lower()
        pos = -1
        for t in terms:
            pos = low.find(t.lower())
            if pos >= 0:
                break
        if pos < 0:
            return text[:SNIPPET_CHARS] + "…"
        start = max(0, pos - 60)
        return ("…" if start > 0 else "") + text[start:start + SNIPPET_CHARS] + "…"

    def search_notes(self, query, limit=DEFAULT_LIMIT, offset=0):
        terms = self._split_terms(query)
        if not terms:
            return []
        expanded = []
        for t in terms:
            expanded.extend(self.expand_terms(t))
        fts_q = " AND ".join(self._fts_phrase(t) for t in expanded)
        rows = []
        try:
            rows = self.db.execute(
                "SELECT noteKey,parentKey,chars,text,bm25(notes_fts) AS rank FROM notes_fts "
                "WHERE notes_fts MATCH ? LIMIT ? OFFSET ?",
                (fts_q, limit + offset, offset)).fetchall()
        except sqlite3.OperationalError:
            rows = []
        if not rows:
            like = " OR ".join(["text LIKE ?"] * len(terms))
            rows = self.db.execute(
                "SELECT noteKey,parentKey,chars,text,0 AS rank FROM notes WHERE " + like +
                " LIMIT ? OFFSET ?",
                [f"%{t}%" for t in terms] + [limit + offset, offset]).fetchall()
        out = []
        for r in rows:
            out.append({"noteKey": r["noteKey"], "parentKey": r["parentKey"],
                        "chars": r["chars"], "snippet": self._snippet(r["text"], terms)})
        return out

    # ---- 提炼层 TF-IDF 近义索引（纯标准库，进程内内存） ----

    def _ensure_tfidf(self):
        if self._tfidf_built:
            return
        self._tfidf_built = True
        ph = ",".join("?" * len(SUMMARY_LAYERS))
        rows = self.db.execute(
            "SELECT chunkId,key,layer,section,noteKey,text FROM chunks "
            "WHERE layer IN (%s)" % ph, list(SUMMARY_LAYERS)).fetchall()
        df = {}
        docs = []
        for r in rows:
            toks = self._tokens(r["text"])
            if not toks:
                continue
            tf = {}
            for t in toks:
                tf[t] = tf.get(t, 0) + 1
            for t in tf:
                df[t] = df.get(t, 0) + 1
            docs.append({"chunkId": r["chunkId"], "key": r["key"], "layer": r["layer"],
                         "section": r["section"] or "", "noteKey": r["noteKey"] or "",
                         "tf": tf, "text": r["text"]})
        n_docs = len(docs) or 1
        idf = {t: math.log(1 + n_docs / d) for t, d in df.items()}
        for d in docs:
            vec = {}
            norm = 0.0
            for t, c in d["tf"].items():
                w = (1 + math.log(c)) * idf.get(t, 1.0)
                vec[t] = w
                norm += w * w
            d["vec"] = vec
            d["norm"] = norm ** 0.5
            d.pop("tf")
        self.tfidf_docs = docs
        self.tfidf_idf = idf
        log(f"TF-IDF 近义索引：{len(docs)} 个提炼块，{len(idf)} 个词。")

    def search_tfidf(self, query, allowed, limit):
        """提炼层余弦近邻；allowed 为 None 不限范围，为空集已在调用侧拦截。"""
        self._ensure_tfidf()
        qtf = {}
        for t in self._tokens(query):
            qtf[t] = qtf.get(t, 0) + 1
        if not qtf:
            return []
        qvec = {}
        qnorm = 0.0
        for t, c in qtf.items():
            w = (1 + math.log(c)) * self.tfidf_idf.get(t, 1.0)
            qvec[t] = w
            qnorm += w * w
        qnorm = qnorm ** 0.5
        scored = []
        terms = self._split_terms(query)
        for d in self.tfidf_docs:
            if allowed is not None and d["key"] and d["key"] not in allowed:
                continue
            if not d["vec"] or d["norm"] == 0:
                continue
            dot = 0.0
            for t, w in qvec.items():
                v = d["vec"].get(t)
                if v is not None:
                    dot += w * v
            if dot <= 0:
                continue
            cos = dot / (qnorm * d["norm"])
            scored.append((cos, d))
        scored.sort(key=lambda x: x[0], reverse=True)
        out = []
        for cos, d in scored[:limit]:
            out.append({
                "chunkId": d["chunkId"], "key": d["key"], "layer": d["layer"],
                "section": d["section"], "noteKey": d["noteKey"], "chars": len(d["text"]),
                "score": round(cos, 4), "source": "tfidf",
                "snippet": self._snippet(d["text"], terms)})
        return out


# ---------------- 工具实现 ----------------

LIB = None

def t_tree_navigate(args):
    lib, e = _library()
    if e:
        return e
    path = (args.get("path") or "").strip()

    def nav_node(n):
        return {
            "path": n["pathStr"], "name": n["name"],
            "summary": n["summary"], "description": n["description"],
            "memberCount": n["descendantCount"] or n["count"],
            "children": [{
                "path": c, "name": lib.tree_nodes[c]["name"],
                "summaryOneLine": lib._one_line(lib.tree_nodes[c]["summary"]),
                "memberCount": lib.tree_nodes[c]["descendantCount"] or lib.tree_nodes[c]["count"],
            } for c in n["children"] if c in lib.tree_nodes],
        }

    if not path:
        roots = [n for n in lib.tree_nodes.values()
                 if not n["parentPath"] or n["parentPath"] not in lib.tree_nodes]
        return ok({"nodes": [nav_node(n) for n in roots]})
    node = lib.tree_nodes.get(path)
    if not node:
        return err(f"树节点不存在：{path}", "用 lit_list_trees 查看可用路径。")
    return ok({"node": nav_node(node)})


def t_search_papers(args):
    lib, e = _library()
    if e:
        return e
    query = (args.get("query") or "").strip()
    subtree = (args.get("subtreePath") or "").strip()
    limit = max(1, min(int(args.get("limit", DEFAULT_LIMIT)), MAX_LIMIT))
    papers = lib.search_papers(query, subtree, limit)
    flags = {}
    keys = [p["key"] for p in papers]
    if keys:
        ph = ",".join("?" * len(keys))
        for r in lib.db.execute(
                "SELECT key,abstract_chars,digest_chars,note_count,fulltext_chars "
                "FROM items WHERE key IN (%s)" % ph, keys):
            flags[r["key"]] = {
                "hasAbstract": (r["abstract_chars"] or 0) > 0,
                "hasDigest": (r["digest_chars"] or 0) > 0,
                "hasHuman": (r["note_count"] or 0) > 0,
                "hasFulltext": (r["fulltext_chars"] or 0) > 0}
    for p in papers:
        p.update(flags.get(p["key"], {}))
    return ok({"query": query, "subtreePath": subtree, "count": len(papers),
               "filters": {"tree": subtree or None}, "scoped_count": len(papers),
               "papers": papers,
               "note": "L2 初筛仅匹配标题/提炼/人记；全文深挖用 lit_search_fulltext 传 keys。"})


def t_search_fulltext(args):
    lib, e = _library()
    if e:
        return e
    keys = args.get("keys") or []
    if isinstance(keys, str):
        keys = [k.strip() for k in keys.split(",") if k.strip()]
    query = (args.get("query") or "").strip()
    limit = max(1, min(int(args.get("limit", DEFAULT_LIMIT)), MAX_LIMIT))
    chunks, scope = lib.search_fulltext(keys, query, limit)
    return ok({"scope": scope, "count": len(chunks), "chunks": chunks})




def _library():
    global LIB
    if LIB is None:
        ds = find_dataset()
        if ds is None:
            return None, err("未找到插件导出的 dataset 目录。",
                             "在 Zotero 里点「维护知识库数据集」生成；或设置环境变量 LIT_DATASET_DIR 指向 dataset 目录。")
        LIB = Library(ds)
        if not LIB.connect():
            return None, err(LIB.error, "确认插件已导出数据集，且 items/ 子目录存在。")
    return LIB, None


def t_list_items(args):
    lib, e = _library()
    if e:
        return e
    limit = max(1, min(int(args.get("limit", DEFAULT_LIMIT)), MAX_LIMIT))
    offset = max(0, int(args.get("offset", 0)))
    author = (args.get("author") or "").strip()
    publication = (args.get("publication") or "").strip()
    title = (args.get("title") or "").strip()
    filters = {"tag": args.get("tag") or None, "tree": args.get("tree") or None,
               "itemType": args.get("itemType") or None, "year": args.get("year") or None,
               "author": author or None, "publication": publication or None,
               "title": title or None}
    allowed = lib.restricted_keys(args.get("tag"), args.get("tree"), args.get("itemType"),
                                  args.get("year"), author, publication, title)
    if allowed is not None and not allowed:
        return ok({"total": 0, "count": 0, "offset": offset, "limit": limit, "has_more": False,
                   "filters": filters, "scoped_count": 0, "items": [],
                   "note": "过滤后无候选：条件过窄，或路径/标签不存在。"})
    if allowed is not None:
        sql = "SELECT * FROM items WHERE key IN (%s)" % ",".join("?" * len(allowed))
        rows = lib.db.execute(sql, list(allowed)).fetchall()
    else:
        rows = lib.db.execute("SELECT * FROM items").fetchall()
    rows.sort(key=lambda r: (r["year"] or "", r["title"] or ""))
    page = rows[offset:offset + limit]
    items = [{
        "key": r["key"], "title": r["title"], "authors": json.loads(r["authors"] or "[]"),
        "year": r["year"], "itemType": r["itemType"],
        "publicationTitle": r["publicationTitle"], "status": r["status"],
        "hasAbstract": (r["abstract_chars"] or 0) > 0,
        "hasDigest": (r["digest_chars"] or 0) > 0,
        "hasHuman": (r["note_count"] or 0) > 0,
        "hasFulltext": (r["fulltext_chars"] or 0) > 0,
        "abstract_chars": r["abstract_chars"], "digest_chars": r["digest_chars"],
        "note_count": r["note_count"], "fulltext_chars": r["fulltext_chars"],
        "chunk_count": r["chunk_count"]
    } for r in page]
    return ok({"total": len(rows), "count": len(items), "offset": offset, "limit": limit,
               "has_more": len(rows) > offset + limit, "filters": filters,
               "scoped_count": len(rows), "items": items})


def t_list_tags(args):
    lib, e = _library()
    if e:
        return e
    prefix = (args.get("prefix") or "").lower()
    limit = max(1, min(int(args.get("limit", 100)), MAX_LIMIT))
    rows = lib.db.execute(
        "SELECT tag, COUNT(*) AS n FROM tag_index GROUP BY tag ORDER BY n DESC").fetchall()
    tags = [{"tag": r["tag"], "count": r["n"]} for r in rows
            if not prefix or r["tag"].lower().startswith(prefix)]
    return ok({"count": len(tags), "tags": tags[:limit]})


def t_list_trees(args):
    lib, e = _library()
    if e:
        return e
    views = [{"path": n["pathStr"], "name": n["name"],
              "count": n["descendantCount"] or n["count"]} for n in lib.tree_nodes.values()]
    views.sort(key=lambda x: x["path"])
    return ok({"count": len(views), "trees": views})


def t_search(args):
    lib, e = _library()
    if e:
        return e
    query = (args.get("query") or "").strip()
    if not query:
        return err("query 不能为空。", "给具体检索词，如 'Lorentz force' 或 '有限元'。")
    limit = max(1, min(int(args.get("limit", DEFAULT_LIMIT)), MAX_LIMIT))
    offset = max(0, int(args.get("offset", 0)))
    chunks, meta = lib.search_chunks(query, args.get("tag"), args.get("tree"),
                                     args.get("itemType"), args.get("year"),
                                     args.get("author"), args.get("publication"),
                                     args.get("title"), limit, offset)
    notes = lib.search_notes(query, limit, offset)
    return ok({"query": query, "scope": meta["scope"], "filters": meta["filters"],
                "scoped_count": meta["scoped_count"], "count": len(chunks),
                "offset": offset, "limit": limit, "chunks": chunks, "notes": notes,
                "note": "条目块出处用 key；笔记出处用 noteKey。"})


def t_get_item(args):
    lib, e = _library()
    if e:
        return e
    key = (args.get("key") or "").strip()
    if not key:
        return err("key 不能为空。", "从 search 结果的 chunks[].key 取一个。")
    row = lib.db.execute("SELECT * FROM items WHERE key=?", (key,)).fetchone()
    if not row:
        return err(f"库中无条目 {key}。", "用 search 确认正确 key。")
    layers = lib.db.execute(
        "SELECT layer, COUNT(*) AS n, SUM(chars) AS chars FROM chunks WHERE key=? GROUP BY layer",
        (key,)).fetchall()
    return ok({
        "key": row["key"], "title": row["title"], "authors": json.loads(row["authors"] or "[]"),
        "year": row["year"], "itemType": row["itemType"],
        "publicationTitle": row["publicationTitle"], "DOI": row["DOI"], "url": row["url"],
        "tags": json.loads(row["tags"] or "[]"),
        "collections": json.loads(row["collections"] or "[]"),
        "status": row["status"],
        "materials": {"abstract_chars": row["abstract_chars"], "digest_chars": row["digest_chars"],
                      "note_count": row["note_count"], "fulltext_chars": row["fulltext_chars"]},
        "layers": [{"layer": r["layer"], "chunks": r["n"], "chars": r["chars"] or 0}
                    for r in layers],
        "abstract": (row["abstract"] or "")[:2000]
    })


def t_evidence(args):
    lib, e = _library()
    if e:
        return e
    question = (args.get("question") or "").strip()
    if not question:
        return err("question 不能为空。", "给具体问题，如 '二维仿真如何处理边界条件'。")
    limit = max(1, min(int(args.get("limit", 8)), MAX_LIMIT))
    chunks, meta = lib.search_chunks(question, args.get("tag"), args.get("tree"),
                                     args.get("itemType"), args.get("year"),
                                     args.get("author"), args.get("publication"),
                                     args.get("title"), limit * 3, 0)
    by_key = {}
    for c in chunks:
        by_key.setdefault(c["key"], []).append(c)
    lines = [f"问题：{question}", f"检索口径：{meta["scope"]}", ""]
    if meta["scoped_count"] == 0:
        lines.append("范围过滤后无候选：请放宽 tree/tag/类型/年份，或先读树综述定位方向。")
    cited = 0
    for key, cs in list(by_key.items())[:limit]:
        row = lib.db.execute("SELECT title,authors,year FROM items WHERE key=?", (key,)).fetchone()
        title = row["title"] if row else key
        authors = json.loads(row["authors"] or "[]") if row else []
        author = authors[0].split(",")[0] if authors else ""
        year = row["year"] if row else ""
        head = f"### {title}（{author}{', ' + year if year else ''}）`{key}`"
        lines.append(head)
        for c in cs[:2]:
            sec = c["section"] or c["layer"]
            lines.append(f"- [§ {sec}] {c['snippet']}  出处 `[{key} § {sec}]`")
        lines.append("")
        cited += 1
    if cited == 0:
        lines.append("库中未检到明确依据。")
    md = "\n".join(lines)
    return ok({"question": question, "evidence_count": cited, "evidence_markdown": md,
                "instruction": "逐条用 [key § section] 引用；证据不足写「库中未检到明确依据」；区分事实与推断。"})



def t_overview(args):
    lib, e = _library()
    if e:
        return e

    def q1(sql, *a):
        r = lib.db.execute(sql, list(a)).fetchone()
        return r[0] if r else 0

    total = q1("SELECT COUNT(*) FROM items")
    with_abstract = q1("SELECT COUNT(*) FROM items WHERE abstract_chars>0")
    with_digest = q1("SELECT COUNT(*) FROM items WHERE digest_chars>0")
    with_human = q1("SELECT COUNT(*) FROM items WHERE note_count>0")
    with_full = q1("SELECT COUNT(*) FROM items WHERE fulltext_chars>0")
    type_rows = lib.db.execute(
        "SELECT itemType,COUNT(*) n FROM items GROUP BY itemType ORDER BY n DESC").fetchall()
    item_types = [{"type": r["itemType"], "count": r["n"]} for r in type_rows]
    years = [r["year"] for r in lib.db.execute("SELECT year FROM items WHERE year<>''").fetchall()]
    year_range = [min(years), max(years)] if years else [None, None]
    tag_n = q1("SELECT COUNT(DISTINCT tag) FROM tag_index")
    layer_rows = lib.db.execute(
        "SELECT layer,COUNT(*) n,SUM(chars) c FROM chunks GROUP BY layer").fetchall()
    layers = [{"layer": r["layer"], "chunks": r["n"], "chars": r["c"] or 0} for r in layer_rows]
    roots = [n for n in lib.tree_nodes.values()
             if not n["parentPath"] or n["parentPath"] not in lib.tree_nodes]
    top = [{"path": n["pathStr"], "name": n["name"],
            "count": n["descendantCount"] or n["count"]} for n in roots]
    top.sort(key=lambda x: x["path"])
    return ok({
        "library": {"items": total, "withAbstract": with_abstract, "withDigest": with_digest,
                    "withHumanNote": with_human, "withFulltext": with_full},
        "itemTypes": item_types,
        "yearRange": year_range,
        "tags": tag_n,
        "treeNodes": len(lib.tree_nodes),
        "topTrees": top,
        "layers": layers,
        "retrieval": {
            "mode": "词面 FTS5(trigram) + 同义词别名归并 + 英文词干归并 + 提炼层 TF-IDF 近义；"
                    "未配置 embedding 后端，不做模型级语义向量。",
            "entryHint": "按结构定位用 lit_list_trees / lit_tree_navigate；按标签用 lit_list_tags。"
                         "tree/tag 合法值只能取这些列表返回的 path/tag，不要手写路径。",
            "scopeHint": "每次检索返回 filters 与 scoped_count；scoped_count=0 表示条件过窄或"
                         "路径/标签不存在，不会退化为全库。"
        }
    })


TOOLS = {
    "lit_overview": {
        "description": ("库总览（第一次连上先调）：条目规模、材料覆盖、类型/年份/标签分布、顶层树与各层切块，"
                        "并说明检索能力与参数取值规则。无参数，不返回条目正文。"),
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_overview},
    "lit_tree_navigate": {
        "description": ("L1 树导航：沿节点综述判断是否深入子节点，纯树结构，不返回成员文章。"
                        "参数：path 可选（节点路径，空=根级；path 取值来自 lit_list_trees 或本工具返回的 children[].path）。"
                        "返回 node 或 nodes:[{path,name,summary,description,memberCount,children}]。"
                        "何时不用：要找文章用 lit_search_papers。"),
        "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_tree_navigate},
    "lit_search_papers": {
        "description": ("L2 子树初筛：在指定子树（含全部后代）内按关键词匹配标题/AI 提炼/人类笔记，不扫全文。"
                        "参数：subtreePath 可选（路径，取值来自 lit_list_trees；空=全库）；query 可选；limit 1-100 默认20。"
                        "返回 papers:[{key,title,year,authors,match,summary,hasAbstract,hasDigest,hasHuman,hasFulltext}]。"
                        "何时不用：选定候选后要查全文用 lit_search_fulltext。"),
        "inputSchema": {"type": "object", "properties": {
            "subtreePath": {"type": "string"}, "query": {"type": "string"},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT}}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_search_papers},
    "lit_search_fulltext": {
        "description": ("L3 全文深挖：仅在指定条目 keys 集合内检索 fulltext 块，不做全库扫全文。"
                        "参数：keys 必填（来自 lit_search_papers 候选）；query 可选；limit 默认20。"
                        "返回 chunks:[{chunkId,key,section,chars,snippet}]。"),
        "inputSchema": {"type": "object", "properties": {
            "keys": {"type": "array", "items": {"type": "string"}},
            "query": {"type": "string"},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT}},
            "required": ["keys"]},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_search_fulltext},
    "lit_list_items": {
        "description": ("列出文献花名册（元数据与材料可得性），可按类型/年份/标签/分组/作者/期刊/标题过滤。"
                        "支持 tag、tree、itemType、year、author、publication、title、limit、offset 分页。"
                        "不做：不返回正文块、不改条目。"
                        "参数：tag/tree 取值来自对应列表；author/publication/title 为模糊包含匹配；limit 默认20；offset 默认0。"
                        "返回 {total,count,filters,scoped_count,items:[{key,title,authors,year,itemType,publicationTitle,status,hasAbstract,hasDigest,hasHuman,hasFulltext,...}]}。"
                        "何时不用：要按关键词找内容用 lit_search。"),
        "inputSchema": {"type": "object", "properties": {
            "tag": {"type": "string"}, "tree": {"type": "string"},
            "itemType": {"type": "string"}, "year": {"type": "string"},
            "author": {"type": "string"}, "publication": {"type": "string"}, "title": {"type": "string"},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT},
            "offset": {"type": "integer", "default": 0, "minimum": 0}}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_list_items},
    "lit_list_tags": {
        "description": ("列出全部标签及篇数，可按前缀过滤，用于决定标签入口。"
                        "支持 prefix 可选。不做：不返回条目正文。"
                        "返回 {count,tags:[{tag,count}]}；tag 值可作为 lit_search 等的 tag 参数。"),
        "inputSchema": {"type": "object", "properties": {
            "prefix": {"type": "string"},
            "limit": {"type": "integer", "default": 100, "minimum": 1, "maximum": MAX_LIMIT}}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_list_tags},
    "lit_list_trees": {
        "description": ("列出分组树节点（路径与后代篇数），用于按结构入口缩范围。"
                        "无参数。不做：不返回节点成员全文。"
                        "返回 {count,trees:[{path,name,count}]}；path 值可作为 lit_search_papers 的 subtreePath 或 lit_search 的 tree 参数。"),
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_list_trees},
    "lit_search": {
        "description": ("检索条目切块与笔记：先按标签/分组/类型/年份缩范围，再做 FTS5(trigram) 词面检索，"
                        "同义词别名归并 + 英文词干归并，提炼层另做 TF-IDF 近义补位。"
                        "支持 query、tag、tree、itemType、year、author、publication、title、limit、offset。"
                        "不做：不写库、不调外部 API、不返回整篇全文。"
                        "参数：query 必填；tree/tag 取值来自对应列表；limit 默认20；offset 默认0。"
                        "返回 {query,scope,filters,scoped_count,count,chunks:[{chunkId,key,layer,section,noteKey,chars,score,source,snippet}],notes:[...]}。"
                        "何时不用：要带出处综合回答用 lit_evidence；要看单篇元数据用 lit_get_item。"),
        "inputSchema": {"type": "object", "properties": {
            "query": {"type": "string"}, "tag": {"type": "string"}, "tree": {"type": "string"},
            "itemType": {"type": "string"}, "year": {"type": "string"},
            "author": {"type": "string"}, "publication": {"type": "string"}, "title": {"type": "string"},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT},
            "offset": {"type": "integer", "default": 0, "minimum": 0}},
            "required": ["query"]},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_search},
    "lit_get_item": {
        "description": ("按 key 取单篇元数据、标签/分组与各材料层可得性（不返回长正文）。"
                        "参数：key 必填（来自 lit_search.chunks[].key）。"
                        "返回 {key,title,authors,year,itemType,publicationTitle,DOI,url,tags,collections,status,materials,layers,abstract}。"
                        "何时不用：要找文章用 lit_search。"),
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}},
                        "required": ["key"]},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_get_item},
    "lit_evidence": {
        "description": ("为『基于全库讨论』准备证据包：按标签/分组缩范围、检索、按条目聚合，"
                        "产出带 [key § section] 出处的 markdown。"
                        "支持 question、tag、tree、itemType、year、author、publication、title、limit。不替你下结论、不调外部 API。"
                        "参数：question 必填；tree/tag 取值来自对应列表；limit 默认8。"
                        "返回 {question,evidence_count,evidence_markdown,instruction}。"
                        "何时不用：只要原始块列表用 lit_search。"),
        "inputSchema": {"type": "object", "properties": {
            "question": {"type": "string"}, "tag": {"type": "string"}, "tree": {"type": "string"},
            "itemType": {"type": "string"}, "year": {"type": "string"},
            "author": {"type": "string"}, "publication": {"type": "string"}, "title": {"type": "string"},
            "limit": {"type": "integer", "default": 8, "minimum": 1, "maximum": MAX_LIMIT}},
            "required": ["question"]},
        "annotations": {"readOnlyHint": True, "destructiveHint": False,
                        "idempotentHint": True, "openWorldHint": False},
        "fn": t_evidence},
}


def handle(req):
    method = req.get("method")
    rid = req.get("id")
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "lit-library", "version": "2.0.0"},
        }}
    if method == "notifications/initialized":
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    if method == "tools/list":
        tools = [{"name": name, **{k: v for k, v in spec.items() if k != "fn"}}
                 for name, spec in TOOLS.items()]
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": tools}}
    if method == "tools/call":
        params = req.get("params") or {}
        name = params.get("name")
        args = params.get("arguments") or {}
        spec = TOOLS.get(name)
        if not spec:
            return {"jsonrpc": "2.0", "id": rid,
                    "result": err(f"未知工具 {name}。", "tools/list 查看可用工具：" + ", ".join(TOOLS))}
        try:
            result = spec["fn"](args)
        except Exception as e:  # noqa: BLE001
            result = err(f"工具 {name} 执行失败: {type(e).__name__}: {e}", "检查参数；必要时看 tools/list 描述。")
        return {"jsonrpc": "2.0", "id": rid, "result": result}
    return {"jsonrpc": "2.0", "id": rid,
            "error": {"code": -32601, "message": f"未知方法 {method}"}}


def main():
    ds = find_dataset()
    log(f"lit-mcp 启动；tools={len(TOOLS)}；dataset={ds if ds else '未找到'}")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            log(f"坏 JSON: {e}")
            continue
        resp = handle(req)
        if resp is None:
            continue
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()

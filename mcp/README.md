# 文献库 MCP server（stdio，只读，零第三方依赖）

让对话里的 AI 通过工具访问插件导出的文献数据集，按标签 / 分组树 / 关键词检索，答案带 `[key § section]` 出处。

## 架构分工

- **插件（xpi）**：从 Zotero 库整理出干净、自包含的只读出口 `dataset/`（条目原料、切块、标签与分组映射、规则副本、树节点综述与后代聚合）。
- **本 MCP**：只读该出口，启动时在本地缓存目录自建 SQLite FTS5 派生索引；**不直连 zotero.sqlite**，不写 Zotero，不调外部 API，不依赖任何旧 Python 管线。

## 数据目录发现（按优先级）

1. 环境变量 `LIT_DATASET_DIR` 指向的 `dataset` 目录；
2. 环境变量 `ZOTERO_PROFILE_DIR` 下的 `scholarread-assist/dataset`；
3. 默认 Zotero Profile 目录下 `Profiles/*/scholarread-assist/dataset` 候选扫描（按 Windows / macOS / Linux 常规配置位置查找）。

找不到出口时，检索工具返回错误并提示：先在 Zotero 点「维护知识库数据集」，或设置 `LIT_DATASET_DIR`。

## 派生缓存

- 位置：`用户目录/.lit-mcp/<数据集路径指纹>/lit-cache.sqlite`，可随时删除重建。
- 有效性按 `manifest.json` 的生成时间、条目/笔记计数、插件版本比对；数据集变更后自动重建，未变则复用。
- 缓存不回写插件出口目录。树（`index-trees.json`）每次启动轻量读取，不进派生缓存。

## 第一次连上：先调总览

`lit_overview` 返回条目规模、材料覆盖（摘要 / AI 提炼 / 人记 / 全文各多少篇）、类型与年份/标签分布、顶层树与各层切块数，并说明检索能力与参数取值规则。一无所知时先读它建立全貌。

## 检索分层（推荐漏斗，自上而下）

树节点层只暴露「名字 + 综述 + 子节点 + 成员数」，**不把成员文章标题挂到树上**；选定子树后再在文章层初筛，少数候选才进全文。

| 层级 | 工具 | 做什么 | 暴露字段（克制） |
|---|---|---|---|
| L1 树导航 | `lit_tree_navigate` | 沿节点综述判断是否深入子节点；`path` 空=根级，传路径=下钻 | `path/name/summary/description/memberCount/children`，子节点带 `summaryOneLine` |
| L2 子树初筛 | `lit_search_papers` | 指定子树（含全部后代）内按关键词匹配 **标题 / AI 提炼 / 人记**，不扫全文；`subtreePath` 空=全库 | `key/title/year/authors/match/summary/hasAbstract/hasDigest/hasHuman/hasFulltext` |
| L3 全文深挖 | `lit_search_fulltext` | 仅在 L2 给出的候选 `keys` 集合内检索 fulltext 块，不全库扫全文 | `chunkId/key/section/chars/snippet` |

典型路径：根节点名/综述命中 → 下钻子节点 → 用 `lit_search_papers` 在该子树初筛 → 挑少数 `key` 交 `lit_search_fulltext` 查正文。

## 其余工具（全部只读）

| 工具 | 用途 |
|---|---|
| `lit_overview` | 库总览：规模、材料覆盖、类型/年份/标签分布、顶层树、各层切块、检索能力说明 |
| `lit_list_items` | 花名册概览，可按 `tag/tree/itemType/year/author/publication/title` 过滤，分页；返回材料布尔标志 |
| `lit_list_tags` | 标签及篇数（可前缀过滤），标签入口；返回的 `tag` 可作后续过滤参数 |
| `lit_list_trees` | 分组树节点路径与后代篇数（扁平目录；层级导航用 L1）；返回的 `path` 可作后续 `tree`/`subtreePath` |
| `lit_search` | 全库混合检索：先缩范围再词面 / 近义检索；返回条目块与笔记 |
| `lit_get_item` | 按 key 取单篇元数据、标签/分组、各材料层可得性（不返回长正文） |
| `lit_evidence` | 按问题检索并按条目聚合，产出带 `[key § section]` 出处的 markdown 证据包 |

## 检索口径与范围规则

- **检索方式**：FTS5(trigram) 中英文词面 + 同义词别名归并 + 英文词干归并（单复数 / 时态 / 动名词）；提炼层（摘要 / AI 提炼 / 人记 / 节点综述 / 笔记）另做 TF-IDF 近义补位，词面命中不足时按相似度补候选。
- **未配置 embedding 后端**：当前不做模型级语义向量；TF-IDF 只缓解词形变体与措辞差异，不等同真正的概念语义理解。
- **过滤取值**：`tree` / `subtreePath` 的合法值只能来自 `lit_list_trees` / `lit_tree_navigate` 返回的 `path`；`tag` 只能来自 `lit_list_tags` 返回的 `tag`，不要手写路径或标签。
- **树范围口径**：`tree` 一律按 `index-trees.json` 的后代聚合（`descendantKeys`，含自身与全部后代），不用路径子串匹配。
- **空集不退化**：过滤后候选为 0 时显式返回空结果与 `scoped_count=0`，不会退化为全库召回。
- **可观测**：检索返回 `filters`（实际生效的条件）与 `scoped_count`（缩范围后候选数）；每条结果带 `source`（`fts` / `like` / `tfidf`）。
- 层级权重上摘要 / 提炼 / 人类笔记 / 节点综述优先于纯全文。

## 接入配置（OpenCode / Claude Desktop 等）

stdio 命令：

```
python "<发布包所在路径>\MCP\server.py"
```

可选环境变量：`LIT_DATASET_DIR`（显式指定 dataset 目录）、`ZOTERO_PROFILE_DIR`（profile 目录）。

前置：先在 Zotero 插件里点「维护知识库数据集」生成出口；本 server 不需要预装任何 Python 包。

## 手工验协议

```bash
printf '%s\n' \
 '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
 '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
 '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"lit_overview","arguments":{}}}' \
 '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"lit_search_papers","arguments":{"query":"guided wave","limit":10}}}' \
 | python server.py 2>/dev/null
```

## 约束与坑

- stdout 只走 JSON-RPC（换行分隔），日志一律 stderr——一行 print 到 stdout 就会让 server 静默失效。
- 返回体单次上限 25000 字符，超限截断并写明分页方式；列表默认 20、上限 100，带 `has_more` / `next_offset`。
- 错误在结果里返回（`isError=true`）并附下一步，不抛给协议层、不贴栈。
- 条目出处用 `key`，笔记出处用 `noteKey`；证据不足时应明说「库中未检到明确依据」，区分事实与推断。
- 源数据中的孤立代理字符在入库前清洗；输出 JSON 走 ASCII 转义，避免编码失败。
- 旧快照（无树邻接/综述/后代聚合字段）会按路径前缀回退补全；层级与综述以插件重建后的新快照为准。

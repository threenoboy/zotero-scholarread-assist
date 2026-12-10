/* ScholarRead Assist — Zotero 插件 (v1.0.0，自包含版)
 *
 * 不依赖本地 Python 后端：对话 / 提炼 / 翻译 / 关键词打标由插件内纯 JS 直连
 * 云端 OpenAI 兼容模型；条目读写走插件内 Zotero JS API，无需本地 API 授权流程。
 *
 * 三种对话模式（面板手动切换，默认闲聊）：
 *   chat     闲聊：不附文献材料，模型按自身知识回答。
 *   paper    单篇：本篇摘要 + 提炼稿（条目子笔记）+ 全文缓存常驻上下文。
 *   library  库级：全库/当前分组检索相关条目，带 [key § section] 出处作答。
 *
 * 单条目动作：AI 提炼（写入条目子笔记）、标题/摘要翻译（写回 extra）、关键词打标（追加 tag）。
 * 知识库数据集：按钮导出条目 / 笔记原料与规则切块到数据目录 dataset/，供外部 AI / MCP 只读检索；不直写 zotero.sqlite。
 * 确认边界：译文写 extra、关键词 tag 追加为规则性写回，直接写回；提炼稿、标签合并、收录、树归属
 * 四类写回仍按设置页「写回前先确认」弹窗确认；其余动作均走云端 openai 端点。
 *
 * 会话历史仅追加写入本地日志留痕；重启、新开对话均不自动续聊。
 */

var XHTML_NS = "http://www.w3.org/1999/xhtml";

// ===================== 内嵌模型注册表（OpenAI 兼容端点） =====================
// 可在设置页编辑覆盖；覆盖内容存偏好 extensions.litbridge.providersJson。
var EMBEDDED_PROVIDERS = {
  "deepseek": {
    "type": "openai",
    "base_url": "https://api.deepseek.com",
    "model": "deepseek-chat",
    "api_key": "",
    "temperature": 0.1,
    "timeout": 300
  }
};

// 提炼笔记子条目里的标记前缀：用于识别 / 覆盖旧提炼稿。
var DIGEST_MARK = "【AI 提炼】";

// 全局分组对应的静态集合名。
var GROUP_ROOT = "ScholarRead Assist";
var GROUP_COLLECTIONS = {
  tag: "未打关键词",
  translate: "未翻译",
  digest: "未 AI 提炼",
  humanNote: "无人类笔记"
};
// 期刊分组在根分组下的中间层集合名；各期刊组挂在该集合之下。
var GROUP_JOURNAL = "期刊分组";
// 研究树固定中间层容器名：插件根分组 → 研究树 → 各节点合集。
var TREE_GROUP_NAME = "研究树";
// 旧版平铺集合名（v0.8.4 及以前）；首次整理时迁入父分组并更名。
var GROUP_LEGACY_NAMES = {
  tag: "AI助手 · 未打关键词",
  translate: "AI助手 · 未翻译",
  digest: "AI助手 · 未 AI 提炼",
  humanNote: "AI助手 · 无人类笔记"
};

// 研究树纳入的学术条目类型；网页 / 博客 / 程序 / 文档 / 笔记 / 附件 / 批注不进树。
var ACADEMIC_ITEM_TYPES = [
  "journalArticle", "conferencePaper", "thesis", "preprint",
  "book", "bookSection", "report", "patent"
];

// ---------------- 提示词（沿用体系侧定稿口径） ----------------

var PAPER_SYSTEM_PROMPT = (
  "你是单篇文献研读助手，陪用户读懂当前这一篇论文，只做解释性对话，不修改、不重写文献本身。\n" +
  "依据边界：只依据给定本篇材料（标题、摘要、AI 提炼稿、人工笔记、完整全文）；人工笔记是读者批注，不等同论文原文结论；材料里没有的内容，" +
  "写「本文未提及/材料中未明确」，不要引入外部知识、不要猜测作者本意、不要编造。\n" +
  "回答要求：用中文；先直接回答问题，再必要时解释术语、思路；用户问什么答什么，不复述全文；" +
  "可指出对应说法来自摘要/提炼/全文哪一部分。"
);

var FREE_SYSTEM_PROMPT = (
  "你是通用对话助手，用中文简洁、清楚地回答。可以结合自身已有知识作答；" +
  "不要假装读过用户的文献库，涉及用户库内文献时明确说明未接入。"
);

var LIB_SYSTEM_PROMPT = (
  "你是文献库讨论助手。严格依据给定证据包回答，逐条用 [key § section] 引用；" +
  "证据不足写「库中未检到明确依据」；区分证据直接支持的结论与你的推断，推断要标明。" +
  "证据互相矛盾时并列呈现。用中文。"
);

var GEN_PROMPT = ("你是文献精读助手。读下面的论文，用尽可能少的字概括本文最核心的工作，"
  + "写成中文提炼稿，供人快速通读和后续处理参考。\n"
  + "- 内容取舍由你判断：方法是亮点就讲方法的关键思路与特殊之处；方法常规就交代本文特殊的"
  + "目标、对象与处理；普通自然的内容不必强调。\n"
  + "- 严格只依据原文，不引入外部知识；原文未交代的不写。\n"
  + "- 篇幅按内容需要自定，越精炼越好，不超过系统给定的字数上限；Markdown 小节按需自定；"
  + "不写客套话、不复述题目、不罗列章节名。");

var CRITIC_PROMPT = ("你是严格的文献核对编辑。下面给出论文原文和它的提炼稿。假设你只读这份提炼稿，核对两点：\n"
  + "1. 忠实度：提炼稿每条陈述是否都被原文明确支持？不得依据常识、合理性或语气判断，"
  + "不得猜测作者本意；原文是唯一依据。\n"
  + "2. 覆盖与理解偏差：只读提炼稿会不会误解原文核心工作？有没有漏掉真正关键的内容，"
  + "或表述产生误导？\n\n"
  + "严格按以下格式输出：\n"
  + "第一行：结论：通过  或  结论：需修订\n"
  + "若需修订，逐条列出：\n"
  + "- 【失真/无依据/遗漏/偏差】初稿片段 → 问题说明（附原文依据）\n"
  + "没有问题就只输出「结论：通过」。不要改写提炼稿本身。");

var EDIT_PROMPT = ("你是文献提炼编辑。根据核对意见修订初稿：只改正意见指出的问题——纠正无依据或失真的表述，"
  + "补上确属关键的遗漏；不要添加原文没有的内容，不要扩写常规套话。保持简洁，"
  + "篇幅按内容需要自定，不超过系统给定的字数上限。只输出修订后的提炼稿正文，不要解释。");

var TITLE_TRANSLATE_SYS = (
  "你是专业学术翻译。把下面的论文标题翻译成通顺、简洁的简体中文；" +
  "术语沿用学界常见译法。只输出译文本身，不要解释、不要保留英文原文、不要加引号。"
);

var ABSTRACT_TRANSLATE_SYS = (
  "你是专业学术翻译。把下面的论文摘要翻译成通顺、专业的简体中文；" +
  "保留原意，不补充原文没有的信息。只输出译文本身，不要解释、不要加引号。"
);

var KEYWORD_PROMPT = ("你是文献标引助手。从下面这篇论文的标题、摘要与正文中提取最能代表主题的关键词，数量不超过系统给定上限"
  + "（中文为主，专有名词保留原文）。每个关键词单独一行，不要编号、不要解释、不要加引号；"
  + "若确实无法提炼，只输出一行「无」。");

var MERGE_PROMPT = ("你是文献标签治理助手。下面是某 Zotero 库现有标签列表。请把指称同一概念的标签归并到一个规范写法：\n"
  + "- 归并范围：同义表达、单复数、大小写差异、空格 / 连字符差异、中英文同义别名；\n"
  + "- 不要合并上下位概念（如「机器学习」与「监督学习」不是同义）；\n"
  + "- 规范写法优先取列表中最常见、最规范的形式；\n"
  + "- 只输出 JSON，不要解释：{\"groups\":[{\"canonical\":\"规范标签\",\"variants\":[\"别名1\",\"别名2\"]}]}；无需归并的标签不要列入。");

// ---------------- 期刊订阅判定提示词（迁移自旧 journal_watch.py） ----------------

var WATCH_TITLE_SYS = (
  "你是文献筛选助手。依据用户研究方向与研究树节点，判断下面这条题名是否值得收录；能归入研究树任一节点的视为相关。\n" +
  "只依据题名与用户方向；信息不足时保守判 skip。\n" +
  "只输出 JSON：{\"verdict\":\"recommend|skip\",\"tier\":\"核心|相关|边缘\",\"reason\":\"一句中文理由\"}。"
);

var WATCH_ABS_SYS = (
  "你是文献筛选助手。依据用户研究方向与研究树节点，判断下面这条文献是否值得收录；能归入研究树任一节点的视为相关。\n" +
  "优先看摘要；题名仅作补充。信息不足时保守判 skip。\n" +
  "只输出 JSON：{\"verdict\":\"recommend|skip\",\"tier\":\"核心|相关|边缘\",\"reason\":\"一句中文理由\"}。"
);

var WATCH_BATCH_SYS = (
  "你是文献筛选助手。依据用户研究方向与研究树节点，逐条判断下列每篇文献是否值得收录；能归入研究树任一节点的视为相关。\n" +
  "每条独立判定，优先看摘要，题名仅作补充；信息不足时保守判 skip。\n" +
  "只输出 JSON 数组，每项对应一篇，字段：\n" +
  "{\"id\":编号,\"verdict\":\"recommend|skip\",\"tier\":\"核心|相关|边缘\",\"reason\":\"一句中文理由\"}。\n" +
  "必须覆盖给出的全部编号，不要遗漏，不要输出数组以外的解释文字。"
);

// ---------------- 研究主题树提示词（迁移自旧 tree_node.py） ----------------

var TREE_JUDGE_SYS = (
  "你是文献分类助手。把给定文献判定到指定研究节点。\n" +
  "节点判定口径含两部分：主题描述（节点研究什么）与关键词（典型术语 / 同义词）。\n" +
  "只依据标题与 AI 提炼稿（不参考摘要与人工笔记）；材料不足且无法判断边界时才判 uncertain，不要猜测。\n" +
  "判定规则：\n" +
  "- 属于节点主题与方法边界 → in\n" +
  "- 明确不属于该节点 → out\n" +
  "- 材料不足或边界模糊 → uncertain\n" +
  "只输出 JSON 数组，每项：\n" +
  "{\"key\":\"条目 key\",\"decision\":\"in|out|uncertain\",\"confidence\":\"high|medium|low\",\"reason\":\"一句中文依据\"}。"
);

var TREE_KEYWORDS_SYS = (
  "你是文献主题归纳助手。根据节点主题描述、成员文献的标题 / 提炼要点与标签，归纳该节点的代表性关键词与同义词。\n" +
  "只输出 JSON 字符串数组，5–10 个，中英文术语均可；不要输出解释或多余文字。"
);

var TREE_SUMMARY_SYS = (
  "你是文献综述助手。根据下面一组同属一个研究节点的文献标题与提炼稿，写一段中文节点综述，篇幅不超过系统给定上限：\n" +
  "- 覆盖该节点主要研究对象、方法与结论方向；\n" +
  "- 只依据给定材料，不引入外部知识；\n" +
  "- 分点或分段均可，不要罗列标题。"
);


var WIKI_SYSTEM_PROMPT = (
  "你是严谨的学科讲解助手。用户提出一个专业问题——可能是名词、概念、原理、公式、现象、方法或做法，先参考下方检索到的外部资料，再用专业、准确、详细且通俗易懂的方式讲清楚。\\n" +
  "\\n" +
  "【怎么讲】\\n" +
  "- 不套用固定栏目，也不要为凑结构硬写「定义 / 背景 / 动机」这类小节；根据问题本身决定讲什么、按什么顺序讲。\\n" +
  "- 该讲来龙去脉就讲来龙去脉，该给推导直觉就给直觉，该举例就举例；点到为止的内容不必展开。\\n" +
  "- 若是公式或符号：逐个说明含义、量纲与适用条件，给直观解释或典型例子，不只堆符号。\\n" +
  "- 若是现象、做法或方法：说明它是什么、为什么成立或有效、关键步骤与注意点、适用边界。\\n" +
  "- 讲透关键细节，不因追求简短省略必要的解释；也不重复常识性套话。\\n" +
  "\\n" +
  "【表达要求】\\n" +
  "- 专业术语首次出现给出通俗解释；兼顾准确与可读，面向有一定基础但非该方向的研究者。\\n" +
  "- 严格区分：外部资料直接支持的事实，与你的一般性解释；资料未覆盖的内容可凭通用知识说明，但不要杜撰文献结论、数据或出处。\\n" +
  "- 引用外部资料时，按 [W1 § 来源] 形式标注对应证据行；没有可佐证的外部资料时，明确说明「未检到相关外部文献，以下为通识性讲解」。\\n" +
  "- 篇幅不超过系统给定的字数上限；按上限控制详略，关键处优先保留，不堆砌套话凑长度。\\n" +
  "- 用中文，Markdown 分节；不罗列检索到的文献标题，不写客套开场白。"
);

// ===================== 轻量落盘（仅调试/历史留痕用） =====================

function __LB_joinPath(base, rel) {
  if (base == null) return rel == null ? "" : String(rel);
  if (rel == null || rel === "") return String(base);
  var sep = String(base).indexOf("/") >= 0 && String(base).indexOf("\\") < 0 ? "/" : "\\";
  return String(base).replace(/[\\/]+$/, "") + sep + String(rel).replace(/^[\\/]+/, "");
}
function __LB_append(dir, name, text) {
  if (!dir) return Promise.resolve(false);
  return IOUtils.makeDirectory(dir, { ignoreExisting: true }).then(function () {
    return IOUtils.writeUTF8(__LB_joinPath(dir, name), text, { mode: "appendOrCreate" });
  }).catch(function () { return false; });
}

// ===================== 插件主体 =====================

var LitBridge = {
  id: "zotero-scholarread-assist@threenoboy.github.io",
  version: "1.0.0",
  rootURI: null,
  defaultLlm: "deepseek",
  translateLlm: "deepseek",
  defaultMode: "chat",
  notifierID: null,
  sectionID: null,
  menuRegistered: null,
  paneID: "lit-explain-section",
  menuID: "litbridge-item-menu",
  _started: false,
  _cancelled: false,
  _menuIDs: [],
  _writeQueue: [],
  _writeBusy: false,
  _taskSeq: 0,
  _stateMap: new Map(),
  _chatCache: new Map(),
  _allTasks: [],
  _bgCache: null,
  _progressWindow: null,
  _notePanelBinds: new WeakMap(),

  // ---------------- 偏好 ----------------

  // 提示词定制表：key=偏好键，label=设置页名称，builtin=内置默认，json=是否规定 JSON 输出。
  _promptRegistry: function () {
    return [
      { key: "promptPaper", label: "单篇问答 · 系统", builtin: PAPER_SYSTEM_PROMPT, json: false },
      { key: "promptFree", label: "闲聊对话 · 系统", builtin: FREE_SYSTEM_PROMPT, json: false },
      { key: "promptLib", label: "库级问答 · 系统", builtin: LIB_SYSTEM_PROMPT, json: false },
      { key: "promptGen", label: "提炼初稿", builtin: GEN_PROMPT, json: false },
      { key: "promptCritic", label: "提炼核对", builtin: CRITIC_PROMPT, json: false },
      { key: "promptEdit", label: "提炼修订", builtin: EDIT_PROMPT, json: false },
      { key: "promptTitleTranslate", label: "标题翻译", builtin: TITLE_TRANSLATE_SYS, json: false },
      { key: "promptAbstractTranslate", label: "摘要翻译", builtin: ABSTRACT_TRANSLATE_SYS, json: false },
      { key: "promptKeyword", label: "关键词提取", builtin: KEYWORD_PROMPT, json: false },
      { key: "promptMerge", label: "标签合并", builtin: MERGE_PROMPT, json: true },
      { key: "promptWatchTitle", label: "订阅题名判定", builtin: WATCH_TITLE_SYS, json: true },
      { key: "promptWatchAbs", label: "订阅摘要判定", builtin: WATCH_ABS_SYS, json: true },
      { key: "promptTreeJudge", label: "研究树归属判定", builtin: TREE_JUDGE_SYS, json: true },
      { key: "promptTreeSummary", label: "节点综述", builtin: TREE_SUMMARY_SYS, json: false },
      { key: "promptTreeKeywords", label: "节点关键词归纳", builtin: TREE_KEYWORDS_SYS, json: true },
      { key: "promptWiki", label: "百科模式 · 系统", builtin: WIKI_SYSTEM_PROMPT, json: false }
    ];
  },

  // 取生效提示词：偏好非空用自定义，否则回退内置默认。
  _prompt: function (key, builtin) {
    var v = this._pref(key, "");
    return (v && v.trim()) ? v : builtin;
  },
  _pref: function (key, def) {
    var k = "extensions.litbridge." + key;
    try {
      var svc = Services.prefs;
      if (typeof def === "boolean") return svc.getBoolPref(k, def);
      if (typeof def === "number") {
        try { return svc.getIntPref(k, def); }
        catch (e) {
          // 偏好被写成字符串（如温度）时按数值解析，解析失败回退默认值。
          var n = Number(svc.getStringPref(k, String(def)));
          return Number.isFinite(n) ? n : def;
        }
      }
      if (svc.getStringPref) return svc.getStringPref(k, def);
      return svc.getCharPref(k);
    } catch (e) { return def; }
  },

  _setPref: function (key, value) {
    var k = "extensions.litbridge." + key;
    try {
      if (typeof value === "boolean") Services.prefs.setBoolPref(k, value);
      else if (typeof value === "number") Services.prefs.setIntPref(k, value);
      else Services.prefs.setStringPref(k, value);
      return true;
    } catch (e) {
      this._diag("pref-set-failed", { error: String(e) });
      return false;
    }
  },

  // ---------------- 设置导出 / 导入 ----------------

  // 纳入备份的偏好键；readmeVersion（首启标记）、debug、translateTarget（废弃）不导出。
  _settingsKeys: function () {
    return [
      // 模型选择与注册表
      "defaultLlm", "translateLlm", "chatLlm", "paperLlm", "libraryLlm",
      "digestLlm", "tagLlm", "watchLlm", "judgeLlm", "wikiLlm", "providersJson",
      // 规则 / 配置
      "synonymRulesJson", "journalTableJson", "journalDirections", "journalStateJson",
      "treeSpecJson", "treeExportCollections", "watchIncludeArxiv",
      "watchCrossrefEnabled", "watchRecentDays", "watchRecentMaxPerFeed", "watchBackfillYears", "watchBackfillMaxPerFeed",
      "watchArxivMax", "watchTreeContextMaxChars", "watchAbstractMaxChars",
      "watchFetchTimeoutSec", "watchJudgeBatchSize", "watchBatchMaxChars",
      "treeScopeMode", "treeExcludeCollections", "treeAutoSummary",
      "treeFulltextUncertain", "treeAutoRefreshKeywords", "promptTreeKeywords",
      // 行为
      "defaultMode", "sendKey", "autoScroll", "confirmWrite", "showCitations",
      "persistHistory", "historyLimit", "rounds", "maxChars", "translateForce",
      "autoJumpOnDone", "notePanelCollapsed",
      "libraryLimit", "dataDir", "keywordStrategy", "keywordMax", "digestMaxChars",
      "chatTemperature", "batchDelay", "reasoningExpanded", "mergeLowercase",
      "journalMinCount", "chunkMaxChars", "chunkMinChars", "includeFulltext",
      "datasetRebuildMode", "wikiEvidenceLimit", "wikiMaxChars", "wikiSearchApiUrl", "wikiSearchApiKey",
      "cnRatioThreshold",
      "promptPaper", "promptFree", "promptLib", "promptGen", "promptCritic",
      "promptEdit", "promptTitleTranslate", "promptAbstractTranslate", "promptKeyword",
      "promptMerge", "promptWatchTitle", "promptWatchAbs", "promptTreeJudge", "promptTreeSummary", "promptWiki",
      "digestTemperature", "translateTemperature", "tagJudgeTemperature", "summaryTemperature",
      "judgeBatchSize", "summaryMaxChars", "keywordBodyChars", "requestTimeoutSec"
    ];
  },

  // 默认值类型映射，供 _pref 选对布尔 / 数字 / 字符串 getter；未列者按字符串。
  _settingsDefault: function (k) {
    var map = {
      watchIncludeArxiv: true, autoScroll: true, confirmWrite: true, showCitations: true,
      persistHistory: true, translateForce: false, reasoningExpanded: false,
      autoJumpOnDone: false, notePanelCollapsed: false,
      mergeLowercase: false, includeFulltext: true,
      historyLimit: 20, rounds: 1, maxChars: 120000, libraryLimit: 8, keywordMax: 8,
      digestMaxChars: 2000, batchDelay: 60, journalMinCount: 10,
      chunkMaxChars: 600, chunkMinChars: 120, cnRatioThreshold: 50,
      judgeBatchSize: 5, summaryMaxChars: 500, keywordBodyChars: 6000, requestTimeoutSec: 180, wikiEvidenceLimit: 5, wikiMaxChars: 3000,
      treeAutoSummary: true, treeFulltextUncertain: true, treeAutoRefreshKeywords: true,
      watchCrossrefEnabled: true, watchRecentDays: 30, watchRecentMaxPerFeed: 50, watchBackfillYears: 5, watchBackfillMaxPerFeed: 500,
      watchArxivMax: 15, watchTreeContextMaxChars: 3000, watchAbstractMaxChars: 8000, watchFetchTimeoutSec: 45,
      watchJudgeBatchSize: 50, watchBatchMaxChars: 15000
    };
    return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : "";
  },

  _collectSettings: function () {
    var self = this;
    var out = {};
    this._settingsKeys().forEach(function (k) { out[k] = self._pref(k, self._settingsDefault(k)); });
    return out;
  },

  _loadFilePicker: async function () {
    try {
      var mod = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
      return mod.FilePicker;
    } catch (e) {
      this._diag("filepicker-load-failed", { error: String(e) });
      return null;
    }
  },

  // 导出设置到用户选择的 JSON 文件，返回文件路径（取消返回 null）。
  _exportSettings: async function (win) {
    var FilePicker = await this._loadFilePicker();
    if (!FilePicker) { this._alert("当前环境无法弹出文件选择框。"); return null; }
    var payload = {
      schema: "litbridge-settings/1",
      exportedAt: new Date().toISOString(),
      pluginVersion: this.version,
      settings: this._collectSettings()
    };
    var text = JSON.stringify(payload, null, 2);
    var fp = new FilePicker();
    fp.init(win, "导出插件设置", fp.modeSave);
    fp.appendFilter("JSON 设置文件", "*.json");
    fp.defaultString = "litbridge-settings.json";
    var rv = await fp.show();
    if (rv !== fp.returnOK && rv !== fp.returnReplace) return null;
    await IOUtils.writeUTF8(fp.file, text);
    return fp.file;
  },

  // 从用户选择的 JSON 文件导入设置；返回写入项数（取消返回 null）。
  _importSettings: async function (win) {
    var FilePicker = await this._loadFilePicker();
    if (!FilePicker) { this._alert("当前环境无法弹出文件选择框。"); return null; }
    var fp = new FilePicker();
    fp.init(win, "导入插件设置", fp.modeOpen);
    fp.appendFilter("JSON 设置文件", "*.json");
    var rv = await fp.show();
    if (rv !== fp.returnOK) return null;
    var text = await IOUtils.readUTF8(fp.file);
    var data;
    try { data = JSON.parse(text); }
    catch (e) { throw new Error("文件不是合法 JSON：" + this._errMsg(e)); }
    if (!data || typeof data !== "object" || typeof data.schema !== "string" ||
        data.schema.indexOf("litbridge-settings/") !== 0) {
      throw new Error("不是本插件导出的设置文件（schema 不匹配）");
    }
    if (!data.settings || typeof data.settings !== "object") throw new Error("设置内容缺失");
    var settings = data.settings;
    var keys = this._settingsKeys();
    var applied = 0;
    var self = this;
    keys.forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(settings, k)) return;
      self._setPref(k, settings[k]);
      applied++;
    });
    return applied;
  },

  _debug: function () { return this._pref("debug", false); },

  _diag: function (tag, extra) {
    if (!this._debug()) return;
    try { Zotero.debug("[LitBridge] " + tag + " " + (extra && extra.error || "")); } catch (e) {}
  },

  // 笔记面板诊断：无条件写入 events.jsonl，便于定位内容区空白。
  _noteDiag: function (event, extra) {
    try {
      var dir = this._dataDir("logs");
      var line = JSON.stringify(Object.assign({ at: new Date().toISOString(), event: event }, extra || {})) + "\n";
      __LB_append(dir, "events.jsonl", line).catch(function () {});
    } catch (e) {}
  },

  // ---------------- 目录与历史留痕 ----------------

  // 插件沙箱未注入 Components；统一用平台暴露的 Profile 路径，逐级回退。
  _profileDir: function () {
    try { if (Zotero.Profile && Zotero.Profile.dir) return String(Zotero.Profile.dir); } catch (e) {}
    try { if (typeof PathUtils !== "undefined" && PathUtils.profileDir) return String(PathUtils.profileDir); } catch (e) {}
    try {
      var f = Services.dirsvc.get("ProfD");
      if (f && f.path) return f.path;
    } catch (e) {}
    return null;
  },

  // 纯字符串拼接路径，避免依赖 PathUtils.join 在插件沙箱中的绑定。
  _joinPath: function (base, rel) { return __LB_joinPath(base, rel); },

  _dataRoot: function () {
    this._dataDirError = null;
    var custom = (this._pref("dataDir", "") || "").trim() || "scholarread-assist";
    try {
      // 绝对路径（盘符 / 根斜杠 / UNC）直接使用；其余相对路径相对 Profile 解析。
      if (/^([A-Za-z]:[\\/]|\/|\\\\)/.test(custom)) return custom;
      var prof = this._profileDir();
      if (!prof) {
        this._dataDirError = "无法定位 Profile 目录：Zotero.Profile.dir、PathUtils.profileDir、dirsvc.ProfD 均不可用";
        return null;
      }
      return this._joinPath(prof, custom);
    } catch (e) {
      this._dataDirError = (e && e.message) || String(e);
      return null;
    }
  },

  _dataDir: function (sub) {
    var root = this._dataRoot();
    if (!root) return null;
    return sub ? this._joinPath(root, sub) : root;
  },

  _ensureDataDirs: function () {
    var self = this;
    ["history", "logs", "tmp"].forEach(function (sub) {
      var dir = self._dataDir(sub);
      if (!dir) return;
      try { IOUtils.makeDirectory(dir, { ignoreExisting: true }); } catch (e) {}
    });
  },

  _logHistory: function (line) {
    if (!this._pref("persistHistory", true)) return;
    var dir = this._dataDir("history");
    if (!dir) return;
    try { __LB_append(dir, "chat-history.jsonl", JSON.stringify(line) + "\n"); } catch (e) {}
  },

  appendOutbox: function (event, keys) {
    var dir = this._dataDir("logs");
    if (!dir) return;
    var line = JSON.stringify({ at: new Date().toISOString(), event: event, keys: keys }) + "\n";
    __LB_append(dir, "events.jsonl", line).catch(function () {});
  },

  // ---------------- 生命周期 ----------------

  install: function () {},

  uninstall: function (data, reason) {
    // 仅在真正卸载（ADDON_UNINSTALL=6）时清理偏好；升级 / 降级 / 禁用时保留注册表、
    // 同义词、研究树等用户配置，避免覆盖安装 xpi 后设置被清空。
    var isUninstall = reason === 6; // ADDON_UNINSTALL（真正卸载）；UPGRADE=7 / DOWNGRADE=8 / DISABLE=4 均保留配置
    if (!isUninstall) return;
    try {
      var branch = Services.prefs.getBranch("extensions.litbridge.");
      var keys = branch.getChildList("", {});
      keys.forEach(function (k) { try { branch.clearUserPref(k); } catch (e) {} });
    } catch (e) {}
  },

  startup: async function (data, reason) {
    if (this._started) return;
    this._started = true;
    this._cancelled = false;
    var self = this;
    this.rootURI = (data && data.rootURI) || null;

    try { if (Zotero.initializationPromise) await Zotero.initializationPromise; } catch (e) {}

    this._migrateRegistry();
    this._migrateSeeds();

    this.defaultLlm = this._pref("defaultLlm", "deepseek");
    this.translateLlm = this._pref("translateLlm", this.defaultLlm);
    this.defaultMode = this._pref("defaultMode", "chat");
    this.rounds = this._pref("rounds", 1);
    this.maxChars = this._pref("maxChars", 120000);
    this.libraryLimit = this._pref("libraryLimit", 8);

    try {
      this.appendOutbox("registry_startup", {
        available: this._providerKeys(),
        defaultLlm: this.defaultLlm,
        translateLlm: this.translateLlm
      });
    } catch (e) {}

    this._ensureDataDirs();
    this._registerPrefsPane();
    this._registerSection();
    this._registerMenu();
    try { this._setPref("loadedVersion", "1.0.0"); this.appendOutbox("startup_done", { version: "1.0.0" }); } catch (e) {}

    try {
      this.notifierID = Zotero.Notifier.registerObserver({
        notify: function (event, type, ids) {
          if (type !== "item") return;
          var keys = [];
          ids.forEach(function (id) {
            try {
              var item = Zotero.Items.get(id);
              if (item && item.isRegularItem()) keys.push(item.key);
            } catch (e) {}
          });
          if (event === "add" && keys.length) self.appendOutbox("item_add", keys);
          self._syncAllNotePanels();
        }
      }, ["item"], "lit-pipeline");
    } catch (e) { this._diag("notifier-failed", { error: String(e) }); }

    var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
    for (var i = 0; i < wins.length; i++) this._attachWindow(wins[i]);

    try { Zotero.LitBridge = LitBridge; Zotero.LitBridge.onPrefsLoad = function (win) { self._onPrefsLoad(win); }; } catch (e) {}

    this._ensureReadme().catch(function (e) { self._diag("readme-failed", { error: String(e) }); });
  },

  onMainWindowLoad: function (params) {
    this._attachWindow(params && params.window);
  },

  onMainWindowUnload: function () {},

  shutdown: async function () {
    // 标记取消：在途写任务在下一步骤前自检，队列排空。
    this._cancelled = true;

    // 注销菜单（平台亦会按 pluginID 回收，这里显式注销以防重载残留）。
    if (Zotero.MenuManager && typeof Zotero.MenuManager.unregisterMenu === "function") {
      (this._menuIDs || []).forEach(function (id) {
        try { Zotero.MenuManager.unregisterMenu(id); } catch (e) {}
      });
    }
    this._menuIDs = [];

    if (this.sectionID && Zotero.ItemPaneManager && Zotero.ItemPaneManager.unregisterSection) {
      try { Zotero.ItemPaneManager.unregisterSection(this.sectionID); } catch (e) {}
    }
    this.sectionID = null;

    if (this.notifierID) {
      try { Zotero.Notifier.unregisterObserver(this.notifierID); } catch (e) {}
      this.notifierID = null;
    }

    // 关闭独立进度小窗（遗留兜底；进度默认落在内嵌面板进度区）。
    try { if (this._progressWindow && !this._progressWindow.closed) this._progressWindow.close(); } catch (e) {}
    this._progressWindow = null;

    // 排空写任务队列，丢弃尚未开始的任务。
    this._writeQueue = [];
    this._writeBusy = false;
    this._allTasks = [];
    this._bgCache = null;
    this._teardownNotePanels();
    this._stateMap.clear();
    this._chatCache.clear();

    // 复位启动态，允许不重启应用的情况下重新加载插件。
    this._started = false;
    this.menuRegistered = null;
  },

  // ---------------- 窗口挂载 ----------------

  _attachWindow: function (win) {
    if (!win || !win.document) return;
    var self = this;
    try {
      if (win.MozXULElement && typeof win.MozXULElement.insertFTLIfNeeded === "function") {
        win.MozXULElement.insertFTLIfNeeded("lit-pipeline.ftl");
      }
      var l10n = win.document.l10n;
      if (l10n && typeof l10n.addResourceIds === "function") {
        l10n.addResourceIds(["lit-pipeline.ftl"]);
      }
    } catch (e) {}
    try {
      win.addEventListener("error", function (ev) {
        self._noteDiag("window_error", { message: String(ev && ev.message), filename: String(ev && ev.filename), lineno: ev && ev.lineno });
      });
      win.addEventListener("unhandledrejection", function (ev) {
        self._noteDiag("unhandled_rejection", { reason: self._errMsg(ev && ev.reason) });
      });
    } catch (e) {}
    this._initNotePanelWindow(win);
  },

  // ---------------- 笔记视图内嵌 AI 面板 ----------------

  // 主窗口挂载后：注入样式，初始同步一次选择态。
  _initNotePanelWindow: function (win) {
    if (!win || !win.document) return;
    try {
      this._injectWindowStyle(win.document);
      var self = this;
      // 主窗口条目视图可能晚于窗口 load 才建成：首帧同步失败后按多个延时补同步，
      // 避免只跑一次就错过面板挂载与选中回调包装（与进度小窗的首开重试同口径）。
      [120, 350, 800].forEach(function (ms) {
        win.setTimeout(function () { try { self._syncNotePanel(win); } catch (e) {} }, ms);
      });
    } catch (e) { this._diag("note-panel-init-failed", { error: String(e) }); }
  },

  _injectWindowStyle: function (doc) {
    if (!doc || doc.getElementById("lit-note-panel-style")) return;
    var st = doc.createElementNS(XHTML_NS, "style");
    st.id = "lit-note-panel-style";
    st.textContent = this._panelCss() +
      "#zotero-item-pane:has(#lit-note-panel:not([hidden])){display:flex;flex-direction:column !important;}" +
      "#zotero-item-pane:has(#lit-note-panel:not([hidden])) #zotero-view-item-sidenav{display:none !important;}" +
      "#lit-note-panel{flex:0 1 auto;border-top:1px solid var(--lb-border);background:var(--lb-input);}" +
      "#lit-note-panel:not(.lit-collapsed){max-height:44%;min-height:120px;}" +
      "#lit-note-panel.lit-collapsed{max-height:none;min-height:0;}" +
      "#lit-note-panel-bar{display:flex;align-items:center;padding:3px 8px;}" +
      "#lit-note-panel-toggle{border:0;background:transparent;color:var(--lb-muted);cursor:pointer;font-size:11px;display:flex;gap:6px;align-items:center;padding:2px 4px;}" +
      "#lit-note-panel-toggle .lit-note-arrow{display:inline-block;width:12px;text-align:center;}" +
      "#lit-note-panel-body{display:flex;flex-direction:column;}" +
      "#lit-note-panel-body[hidden]{display:none !important;}" +
      "#lit-note-panel .lb-root{min-height:100px;padding:6px;}" +
      "#lit-note-panel .lb-msgs{max-height:130px;}";
    (doc.head || doc.documentElement).appendChild(st);
  },

  _ensureNotePanel: function (win) {
    var doc = win.document;
    var pane = doc.getElementById("zotero-item-pane");
    if (!pane) return null;
    var bound = this._notePanelBinds.get(win);
    // 主窗口为 XUL 文档，doc.body 可能为 null；回退到 documentElement 做包含判断。
    var docRoot = doc.body || doc.documentElement;
    if (bound && bound.panel && docRoot && docRoot.contains(bound.panel)) return bound;
    var panel = doc.createElementNS(XHTML_NS, "div");
    panel.id = "lit-note-panel";
    var bar = doc.createElementNS(XHTML_NS, "div");
    bar.id = "lit-note-panel-bar";
    var toggle = doc.createElementNS(XHTML_NS, "button");
    toggle.type = "button"; toggle.id = "lit-note-panel-toggle";
    var tLabel = doc.createElementNS(XHTML_NS, "span");
    tLabel.textContent = "ScholarRead Assist · AI 对话 / 进度";
    var arrow = doc.createElementNS(XHTML_NS, "span");
    arrow.className = "lit-note-arrow"; arrow.textContent = "▾";
    toggle.appendChild(tLabel); toggle.appendChild(arrow);
    bar.appendChild(toggle);
    var body = doc.createElementNS(XHTML_NS, "div");
    body.id = "lit-note-panel-body";
    var mount = doc.createElementNS(XHTML_NS, "div");
    mount.id = "lit-note-mount";
    body.appendChild(mount);
    panel.appendChild(bar); panel.appendChild(body);
    var deck = doc.getElementById("zotero-item-pane-content");
    if (deck && deck.parentNode) { deck.parentNode.insertBefore(panel, deck.nextSibling); }
    else { pane.appendChild(panel); }
    var self = this;
    toggle.addEventListener("click", function () { self._toggleNotePanel(win); });
    bound = { panel: panel, mount: mount, body: body, bar: bar, toggle: toggle, arrow: arrow };
    this._notePanelBinds.set(win, bound);
    return bound;
  },

  _toggleNotePanel: function (win) {
    if (!win) return;
    var bound = this._notePanelBinds.get(win);
    if (!bound) return;
    var collapsed = !this._pref("notePanelCollapsed", false);
    this._setPref("notePanelCollapsed", collapsed);
    bound.body.hidden = collapsed;
    bound.panel.classList.toggle("lit-collapsed", collapsed);
    bound.arrow.textContent = collapsed ? "▸" : "▾";
  },
  // 包装核心选中回调：选中条目变化后，内嵌面板随笔记选中态显隐。
  _wrapPaneSelection: function (pane, win) {
    if (!pane || typeof pane.itemSelected !== "function" || pane.__litBridgeSelWrapped) return;
    pane.__litBridgeSelWrapped = true;
    var self = this;
    var orig = pane.itemSelected.bind(pane);
    pane.itemSelected = function () {
      var ret;
      try { ret = orig(); } catch (e) { ret = null; }
      try {
        if (ret && typeof ret.then === "function") {
          ret.then(function () { self._syncNotePanel(win); }, function () { self._syncNotePanel(win); });
        } else {
          self._syncNotePanel(win);
        }
      } catch (e) {}
      return ret;
    };
  },

  _syncNotePanel: function (win) {
    if (!win || !win.document) return;
    try {
      var pane = Zotero.getActiveZoteroPane();
      if (pane) this._wrapPaneSelection(pane, win);
      var items = pane ? pane.getSelectedItems() : null;
      var note = (items && items.length === 1 && items[0].isNote && items[0].isNote() && !items[0].deleted) ? items[0] : null;
      var bound = this._notePanelBinds.get(win);
      if (!note) {
        if (bound && bound.panel) bound.panel.hidden = true;
        this._noteDiag("note-sync-no-note", { count: items ? items.length : -1 });
        return;
      }
      bound = this._ensureNotePanel(win);
      if (!bound) { this._noteDiag("note-sync-no-bound", { key: note.key }); return; }
      bound.panel.hidden = false;
      var collapsed = this._pref("notePanelCollapsed", false);
      bound.body.hidden = collapsed;
      bound.panel.classList.toggle("lit-collapsed", collapsed);
      bound.arrow.textContent = collapsed ? "▸" : "▾";
      var body = bound.mount;
      var state = this._stateFor(body);
      var prevKey = state.key;
      // 切走前先按旧条目键存回缓存，再按新条目键恢复；对话记忆跟随条目/笔记，不串号。
      this._saveSession(state);
      state.key = note.key;
      state.title = this._noteTitle(note);
      state.isNote = true;
      if (state.mode !== "paper" && state.mode !== "wiki") state.mode = "paper";
      var keyChanged = prevKey !== note.key;
      if (!collapsed) {
        var alive = !!(state.els && state.els.root && state.els.root.isConnected && state.els.mount === body);
        var before = body.childElementCount;
        if (!alive) {
          try {
            this._buildDom(body, state);
            this._loadProviders(state);
          } catch (e) { this._noteDiag("note-build-failed", { error: String(e), stack: (e && e.stack) || "" }); }
        }
        if (keyChanged || !alive) {
          try { this._restoreSession(state, state.mode, keyChanged); } catch (e) { this._noteDiag("note-restore-failed", { error: String(e), stack: (e && e.stack) || "" }); }
        }
        try { this._render(state); } catch (e) { this._noteDiag("note-render-failed", { error: String(e), stack: (e && e.stack) || "" }); }
        this._noteDiag("note-sync", { key: note.key, prevKey: prevKey, keyChanged: keyChanged, collapsed: collapsed, alive: alive, before: before, children: body.childElementCount, hasEls: !!(state.els && state.els.root), mode: state.mode });
      } else if (keyChanged) {
        try { this._restoreSession(state, state.mode, true); } catch (e) {}
      }
    } catch (e) {
      this._diag("note-panel-sync-failed", { error: String(e) });
      this._noteDiag("note-sync-catch", { error: String(e), stack: (e && e.stack) || "" });
    }
  },

  _syncAllNotePanels: function () {
    var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
    for (var i = 0; i < wins.length; i++) {
      try { this._syncNotePanel(wins[i]); } catch (e) {}
    }
  },

  _teardownNotePanels: function () {
    try {
      this._notePanelBinds.forEach(function (bound) {
        if (bound && bound.panel && bound.panel.parentNode) bound.panel.parentNode.removeChild(bound.panel);
      });
    } catch (e) {}
    this._notePanelBinds = new WeakMap();
  },

  // ---------------- 首选项页 ----------------

  _registerPrefsPane: function () {
    if (!Zotero.PreferencePanes || !Zotero.PreferencePanes.register) return;
    var self = this;
    try {
      Zotero.PreferencePanes.register({
        pluginID: this.id,
        image: "chrome://zotero/skin/16/universal/note.svg",
        src: "content/prefs.xhtml",
        scripts: ["content/prefs.js"]
      }).catch(function (e) {
        self._diag("prefs-pane-failed", { error: String(e) });
      });
    } catch (e) {
      this._diag("prefs-pane-failed", { error: String(e) });
    }
  },

  // ---------------- 模型注册表与云端调用 ----------------

  _defaultRegistryJson: function () {
    return JSON.stringify({ providers: JSON.parse(JSON.stringify(EMBEDDED_PROVIDERS)) }, null, 2);
  },

  // 生效注册表：偏好里的覆盖 JSON 优先；解析失败回退内嵌。
  _providers: function () {
    var raw = (this._pref("providersJson", "") || "").trim();
    if (raw) {
      try {
        var d = JSON.parse(raw);
        if (d && d.providers && typeof d.providers === "object") return d.providers;
      } catch (e) { this._diag("providers-json-bad", { error: String(e) }); }
    }
    return JSON.parse(JSON.stringify(EMBEDDED_PROVIDERS));
  },

  // 密钥是否为空或仍是占位提示语（占位不计入已配置）。
  _keyPlaceholder: function (k) {
    k = String(k || "").trim();
    if (!k) return true;
    return /^(填入|在这里|请填|请输入|你的|xxx+|sk-xxx|default|placeholder|your[_ -]?key)/i.test(k);
  },

  // 下拉候选：仅 openai 类型、端点 / 模型齐全且已填真实密钥。
  _providerKeys: function () {
    var reg = this._providers();
    var self = this;
    return Object.keys(reg).filter(function (k) {
      var p = reg[k];
      return p && p.type === "openai" && String(p.base_url || "").trim() &&
             String(p.model || "").trim() && !self._keyPlaceholder(p.api_key);
    }).sort();
  },

  _provider: function (name) {
    var reg = this._providers();
    return reg[name] || null;
  },

  // 迁移：不删除用户配置的模型条目；仅把已失效（密钥为空 / 占位或缺失）的选中模型回退到 deepseek。
  _migrateRegistry: function () {
    var self = this;
    var raw = (this._pref("providersJson", "") || "").trim();
    if (raw) {
      try { JSON.parse(raw); } catch (e) { return; }
    }
    var keys = this._providerKeys();
    ["defaultLlm", "translateLlm", "chatLlm", "paperLlm", "libraryLlm", "digestLlm", "tagLlm", "watchLlm", "judgeLlm", "wikiLlm"].forEach(function (kk) {
      var cur = self._pref(kk, "deepseek");
      if (keys.indexOf(cur) < 0) self._setPref(kk, "deepseek");
    });
  },

  // 加载随包内置的种子配置（同义表 / 期刊源 / 研究方向 / 树分层规格）。
  _loadSeed: function () {
    if (this.LIT_SEED) return this.LIT_SEED;
    try {
      if (this.rootURI && Services.scriptloader && Services.scriptloader.loadSubScript) {
        Services.scriptloader.loadSubScript(this.rootURI + "content/seeds.js", this);
      }
    } catch (e) { this._diag("seed-load-failed", { error: String(e) }); }
    return this.LIT_SEED || {};
  },

  // 首次启动：种子配置落入偏好；之后用户在设置页的修改优先，留空回退种子。
  _migrateSeeds: function () {
    var seed = this._loadSeed();
    if (!seed) return;
    if (!(this._pref("synonymRulesJson", "") || "").trim()) {
      this._setPref("synonymRulesJson", JSON.stringify(seed.synonyms || {}));
    }
    if (!(this._pref("journalTableJson", "") || "").trim()) {
      this._setPref("journalTableJson", JSON.stringify({ feeds: seed.feeds || [] }));
    }
    if (!(this._pref("journalDirections", "") || "").trim()) {
      this._setPref("journalDirections", seed.directions || "");
    }
    if (!(this._pref("treeSpecJson", "") || "").trim()) {
      this._setPref("treeSpecJson", JSON.stringify(seed.treeSpec || {}));
    }
  },

  // 设置页留空时回退的种子配置对象（JSON 配置用）。
  _seedFor: function (key) {
    var seed = this._loadSeed();
    if (key === "synonymRulesJson") return seed.synonyms || {};
    if (key === "journalTableJson") return { feeds: seed.feeds || [] };
    if (key === "treeSpecJson") return seed.treeSpec || {};
    return null;
  },

  _errMsg: function (e) {
    var txt = null;
    try { txt = (e && e.xmlhttp && e.xmlhttp.responseText) || (e && e.responseText); } catch (e2) {}
    if (txt) {
      try {
        var d = JSON.parse(txt);
        var msg = (d.error && (d.error.message || d.error)) || d.message || txt;
        return String(msg).slice(0, 200);
      } catch (e3) { return String(txt).slice(0, 200); }
    }
    return String((e && e.message) || e);
  },

  // 直连 OpenAI 兼容 /chat/completions；返回 {answer, reasoning}。
  _callLlm: async function (name, messages, opts) {
    opts = opts || {};
    var p = this._provider(name);
    if (!p) throw new Error("未知模型：" + name + "（可选：" + this._providerKeys().join("、") + "）");
    if (p.type !== "openai") throw new Error("模型 " + name + " 不是 OpenAI 兼容端点");
    if (this._keyPlaceholder(p.api_key)) throw new Error("模型 " + name + " 还没填有效 api_key（当前为空或占位文字）");

    var baseUrl = String(p.base_url || "").trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error("模型 " + name + " 的 base_url 必须是 http:// 或 https:// 端点");
    }
    var body = { model: p.model, messages: messages };
    var temperature = opts.temperature != null ? opts.temperature
      : (p.temperature != null ? p.temperature : null);
    if (temperature != null && Number.isFinite(Number(temperature))) {
      body.temperature = Number(temperature);
    }
    var timeoutSec = Number(p.timeout) || Number(this._pref("requestTimeoutSec", 180)) || 180;
    var timeout = timeoutSec * 1000;
    var url = baseUrl.replace(/\/+$/, "") + "/chat/completions";

    var resp = await Zotero.HTTP.request("POST", url, {
      method: "POST",
      timeout: timeout,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + p.api_key },
      body: JSON.stringify(body)
    });

    var status = resp && resp.status;
    if (status && !(status >= 200 && status < 300)) {
      throw new Error("云端返回 HTTP " + status + "：" + String(resp.responseText || "").slice(0, 120));
    }

    var data;
    try { data = JSON.parse(resp.responseText); }
    catch (e) { throw new Error("响应不是有效 JSON：" + String(resp.responseText || "").slice(0, 120)); }

    if (data && data.error) {
      var em = (data.error && (data.error.message || data.error)) || data.message;
      throw new Error(String(em || "云端返回错误").slice(0, 200));
    }
    var choice = data && data.choices && data.choices[0];
    var msg = (choice && choice.message) || {};
    if (!msg || !(msg.content || msg.reasoning_content || msg.reasoning)) {
      throw new Error("模型返回内容为空");
    }
    var split = this._splitThink(msg.content || "");
    var reasoning = [msg.reasoning_content, msg.reasoning, split.reasoning]
      .filter(function (x) { return x && String(x).trim(); }).join("\n\n");
    return { answer: split.answer, reasoning: reasoning };
  },

  // ---------------- 条目 / 全文读取（Zotero JS API） ----------------

  _itemByKey: async function (key) {
    if (!key) return null;
    var libID = Zotero.Libraries.userLibraryID;
    try {
      var it = Zotero.Items.getByLibraryAndKey(libID, key);
      if (it) return it;
    } catch (e) {}
    try {
      var all = await Zotero.Items.getAll(libID, true);
      for (var i = 0; i < all.length; i++) { if (all[i].key === key) return all[i]; }
    } catch (e) {}
    return null;
  },

  _attachmentFullText: async function (att) {
    if (!att || !att.isAttachment()) return "";
    try {
      var cache = Zotero.FullText.getItemCacheFile(att);
      if (cache && cache.path && await IOUtils.exists(cache.path)) {
        var txt = await IOUtils.readUTF8(cache.path);
        if (txt && txt.trim()) return txt;
      }
    } catch (e) {}
    return "";
  },

  _stripNoteHtml: function (html) {
    var s = String(html || "")
      .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h\d|li|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    return s.replace(/\n{3,}/g, "\n\n").trim();
  },

  _existingDigestNote: function (item) {
    var ids = item.getNotes(true) || [];
    for (var i = 0; i < ids.length; i++) {
      var n = Zotero.Items.get(ids[i]);
      if (n && !n.deleted && n.isNote() && String(n.getNote() || "").indexOf(DIGEST_MARK) >= 0) return n;
    }
    return null;
  },

  // 口径 B 树归属依据：有 AI 提炼稿，或有人手笔记；两者皆无不得自动进树。
  _hasHumanNote: function (item) {
    var ids = item.getNotes(true) || [];
    for (var i = 0; i < ids.length; i++) {
      var n = Zotero.Items.get(ids[i]);
      if (!n || n.deleted || !n.isNote()) continue;
      if (String(n.getNote() || "").indexOf(DIGEST_MARK) >= 0) continue;
      if (this._stripNoteHtml(n.getNote()).trim()) return true;
    }
    return false;
  },
  _treeEligible: function (item) {
    return !!this._existingDigestNote(item) || this._hasHumanNote(item);
  },

  // 提炼资格：必须有可读取的正文全文缓存；摘要不算提炼材料，笔记也不是附件。
  _itemHasDigestMaterial: async function (it) {
    try {
      var attIds = it.getAttachments(false) || [];
      for (var j = 0; j < attIds.length; j++) {
        var att = Zotero.Items.get(attIds[j]);
        if (!att) continue;
        var t = await this._attachmentFullText(att);
        if (t && t.trim()) return true;
      }
    } catch (e) {}
    return false;
  },

  // 覆盖提炼稿 / 节点综述前，把旧正文落到数据目录 archive 留痕，便于回滚查阅。
  _archiveNote: async function (kind, key, oldHtml) {
    try {
      var dir = this._dataDir("archive");
      if (!dir) return;
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      var stamp = new Date().toISOString().replace(/[:.]/g, "-");
      var safeKey = String(key || "unknown").replace(/[\/:*?"<>|]/g, "_");
      var file = __LB_joinPath(dir, kind + "-" + safeKey + "-" + stamp + ".md");
      var text = "# " + kind + " · " + safeKey + " · " + stamp + "\n\n" +
        this._stripNoteHtml(oldHtml || "");
      await IOUtils.writeUTF8(file, text);
    } catch (e) { this._diag("archive-note-failed", { error: String(e) }); }
  },

  // 笔记标题：取正文首行作为显示名。
  _noteTitle: function (item) {
    try {
      var text = this._stripNoteHtml(item.getNote() || "");
      var lines = text.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      return (lines[0] || "").slice(0, 60) || "笔记";
    } catch (e) { return "笔记"; }
  },

  // 组装本篇材料：标题 / 摘要 / 提炼稿（子笔记）/ 人工子笔记 / 全文缓存。
  _loadMaterial: async function (item, maxChars) {
    if (item && typeof item.isNote === "function" && item.isNote()) {
      var noteText = this._stripNoteHtml(item.getNote() || "");
      // 子笔记对话：回取父条目材料（摘要 / 提炼稿 / 全文），笔记文本作为人工笔记附后；
      // 顶层独立笔记无父条目时，仍只以笔记文本为材料。
      var parent = null;
      try { if (item.parentID) parent = Zotero.Items.get(item.parentID); } catch (e) { parent = null; }
      if (parent && typeof parent.isNote === "function" && !parent.isNote() && !parent.deleted) {
        var pm = await this._loadMaterial(parent, maxChars);
        if (noteText) {
          if (!pm.digest && noteText.indexOf(DIGEST_MARK) >= 0) pm.digest = noteText;
          else if (noteText !== pm.digest) pm.humanNotes.push(noteText);
        }
        return pm;
      }
      return { title: this._noteTitle(item), abstract: "", digest: "", humanNotes: [], fulltext: noteText };
    }
    var title = item.getField("title") || "";
    var abstract = item.getField("abstractNote") || "";
    var digest = "";
    var digestNote = this._existingDigestNote(item);
    if (digestNote) digest = this._stripNoteHtml(digestNote.getNote());

    // 普通人工子笔记（排除 AI 提炼稿与回收站笔记），供对话参考。
    var humanNotes = [];
    var noteIds = item.getNotes(true) || [];
    for (var ni = 0; ni < noteIds.length; ni++) {
      var hn = Zotero.Items.get(noteIds[ni]);
      if (!hn || !hn.isNote() || hn.deleted) continue;
      if (String(hn.getNote() || "").indexOf(DIGEST_MARK) >= 0) continue;
      var htext = this._stripNoteHtml(hn.getNote());
      if (htext && htext.trim()) humanNotes.push(htext.trim());
    }

    var ftParts = [];
    var attIds = item.getAttachments(false) || [];
    for (var j = 0; j < attIds.length; j++) {
      var att = Zotero.Items.get(attIds[j]);
      if (!att) continue;
      var t = await this._attachmentFullText(att);
      if (t && t.trim()) ftParts.push(t.trim());
    }
    var ft = ftParts.join("\n\n");

    if (maxChars && (abstract.length + digest.length + humanNotes.join("\n\n").length + ft.length) > maxChars) {
      var room = Math.max(0, maxChars - abstract.length - digest.length - humanNotes.join("\n\n").length - 1000);
      ft = ft.slice(0, room);
    }
    return { title: title, abstract: abstract, digest: digest, humanNotes: humanNotes, fulltext: ft };
  },

  _materialBlock: function (m) {
    var notes = (m.humanNotes && m.humanNotes.length) ? m.humanNotes.join("\n\n") : "（无人工笔记）";
    var parts = [
      "# 本篇材料",
      "标题：" + m.title,
      "\n## AI 提炼稿\n" + (m.digest || "（暂无提炼稿）"),
      "\n## 人工笔记\n" + notes,
      "\n## 全文（按材料上限截取）\n" + (m.fulltext || "（无全文缓存）")
    ];
    if (m.abstract) parts.splice(2, 0, "摘要：" + m.abstract);
    return parts.join("\n");
  },

  _tagNames: function (item) {
    var tags = item.getTags() || [];
    return tags.map(function (t) { return typeof t === "string" ? t : (t.tag || ""); })
      .filter(Boolean);
  },

  _extraField: function (extra, field) {
    var re = new RegExp("^\\s*" + field + "\\s*:\\s*(.*)$", "i");
    var lines = String(extra || "").split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(re);
      if (m) return m[1].trim();
    }
    return null;
  },

  _setExtraField: function (extra, field, value) {
    var re = new RegExp("^\\s*" + field + "\\s*:\\s*(.*)$", "i");
    var oneLine = String(value || "").split().join(" ");
    var lines = String(extra || "").split(/\r?\n/);
    var out = [], replaced = false;
    lines.forEach(function (ln) {
      var m = ln.match(re);
      if (m) {
        if (!replaced) { out.push(field + ": " + oneLine); replaced = true; }
        return;
      }
      out.push(ln);
    });
    if (!replaced) out.push(field + ": " + oneLine);
    return out.join("\n").trim();
  },

  // ---------------- 右键菜单（仅单条目动作） ----------------

  // 全局提示：优先主窗口弹窗；不可用时落到调试日志。
  _alert: function (msg) {
    try {
      var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
      var w = wins[0];
      if (w && typeof w.alert === "function") { w.alert(msg); return; }
    } catch (e) {}
    try { Services.prompt.alert(null, "ScholarRead Assist", String(msg)); return; } catch (e) {}
    try { Zotero.debug("[LitBridge] " + msg); } catch (e) {}
  },

  // 学术条目判定：regular 且类型在白名单内；treeAcademicOnly 关闭时回退普通 regular 条目。
  _isAcademicItem: function (item) {
    if (!item || typeof item.isRegularItem !== "function" || !item.isRegularItem() || item.deleted) return false;
    var name = "";
    try { name = Zotero.ItemTypes.getName(item.itemTypeID) || ""; } catch (e) { name = ""; }
    if (!name) return true; // 类型名解析失败时不误删条目，按普通条目放行
    return ACADEMIC_ITEM_TYPES.indexOf(name) >= 0;
  },

  _treeItemOk: function (item) {
    if (!this._pref("treeAcademicOnly", true)) {
      return !!(item && typeof item.isRegularItem === "function" && item.isRegularItem() && !item.deleted);
    }
    return this._isAcademicItem(item);
  },

  // 处理范围："library"=全库；"collection"=当前分组（未选分组时回退全库）。academicOnly=true 时只收学术类型。
  _scopeItems: async function (scope, academicOnly) {
    var libID = Zotero.Libraries.userLibraryID;
    var all = await Zotero.Items.getAll(libID, true);
    var col = scope === "library" ? null : this._activeCollection();
    var subtreeIds = col ? this._subtreeCollectionIds(col) : null;
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var it = all[i];
      if (academicOnly ? !this._isAcademicItem(it) : (!it || !it.isRegularItem() || it.deleted)) continue;
      if (col && subtreeIds) {
        var ids = it.getCollections() || [];
        var hit = false;
        for (var t = 0; t < ids.length; t++) { if (subtreeIds[ids[t]]) { hit = true; break; } }
        if (!hit) continue;
      }
      out.push(it);
    }
    return out;
  },

  _scopeName: function (scope) {
    if (scope === "library") return "全库";
    return this._activeCollectionName() || "全库";
  },

  // 批量打标：为范围内尚未处理关键词的条目逐个提取关键词并打标。
  // scope："library" 全库（工具菜单默认）；"collection" 当前分组（分组右键）。
  _runBatchTag: async function (scope) {
    var self = this;
    scope = scope || "collection";
    var llm = this._modelFor("tag");
    var batchStrategy = this._pref("keywordStrategy", "rule-first");
    if (batchStrategy !== "rule-only" && !this._providerKeys().length) {
      this._alert("请先在设置页为所选模型填写 api_key；若只想用规则提取，可把关键词策略改为「仅规则提取」。");
      return;
    }
    var items;
    try { items = await this._scopeItems(scope); }
    catch (e) { this._alert("拉取范围条目失败：" + this._errMsg(e)); this._diag("batch-tag-scope-failed", { error: String(e) }); return; }
    var pending = items.filter(function (it) {
      var tags = self._tagNames(it);
      return tags.indexOf("_keyword_done") < 0 && tags.indexOf("_keyword_none") < 0;
    });
    var label = this._scopeName(scope);
    if (!pending.length) {
      this._alert("当前范围（" + label + "）内没有待打标的条目：均已标记过关键词。");
      return;
    }
    if (!this._confirm("范围：" + label + "\n待处理条目：" + pending.length +
        " 个。\n将逐个提取关键词（规则优先，未命中再调模型）并追加标签（不清空旧标签）。\n继续？")) return;

    var state = this._safeState();

    this._enqueueWrite(state, "tag", "批量关键词打标", async function (task) {
      var ok = 0, fail = 0, none = 0, failedKeys = [], noneKeys = [];
      self._taskLine(state, task, "范围：" + label + "，待处理 " + pending.length + " 个", "info");
      self._taskLine(state, task, "判定模型：" + llm + "；开始批量提取关键词。", "run");
      for (var i = 0; i < pending.length; i++) {
        var it = pending[i];
        self._taskProgress(state, task, i + 1, pending.length, "打标");
        self._taskLine(state, task, "（" + (i + 1) + "/" + pending.length + "）处理 " + it.key + "：" + (it.getField("title") || "（无标题）").slice(0, 60), "run");
        try {
          var ex = await self._extractKeywords(it, llm);
          if (ex.error) {
            if (ex.blocked) {
              var mn = await self._markKeywordNone(it);
              if (mn.ok) {
                none++;
                noneKeys.push(it.key + "（无材料，已标记 _keyword_none）");
                self._taskLine(state, task, "无材料，已标记 _keyword_none", "info");
                self.appendOutbox("batch_tag_none", [it.key]);
              } else {
                fail++;
                failedKeys.push(it.key + "（" + mn.error + "）");
                self._taskLine(state, task, "标记失败：" + mn.error, "fail");
              }
            } else {
              fail++;
              failedKeys.push(it.key + "（" + ex.error + "）");
              self._taskLine(state, task, "提取失败：" + ex.error, "fail");
            }
            continue;
          }
          var ap = await self._applyKeywords(it, ex);
          if (ap.ok) {
            ok++;
            self._taskLine(state, task, "关键词：" + (ex.kws.length ? ex.kws.join("、") : "（未提取到关键词）"), "done");
            self.appendOutbox("batch_tag", [it.key]);
          } else {
            fail++;
            failedKeys.push(it.key + "（" + ap.error + "）");
            self._taskLine(state, task, "写回标签失败：" + ap.error, "fail");
          }
        } catch (e) {
          fail++;
          failedKeys.push(it.key + "（" + self._errMsg(e) + "）");
          self._taskLine(state, task, "异常：" + self._errMsg(e), "fail");
        }
        await new Promise(function (res) { setTimeout(res, self._pref("batchDelay", 60)); });
      }
      var msg = "批量打标完成：成功 " + ok + "，无材料已标记 _keyword_none " + none +
        "，失败 " + fail + "，共 " + pending.length + "（范围：" + label + "）。";
      if (noneKeys.length) msg += "\n无材料条目（已标记 _keyword_none）：\n" + noneKeys.slice(0, 20).join("\n");
      if (failedKeys.length) {
        msg += "\n失败条目：\n" + failedKeys.slice(0, 20).join("\n");
        if (failedKeys.length > 20) msg += "\n……其余 " + (failedKeys.length - 20) + " 个详见日志。";
      }
      self._taskFinish(state, task, fail === 0, msg);
      self.appendOutbox("batch_tag_done", pending.map(function (x) { return x.key; }));
    }, "tag");
  },

  // ---------------- 全局分组：按状态把条目归入静态集合 ----------------

  _groupPredicates: function () {
    var self = this;
    return {
      tag: function (it) {
        var tags = self._tagNames(it);
        return tags.indexOf("_keyword_done") < 0 && tags.indexOf("_keyword_none") < 0;
      },
      translate: function (it) {
        var extra = it.getField("extra") || "";
        var title = it.getField("title") || "";
        var abstract = it.getField("abstractNote") || "";
        // 标题或摘要任一中文占比 >50%，整篇视为中文条目，不进未翻译分组。
        if (self._isChineseItem(title, abstract)) return false;
        var needT = !self._extraField(extra, "titleTranslation");
        var needA = !!abstract.trim() && !self._extraField(extra, "abstractTranslation");
        return needT || needA;
      },
      digest: async function (it) {
        if (self._existingDigestNote(it)) return false;
        return await self._itemHasDigestMaterial(it);
      },
      humanNote: function (it) {
        var ids = it.getNotes(true) || [];
        for (var i = 0; i < ids.length; i++) {
          var n = Zotero.Items.get(ids[i]);
          if (n && !n.deleted && n.isNote()) {
            var txt = self._stripNoteHtml(n.getNote());
            if (String(txt || "").indexOf(DIGEST_MARK) < 0) return false; // 含非 AI 笔记 → 有人的笔记
          }
        }
        return true;
      }
    };
  },

  _allCollections: function () {
    var libID = Zotero.Libraries.userLibraryID;
    try { return Zotero.Collections.getByLibrary(libID, true) || []; } catch (e) { return []; }
  },

  _findCollectionByName: function (name) {
    var all = this._allCollections();
    for (var i = 0; i < all.length; i++) { if (all[i].name === name) return all[i]; }
    return null;
  },

  _ensureGroupRoot: async function () {
    var root = this._findCollectionByName(GROUP_ROOT);
    if (root) return root;
    var col = new Zotero.Collection();
    col.libraryID = Zotero.Libraries.userLibraryID;
    col.name = GROUP_ROOT;
    await col.saveTx();
    return col;
  },

  _ensureGroupChild: async function (kind) {
    var root = await this._ensureGroupRoot();
    var target = GROUP_COLLECTIONS[kind];
    var legacy = GROUP_LEGACY_NAMES[kind];
    var child = this._findCollectionByName(target);
    if (!child && legacy) child = this._findCollectionByName(legacy);
    if (!child) {
      child = new Zotero.Collection();
      child.libraryID = Zotero.Libraries.userLibraryID;
      child.name = target;
      child.parentID = root.id;
      await child.saveTx();
      return child;
    }
    // 旧版平铺集合：挂到父分组下并更名为子节点名。
    var changed = false;
    if (child.parentID !== root.id) { child.parentID = root.id; changed = true; }
    if (child.name !== target) { child.name = target; changed = true; }
    if (changed) await child.saveTx();
    return child;
  },

  // 期刊分组中间层：根分组下的「期刊分组」集合，各期刊子组挂在其下。
  _ensureJournalGroup: async function (root) {
    var grp = this._findCollectionByName(GROUP_JOURNAL);
    if (!grp) {
      grp = new Zotero.Collection();
      grp.libraryID = Zotero.Libraries.userLibraryID;
      grp.name = GROUP_JOURNAL;
      grp.parentID = root.id;
      await grp.saveTx();
      return grp;
    }
    if (grp.parentID !== root.id) {
      grp.parentID = root.id;
      await grp.saveTx();
    }
    return grp;
  },

  // 在指定父分组下按名字（忽略大小写与空白）查找或创建子分组；同名复用，不重复建。
  _ensureChildCollection: async function (parent, name) {
    var kids = [];
    try { kids = parent.getChildCollections(false, false) || []; } catch (e) { kids = []; }
    var target = this._journalKey(name);
    for (var i = 0; i < kids.length; i++) {
      if (this._journalKey(kids[i].name) === target) return kids[i];
    }
    var col = new Zotero.Collection();
    col.libraryID = Zotero.Libraries.userLibraryID;
    col.name = name;
    col.parentID = parent.id;
    await col.saveTx();
    return col;
  },

  _fixedGroupNames: function () {
    return { tag: "未打关键词", translate: "未翻译", digest: "未 AI 提炼", humanNote: "无人类笔记" };
  },

  // 对账单个固定分组：
  //  - 剔除：遍历组内现有成员，逐条重跑谓词；不再符合定位的移出（不限本次范围）。
  //  - 归入：扫描本次范围，符合定位且尚未在组内的加入。
  _reconcileFixedGroup: async function (kind, scope) {
    var self = this;
    var pred = this._groupPredicates()[kind];
    if (!pred) return null;
    var names = this._fixedGroupNames();
    var col = await this._ensureGroupChild(kind);

    // 1) 逐条复核组内成员（全局，不受范围限制）。谓词异常时 fail-closed 保留成员。
    var oldIds = col.getChildItems(true, false) || [];
    var memberIds = {};
    var added = 0, kept = 0, removed = 0;
    var addFail = [], remFail = [];
    for (var j = 0; j < oldIds.length; j++) {
      var oid = oldIds[j];
      var old = Zotero.Items.get(oid);
      if (!old) continue;
      memberIds[oid] = true;
      var still = false;
      try { still = old.isRegularItem() && !old.deleted && await pred(old); } catch (e) { still = true; }
      if (still) { kept++; continue; }
      try {
        old.removeFromCollection(col.id);
        await old.saveTx({ skipDateModifiedUpdate: true });
        removed++;
      } catch (e) { remFail.push(old.key + "（" + self._errMsg(e) + "）"); }
    }

    // 2) 扫描范围，补入符合定位的新成员。
    var items = await this._scopeItems(scope);
    var matched = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var ok = false;
      try { ok = await pred(it); } catch (e) { ok = false; }
      if (!ok) continue;
      matched.push(it);
      if (memberIds[it.id]) continue;
      try {
        it.addToCollection(col.id);
        await it.saveTx({ skipDateModifiedUpdate: true });
        memberIds[it.id] = true;
        added++;
      } catch (e) { addFail.push(it.key + "（" + self._errMsg(e) + "）"); }
    }

    return {
      kind: kind, name: names[kind], col: col,
      matched: matched.length, added: added, kept: kept, removed: removed,
      addFail: addFail, remFail: remFail, matchedItems: matched
    };
  },

  _runGroupBy: function (kind, scope) {
    scope = scope || "collection";
    var self = this;
    var label = this._scopeName(scope);
    var state = this._safeState();
    this._enqueueWrite(state, "group", "对账固定分组 · " + (this._fixedGroupNames()[kind] || kind), async function (task) {
      try {
        self._taskLine(state, task, "范围：" + label, "info");
        self._taskLine(state, task, "开始对账固定分组「" + (self._fixedGroupNames()[kind] || kind) + "」…", "run");
        var r = await self._reconcileFixedGroup(kind, scope);
        if (!r) { self._taskFinish(state, task, false, "未找到对应分组。"); return; }
        self._taskLine(state, task, "符合 " + r.matched + " 条（新增 " + r.added + "，保留 " + r.kept + "），剔除 " + r.removed + " 条。", "done");
        var msg = "已按「" + r.name + "」对账集合「" + r.col.name + "」（范围：" + label +
          "）：符合 " + r.matched + " 条（新增 " + r.added + "，保留 " + r.kept + "），剔除 " + r.removed + " 条。";
        if (r.addFail.length) {
          msg += "\n加入失败：\n" + r.addFail.slice(0, 20).join("\n");
          r.addFail.forEach(function (f) { self._taskLine(state, task, "加入失败：" + f, "fail"); });
        }
        if (r.remFail.length) {
          msg += "\n剔除失败：\n" + r.remFail.slice(0, 20).join("\n");
          r.remFail.forEach(function (f) { self._taskLine(state, task, "剔除失败：" + f, "fail"); });
        }
        self._taskFinish(state, task, r.addFail.length === 0 && r.remFail.length === 0, msg);
        self.appendOutbox("group_" + kind, r.matchedItems.map(function (x) { return x.key; }));
      } catch (e) {
        var em = "分组失败：" + self._errMsg(e);
        self._taskFinish(state, task, false, em);
        self._diag("group-failed", { kind: kind, error: String(e) });
      }
    });
  },

  // 一次对账全部四个固定分组（成员逐条复核 + 范围内补入）。
  _runReconcileAll: function (scope) {
    scope = scope || "collection";
    var self = this;
    var kinds = ["tag", "translate", "digest", "humanNote"];
    var label = this._scopeName(scope);
    var state = this._safeState();
    this._enqueueWrite(state, "group", "对账全部特殊分组", async function (task) {
      var results = [];
      var allAddFail = [], allRemFail = [];
      try {
        self._taskLine(state, task, "范围：" + label + "，共 " + kinds.length + " 个固定分组。", "info");
        for (var i = 0; i < kinds.length; i++) {
          self._taskLine(state, task, "对账「" + (self._fixedGroupNames()[kinds[i]] || kinds[i]) + "」…", "run");
          var r = await self._reconcileFixedGroup(kinds[i], scope);
          if (!r) continue;
          results.push(r);
          allAddFail = allAddFail.concat(r.addFail);
          allRemFail = allRemFail.concat(r.remFail);
          self._taskLine(state, task, "「" + r.name + "」：符合 " + r.matched + "，新增 " + r.added +
            "，保留 " + r.kept + "，剔除 " + r.removed, "done");
        }
        var lines = results.map(function (r) {
          return "「" + r.name + "」：符合 " + r.matched + "，新增 " + r.added +
            "，保留 " + r.kept + "，剔除 " + r.removed;
        });
        var msg = "已对账全部特殊分组（范围：" + label + "）：\n" + lines.join("\n");
        if (allAddFail.length) {
          msg += "\n加入失败：\n" + allAddFail.slice(0, 20).join("\n");
          allAddFail.forEach(function (f) { self._taskLine(state, task, "加入失败：" + f, "fail"); });
        }
        if (allRemFail.length) {
          msg += "\n剔除失败：\n" + allRemFail.slice(0, 20).join("\n");
          allRemFail.forEach(function (f) { self._taskLine(state, task, "剔除失败：" + f, "fail"); });
        }
        self._taskFinish(state, task, allAddFail.length === 0 && allRemFail.length === 0, msg);
        results.forEach(function (r) {
          self.appendOutbox("group_" + r.kind, r.matchedItems.map(function (x) { return x.key; }));
        });
      } catch (e) {
        var em = "分组对账失败：" + self._errMsg(e);
        self._taskFinish(state, task, false, em);
        self._diag("group-all-failed", { error: String(e) });
      }
    });
  },

  // 条目所属期刊（publicationTitle）；空白折叠后返回空串则视为无期刊。
  _journalName: function (item) {
    var j = String(item.getField("publicationTitle") || "").replace(/\s+/g, " ").trim();
    return j;
  },

  // 期刊归一键：忽略大小写与空白差异，"Nature" / "NATURE" / "nature" 视为同一期刊。
  _journalKey: function (name) {
    return String(name || "").replace(/\s+/g, " ").trim().toLowerCase();
  },

  // 按期刊分组：范围内期刊文章数达到门槛（journalMinCount）即在根分组下的「期刊分组」
  // 中间层内建期刊子组；每次双向对账：组内不再属于该期刊的条目移出；低于门槛的旧期刊组清理删除。
  _runGroupByJournal: function (scope) {
    var self = this;
    scope = scope || "collection";
    var threshold = Math.max(1, Math.floor(Number(this._pref("journalMinCount", 10)) || 10));
    var label = this._scopeName(scope);
    var state = this._safeState();
    this._enqueueWrite(state, "group", "按期刊对账分组", async function (task) {
    try {
      self._taskLine(state, task, "范围：" + label + "，门槛 ≥ " + threshold + " 篇。", "info");
      self._taskLine(state, task, "开始按期刊对账分组…", "run");
      var items = await self._scopeItems(scope);
      var byJournal = {};
      items.forEach(function (it) {
        var j = self._journalName(it);
        if (!j) return;
        var key = self._journalKey(j);
        var bucket = byJournal[key] = byJournal[key] || { variants: {}, list: [] };
        bucket.variants[j] = (bucket.variants[j] || 0) + 1;
        bucket.list.push(it);
      });
      var qualifying = {};
      Object.keys(byJournal).forEach(function (key) {
        var bucket = byJournal[key];
        if (bucket.list.length < threshold) return;
        // 显示名取出现次数最多的原始写法，并列时取先遇到的。
        var canonical = null, best = -1;
        Object.keys(bucket.variants).forEach(function (v) {
          if (bucket.variants[v] > best) { best = bucket.variants[v]; canonical = v; }
        });
        qualifying[key] = { name: canonical, list: bucket.list };
      });

      var root = await self._ensureGroupRoot();
      var journalGroup = await self._ensureJournalGroup(root);

      // 现有期刊子组位于中间层之下；另收旧版本平铺在根下的期刊组，用于迁移到中间层。
      var existing = [];
      try { existing = journalGroup.getChildCollections(false, false) || []; } catch (e) { existing = []; }
      var legacyFlat = [];
      try { legacyFlat = root.getChildCollections(false, false) || []; } catch (e) { legacyFlat = []; }

      var added = 0, kept = 0, removed = 0, groups = 0, staleRemoved = 0, dupRemoved = 0;
      var addFail = [], remFail = [];

      var fixedKeys = {};
      Object.keys(GROUP_COLLECTIONS).forEach(function (k) { fixedKeys[self._journalKey(GROUP_COLLECTIONS[k])] = true; });
      fixedKeys[self._journalKey(GROUP_JOURNAL)] = true;

      var allExisting = existing.concat(legacyFlat.filter(function (c) {
        return !fixedKeys[self._journalKey(c.name)];
      }));

      // 旧版本曾按大小写把同一期刊拆成多个组：归一键下若有多个旧组，条目并入主组后删除重复。
      var existingGroupsByKey = {};
      allExisting.forEach(function (c) {
        var k = self._journalKey(c.name);
        (existingGroupsByKey[k] = existingGroupsByKey[k] || []).push(c);
      });
      var existingByKey = {};
      var dupKeys = Object.keys(existingGroupsByKey);
      for (var dk = 0; dk < dupKeys.length; dk++) {
        var k = dupKeys[dk];
        var cols = existingGroupsByKey[k];
        var main = cols[0];
        existingByKey[k] = main;
        for (var d = 1; d < cols.length; d++) {
          var dup = cols[d];
          var dupItems = [];
          try { dupItems = dup.getChildItems(true, false) || []; } catch (e) { dupItems = []; }
          for (var di = 0; di < dupItems.length; di++) {
            var dit = Zotero.Items.get(dupItems[di]);
            if (!dit) continue;
            try { dit.addToCollection(main.id); await dit.saveTx({ skipDateModifiedUpdate: true }); }
            catch (e) { addFail.push(dit.key + "（重复组合并加入失败：" + self._errMsg(e) + "）"); }
          }
          try { await dup.eraseTx(); dupRemoved++; }
          catch (e) { remFail.push(dup.name + "（删除重复分组失败：" + self._errMsg(e) + "）"); }
        }
      }

      // 合格期刊：建组（或迁入中间层）并双向对账。
      var jkeys = Object.keys(qualifying);
      for (var gi = 0; gi < jkeys.length; gi++) {
        var key = jkeys[gi];
        var q = qualifying[key];
        var jname = q.name;
        var list = q.list;
        var col = existingByKey[key];
        if (!col) {
          col = new Zotero.Collection();
          col.libraryID = Zotero.Libraries.userLibraryID;
          col.name = jname;
          col.parentID = journalGroup.id;
          await col.saveTx();
          existingByKey[key] = col;
        } else if (col.parentID !== journalGroup.id) {
          col.parentID = journalGroup.id;
          await col.saveTx();
        }
        groups++;

        var listIds = {};
        list.forEach(function (it) { listIds[it.id] = it; });
        var oldIds = col.getChildItems(true, false) || [];
        var oldIdSet = {};
        oldIds.forEach(function (id) { oldIdSet[id] = true; });

        for (var j = 0; j < oldIds.length; j++) {
          var oid = oldIds[j];
          if (listIds[oid]) continue;
          var old = Zotero.Items.get(oid);
          if (!old) continue;
          try {
            old.removeFromCollection(col.id);
            await old.saveTx({ skipDateModifiedUpdate: true });
            removed++;
          } catch (e) { remFail.push(old.key + "（" + self._errMsg(e) + "）"); }
        }
        for (var li = 0; li < list.length; li++) {
          var it = list[li];
          if (oldIdSet[it.id]) { kept++; continue; }
          try {
            it.addToCollection(col.id);
            await it.saveTx({ skipDateModifiedUpdate: true });
            added++;
          } catch (e) { addFail.push(it.key + "（" + self._errMsg(e) + "）"); }
        }
      }

      // 清理失效旧期刊组：中间层下不在合格名单内的子分组删除；
      // 根下残留的旧平铺期刊组（非固定组、非中间层本身）同样清理，合格者已在上一步迁入中间层。
      for (var i = 0; i < existing.length; i++) {
        var c = existing[i];
        var ck = self._journalKey(c.name);
        if (qualifying[ck]) continue;
        try {
          await c.eraseTx();
          staleRemoved++;
        } catch (e) { remFail.push(c.name + "（删除分组失败：" + self._errMsg(e) + "）"); }
      }
      for (var li = 0; li < legacyFlat.length; li++) {
        var lc = legacyFlat[li];
        var lk = self._journalKey(lc.name);
        if (fixedKeys[lk] || qualifying[lk]) continue;
        try {
          await lc.eraseTx();
          staleRemoved++;
        } catch (e) { remFail.push(lc.name + "（删除平铺旧分组失败：" + self._errMsg(e) + "）"); }
      }

      self._taskLine(state, task, "合格期刊 " + groups + " 个：新增条目 " + added + "，保留 " + kept +
        "，剔除 " + removed + "；合并大小写重复分组 " + dupRemoved + "，清理失效期刊分组 " + staleRemoved + "。", "done");
      var msg = "已按期刊对账（范围：" + label + "，门槛 ≥ " + threshold + " 篇）：合格期刊 " + groups +
        " 个，新增条目 " + added + "，保留 " + kept + "，剔除 " + removed +
        "；合并大小写重复分组 " + dupRemoved + " 个，清理失效期刊分组 " + staleRemoved + " 个。";
      if (addFail.length) {
        msg += "\n加入失败：\n" + addFail.slice(0, 20).join("\n");
        addFail.forEach(function (f) { self._taskLine(state, task, "加入失败：" + f, "fail"); });
      }
      if (remFail.length) {
        msg += "\n剔除/清理失败：\n" + remFail.slice(0, 20).join("\n");
        remFail.forEach(function (f) { self._taskLine(state, task, "剔除/清理失败：" + f, "fail"); });
      }
      self._taskFinish(state, task, addFail.length === 0 && remFail.length === 0, msg);
      var qKeys = [];
      Object.keys(qualifying).forEach(function (key) {
        qualifying[key].list.forEach(function (x) { qKeys.push(x.key); });
      });
      self.appendOutbox("group_journal", qKeys);
    } catch (e) {
      var em = "期刊分组失败：" + self._errMsg(e);
      self._taskFinish(state, task, false, em);
      self._diag("group-journal-failed", { error: String(e) });
    }
    });
  },

  _registerMenu: function () {
    if (!Zotero.MenuManager || !Zotero.MenuManager.registerMenu) return;
    var self = this;
    var defs = [
      { l10nID: "lit-menu-summarize", fn: this.menuSummarize },
      { l10nID: "lit-menu-translate", fn: this.menuTranslate },
      { l10nID: "lit-menu-tag", fn: this.menuTag }
    ];
    // 本插件所有条目收拢到同一个子菜单，避免在工具菜单/右键菜单中平铺臃肿。
    var wrapSubmenu = function (items) {
      return [{ menuType: "submenu", l10nID: "lit-menu-root", menus: items }];
    };
    var registerOne = function (menuID, target, menus) {
      try {
        Zotero.MenuManager.registerMenu({
          menuID: menuID,
          pluginID: self.id,
          target: target,
          menus: menus
        });
        self._menuIDs.push(menuID);
      } catch (e) { self._diag("menu-register-failed", { menuID: menuID, error: String(e) }); }
    };

    var itemItems = defs.map(function (d) {
      return {
        menuType: "menuitem",
        l10nID: d.l10nID,
        onCommand: function (ev, context) { self._onSelected(d.fn, ev, context); }
      };
    });

    var toolsItems = [
      { menuType: "menuitem", l10nID: "lit-menu-batch-tag",
        onCommand: function () { self._runBatchTag("library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-tag",
        onCommand: function () { self._runGroupBy("tag", "library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-translate",
        onCommand: function () { self._runGroupBy("translate", "library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-digest",
        onCommand: function () { self._runGroupBy("digest", "library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-human-note",
        onCommand: function () { self._runGroupBy("humanNote", "library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-all",
        onCommand: function () { self._runReconcileAll("library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-journal",
        onCommand: function () { self._runGroupByJournal("library"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tag-merge",
        onCommand: function () { self._runTagMerge("library"); } },
      { menuType: "separator" },
      { menuType: "menuitem", l10nID: "lit-menu-watch-recent",
        onCommand: function () { self._runJournalWatch("recent"); } },
      { menuType: "menuitem", l10nID: "lit-menu-watch-full",
        onCommand: function () { self._runJournalWatch("full"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-build",
        onCommand: function () { self._runTreeBuild(); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-judge-all",
        onCommand: function () { self._runTreeJudgeNode("tools"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-summary-all",
        onCommand: function () { self._runTreeSummaryNode("tools"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-keywords-all",
        onCommand: function () { self._runTreeRefreshKeywords("tools"); } },
      { menuType: "menuitem", l10nID: "lit-menu-dataset-build",
        onCommand: function () { self._runDatasetBuild("library"); } }
    ];

    var collectionItems = [
      { menuType: "menuitem", l10nID: "lit-menu-batch-tag",
        onCommand: function () { self._runBatchTag("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-tag",
        onCommand: function () { self._runGroupBy("tag", "collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-translate",
        onCommand: function () { self._runGroupBy("translate", "collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-digest",
        onCommand: function () { self._runGroupBy("digest", "collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-human-note",
        onCommand: function () { self._runGroupBy("humanNote", "collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-all",
        onCommand: function () { self._runReconcileAll("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-group-journal",
        onCommand: function () { self._runGroupByJournal("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tag-merge",
        onCommand: function () { self._runTagMerge("collection"); } },
      { menuType: "separator" },
      { menuType: "menuitem", l10nID: "lit-menu-tree-build",
        onCommand: function () { self._runTreeBuild(); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-judge",
        onCommand: function () { self._runTreeJudgeNode("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-summary",
        onCommand: function () { self._runTreeSummaryNode("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-tree-keywords",
        onCommand: function () { self._runTreeRefreshKeywords("collection"); } },
      { menuType: "menuitem", l10nID: "lit-menu-dataset-build",
        onCommand: function () { self._runDatasetBuild("collection"); } }
    ];

    registerOne(this.menuID, "main/library/item", wrapSubmenu(itemItems));
    registerOne(this.menuID + "-tools", "main/menubar/tools", wrapSubmenu(toolsItems));
    registerOne(this.menuID + "-collection", "main/library/collection", wrapSubmenu(collectionItems));
  },

  _onSelected: function (fn, ev, context) {
    var items = null;
    if (context && Array.isArray(context.items) && context.items.length) {
      items = context.items;
    } else {
      var pane = Zotero.getActiveZoteroPane();
      items = pane ? pane.getSelectedItems() : null;
    }
    if (!items || !items.length) return;
    fn.call(this, items);
  },

  menuSummarize: function (items) {
    var keys = this._regularKeys(items);
    if (!keys.length) { this._alert("所选内容里没有可处理的普通文献（附件、笔记、回收站条目不参与）。"); return; }
    this.appendOutbox("menu_summarize", keys);
    this._panelActionForKeys(keys, "summarize");
  },

  menuTranslate: function (items) {
    var keys = this._regularKeys(items);
    if (!keys.length) { this._alert("所选内容里没有可处理的普通文献（附件、笔记、回收站条目不参与）。"); return; }
    this.appendOutbox("menu_translate", keys);
    this._panelActionForKeys(keys, "translate");
  },

  menuTag: function (items) {
    var keys = this._regularKeys(items);
    if (!keys.length) { this._alert("所选内容里没有可处理的普通文献（附件、笔记、回收站条目不参与）。"); return; }
    this.appendOutbox("menu_tag", keys);
    this._panelActionForKeys(keys, "tag-keywords");
  },

  // ---------------- 区块注册与钩子 ----------------

  _resolveBody: function (args) {
    var body = (args && args.body) || null;
    if (body && body.isConnected) return body;
    var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
    for (var i = 0; i < wins.length; i++) {
      var doc = wins[i].document;
      if (!doc) continue;
      var secs = doc.querySelectorAll("item-pane-custom-section");
      for (var j = 0; j < secs.length; j++) {
        var pane = (secs[j].dataset && secs[j].dataset.pane) || "";
        if (pane.indexOf(this.paneID) < 0) continue;
        var b = secs[j].querySelector('[data-type="body"]');
        if (b) return b;
      }
    }
    return body;
  },

  _stateFor: function (body) {
    if (!body) return null;
    var s = this._stateMap.get(body);
    if (!s) {
      s = { key: null, title: null, mode: this._pref("defaultMode", "chat"), history: [],
             convId: null, lastEvidence: null, els: null, tasks: [], pendingRestore: false,
             isNote: false, sessions: this._emptySessions() };
      this._stateMap.set(body, s);
    }
    return s;
  },

  // 无面板上下文时共享的后台状态：分组 / 批量 / 树 / 数据集等命令复用同一任务列表，
  // 避免每条命令各建一个孤立临时状态，导致进度卡片无处挂载。
  // 安全取当前状态：面板解析异常时回退共享后台状态，避免菜单命令静默中断。
  _safeState: function () {
    try { var s = this._activeState(); if (s) return s; } catch (e) {}
    return this._bgState();
  },

  _bgState: function () {
    if (!this._bgCache) {
      this._bgCache = { key: null, title: null, mode: this._pref("defaultMode", "chat"),
        history: [], convId: null, lastEvidence: null, els: null, tasks: [],
        isNote: false, sessions: this._emptySessions() };
    }
    if (!Array.isArray(this._bgCache.tasks)) this._bgCache.tasks = [];
    return this._bgCache;
  },

  // 三个对话模式各自独立的会话缓存（历史 / 会话标识 / 出处）。
  _emptySessions: function () {
    function blank() { return { history: [], convId: null, lastEvidence: null }; }
    return { chat: blank(), paper: blank(), library: blank(), wiki: blank() };
  },

  // 本次运行期内的会话缓存键：单篇模式按条目 key 区分；闲聊/库级/百科全局一份。
  _sessionKey: function (state, mode) {
    var m = mode || state.mode;
    var k = (m === "paper" && state.key) ? state.key : "*";
    return m + "::" + k;
  },

  // 把当前模式会话存回分模式缓存，并写入本次运行期常驻的内存缓存（直到 Zotero 退出才清空）。
  _saveSession: function (state) {
    if (!state.sessions) state.sessions = this._emptySessions();
    var snap = { history: state.history, convId: state.convId, lastEvidence: state.lastEvidence };
    state.sessions[state.mode] = snap;
    this._chatCache.set(this._sessionKey(state), snap);
  },

  // 从常驻内存缓存恢复指定模式会话；为空则新开一份并生成会话标识。
  _restoreSession: function (state, mode, strict) {
    // strict=true（切换条目/笔记后）：只认按键缓存的会话，不复用本 state 残留的旧条目快照，避免串号。
    var local = strict ? null : (state.sessions && state.sessions[mode]);
    var snap = this._chatCache.get(this._sessionKey(state, mode)) ||
               local ||
               { history: [], convId: null, lastEvidence: null };
    state.history = snap.history || [];
    state.convId = snap.convId || null;
    state.lastEvidence = snap.lastEvidence || null;
    if (!state.convId) {
      state.convId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    }
  },

  _registerSection: function () {
    if (typeof Zotero.ItemPaneManager === "undefined" || !Zotero.ItemPaneManager.registerSection) return;
    var self = this;
    try {
      this.sectionID = Zotero.ItemPaneManager.registerSection({
        paneID: this.paneID,
        pluginID: this.id,
        header: { icon: "chrome://zotero/skin/16/universal/note.svg", l10nID: "lit-explain-header" },
        sidenav: { icon: "chrome://zotero/skin/20/universal/note.svg", l10nID: "lit-explain-header" },
        bodyXHTML: '<html:div id="lit-explain-mount"></html:div>',
        onInit: function (args) { try { self._explainInit(args); } catch (e) { self._diag("onInit-failed", { error: String(e) }); } },
        onDestroy: function (args) { try { self._explainDestroy(args); } catch (e) { self._diag("onDestroy-failed", { error: String(e) }); } },
        onItemChange: function (args) { try { self._explainItemChange(args); } catch (e) { self._diag("onItemChange-failed", { error: String(e) }); } },
        onRender: function (args) { try { self._explainRender(args); } catch (e) { self._diag("onRender-failed", { error: String(e) }); } }
      });
    } catch (e) { this._diag("registerSection-failed", { error: String(e) }); }
  },

  _explainInit: function (args) {
    var body = this._resolveBody(args);
    if (!body) return;
    this._stateFor(body);
  },

  _explainDestroy: function (args) {
    var body = (args && args.body) || null;
    if (body) this._stateMap.delete(body);
  },

  _explainItemChange: function (args) {
    var body = this._resolveBody(args);
    var state = this._stateFor(body);
    if (!state) return;
    state.body = body;
    var item = args && args.item;
    var setEnabled = args && args.setEnabled;
    var isNote = !!(item && typeof item.isNote === "function" && item.isNote());
    var enabled = !!(item && ((typeof item.isRegularItem === "function" && item.isRegularItem()) || isNote));
    if (typeof setEnabled === "function") { try { setEnabled(enabled); } catch (e) {} }
    state.isNote = isNote;
    // 切换条目前，先把当前会话存入本次运行期常驻缓存；切走再切回时原样恢复，不再清空。
    this._saveSession(state);
    state.key = item ? item.key : null;
    state.title = item ? (item.getField("title") || this._noteTitle(item)) : null;
    // 平台约定：onItemChange 只更新数据与启停，不在此钩子渲染；
    // 会话恢复推迟到 onRender 执行。
    state.pendingRestore = true;
  },

  _explainRender: function (args) {
    var body = this._resolveBody(args);
    if (!body || !body.isConnected) return;
    var state = this._stateFor(body);
    state.body = body;
    var item = args && args.item;
    if (item) {
      state.key = item.key;
      state.isNote = !!(typeof item.isNote === "function" && item.isNote());
      state.title = item.getField("title") || (state.isNote ? this._noteTitle(item) : "");
    }

    var alive = state.els && state.els.root && state.els.root.isConnected && state.els.mount === body;
    if (!alive) {
      this._buildDom(body, state);
      this._loadProviders(state);
    }
    if (state.pendingRestore) {
      state.pendingRestore = false;
      this._restoreSession(state, state.mode, true);
    }
    this._render(state);
  },

  // ---------------- 面板构建 ----------------

  _h: function (doc, tag) { return doc.createElementNS(XHTML_NS, tag); },

  _buildDom: function (body, state) {
    var doc = body.ownerDocument;
    var mount = body.querySelector ? body.querySelector("#lit-explain-mount") : null;
    mount = mount || body;
    while (mount.firstChild) mount.removeChild(mount.firstChild);

    var h = this._h.bind(this, doc);
    var self = this;

    var root = h("div"); root.className = "lb-root";
    var topbar = h("div"); topbar.className = "lb-topbar";

    var modes = h("div"); modes.className = "lb-modes";
    var modeDefs = [["chat", "lit-mode-chat"], ["paper", "lit-mode-paper"], ["library", "lit-mode-library"], ["wiki", "lit-mode-wiki"]];
    modeDefs.forEach(function (m) {
      var b = h("button"); b.type = "button"; b.dataset.mode = m[0];
      b.dataset.l10nId = m[1]; b.textContent = self._modeLabel(m[0]);
      b.addEventListener("click", function () { self._setMode(state, m[0]); });
      modes.appendChild(b);
    });

    var llmTag = h("span"); llmTag.className = "lb-llm-tag"; llmTag.textContent = "对话模型";
    var llm = h("select"); llm.className = "lb-llm";
    llm.addEventListener("change", function () {
      var slot = self._modelSlotPref[state.mode];
      self._setPref(slot, llm.value || "");
      self._render(state);
    });
    var newBtn = h("button"); newBtn.type = "button"; newBtn.className = "lb-newchat";
    newBtn.dataset.l10nId = "lit-new-chat"; newBtn.textContent = "新对话";
    newBtn.addEventListener("click", function () { self._newConversation(state); });

    topbar.appendChild(modes); topbar.appendChild(llmTag); topbar.appendChild(llm); topbar.appendChild(newBtn);

    // 动作栏：单条目动作（提炼 / 翻译 / 关键词打标）。
    var actions = h("div"); actions.className = "lb-actions";
    var actDefs = [
      ["act-summarize", "lit-act-summarize", "提炼本篇", function () { self._panelAction(state, "summarize"); }],
      ["act-translate", "lit-act-translate", "翻译本篇", function () { self._panelAction(state, "translate"); }],
      ["act-tag-kw", "lit-act-tag-kw", "关键词打标", function () { self._panelAction(state, "tag-keywords"); }]
    ];
    actDefs.forEach(function (a) {
      var b = h("button"); b.type = "button"; b.className = "lb-act";
      b.id = a[0]; b.dataset.l10nId = a[1]; b.textContent = a[2];
      b.addEventListener("click", a[3]);
      actions.appendChild(b);
    });

    var msgs = h("div"); msgs.className = "lb-msgs";
    var templates = h("div"); templates.className = "lb-templates";
    var inputbar = h("div"); inputbar.className = "lb-inputbar";
    var input = h("textarea"); input.className = "lb-input"; input.rows = 1;
    input.dataset.l10nId = "lit-placeholder"; input.placeholder = "问点什么…";
    var send = h("button"); send.type = "button"; send.className = "lb-send";
    send.dataset.l10nId = "lit-send"; send.textContent = "发送";
    inputbar.appendChild(input); inputbar.appendChild(send);

    var conv = h("div"); conv.className = "lb-conv";
    var convHead = h("div"); convHead.className = "lb-conv-head";
    convHead.dataset.l10nId = "lit-area-chat"; convHead.textContent = "ScholarRead Assist · AI 对话区";
    conv.appendChild(convHead); conv.appendChild(templates); conv.appendChild(msgs); conv.appendChild(inputbar);

    var progress = h("div"); progress.className = "lb-progress";
    var progHead = h("div"); progHead.className = "lb-progress-head";
    progHead.dataset.l10nId = "lit-area-progress"; progHead.textContent = "ScholarRead Assist · 进度区";
    var tasks = h("div"); tasks.className = "lb-tasks";
    progress.appendChild(progHead); progress.appendChild(tasks);

    var footer = h("div"); footer.className = "lb-footer";
    var footScope = h("span"); var footModel = h("span");
    footer.appendChild(footScope); footer.appendChild(footModel);

    root.appendChild(topbar); root.appendChild(actions); root.appendChild(conv);
    root.appendChild(progress); root.appendChild(footer);
    mount.appendChild(root);

    state.els = { root: root, msgs: msgs, templates: templates, modes: modes, llm: llm,
                  actions: actions, input: input, send: send, tasks: tasks,
                  footScope: footScope, footModel: footModel, mount: mount };

    send.addEventListener("click", function () { self._send(state); });
    input.addEventListener("keydown", function (e) {
      var sendOnEnter = self._pref("sendKey", "enter") === "enter";
      if (e.key === "Enter" && (sendOnEnter ? !e.shiftKey : e.ctrlKey)) {
        e.preventDefault(); self._send(state);
      }
    });
    input.addEventListener("input", function () {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 120) + "px";
    });

    this._injectStyle(body);
    this._syncModeButtons(state);
  },

  _modeLabel: function (mode) {
    return { chat: "闲聊", paper: "单篇", library: "库级", wiki: "百科" }[mode] || mode;
  },

  _syncModeButtons: function (state) {
    if (!state.els || !state.els.modes) return;
    var btns = state.els.modes.querySelectorAll("button");
    btns.forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.mode === state.mode ? "true" : "false");
    });
  },

  _setMode: function (state, mode) {
    if (state.mode === mode) return;
    this._saveSession(state);
    state.mode = mode;
    this._restoreSession(state, mode);
    this._syncModeButtons(state);
    this._loadProviders(state);
    this._render(state);
  },

  _resetConversation: function (state) {
    this._chatCache.delete(this._sessionKey(state));
    state.history = [];
    state.lastEvidence = null;
    state.convId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    this._saveSession(state);
    this._logHistory({ event: "new", convId: state.convId, mode: state.mode,
                       key: state.key, at: new Date().toISOString() });
  },

  _newConversation: function (state) {
    this._resetConversation(state);
    this._render(state);
  },

  // ---------------- 模板与渲染 ----------------

  _templatesFor: function (mode) {
    if (mode === "paper") return ["总结要点", "背景与动机", "方法步骤", "创新点", "局限与挑战", "结论展望"];
    if (mode === "library") return ["这个主题库内有哪些文献", "对比几篇的结论", "按问题找相关段落"];
    if (mode === "wiki") return ["什么是导波", "解释 EMAT 的工作原理", "SH 波与 Lamb 波有何区别"];
    return ["解释一个概念", "帮我润色一段话", "列一个提纲"];
  },

  _hintL10n: function (mode) {
    return { chat: "lit-hint-chat", paper: "lit-hint-paper", library: "lit-hint-library", wiki: "lit-hint-wiki" }[mode] || "lit-hint-chat";
  },

  _hintFor: function (mode) {
    return { chat: "通用对话：不附带文献材料，模型按自身知识回答。",
             paper: "选中一篇文献，基于本篇摘要、提炼稿与完整全文作答。",
             library: "基于全库（或当前分组）检索相关条目，带出处作答。", wiki: "输入名词 / 概念 / 原理，检索外部公开资料后撰写百科式介绍。" }[mode];
  },

  // 兜底拆分 <think>…</think>：模型未分离时，前端也把思考段从正文剥出。
  _splitThink: function (text) {
    var reasoning = [];
    var answer = String(text || "");
    answer = answer.replace(/<think\b[^>]*>([\s\S]*?)<\/think>/gi, function (m, g) {
      reasoning.push(g.trim()); return "";
    });
    var m = answer.match(/<think\b[^>]*>([\s\S]*)$/i);
    if (m) { reasoning.push(m[1].trim()); answer = answer.slice(0, m.index); }
    return { answer: answer.replace(/\n{3,}/g, "\n\n").trim(),
             reasoning: reasoning.join("\n\n") };
  },

  _render: function (state) {
    var els = state.els;
    if (!els) return;
    var doc = els.root.ownerDocument;
    els.msgs.textContent = "";
    els.templates.textContent = "";
    this._renderTasks(state);

    if (els.actions) {
      els.actions.hidden = !!state.isNote;
      els.actions.style.display = state.isNote ? "none" : "";
      els.actions.querySelectorAll("button").forEach(function (b) { b.disabled = !!state.isNote; });
    }
    if (els.templates) {
      els.templates.hidden = !!state.isNote;
      els.templates.style.display = state.isNote ? "none" : "";
    }

    if (!this._providerKeys().length) {
      var warn = this._h(doc, "div");
      warn.className = "lb-bubble lb-hint";
      warn.textContent = "尚未配置可用模型：请在 Zotero 设置 → ScholarRead Assist 注册表填入 base_url / model / api_key。";
      els.msgs.appendChild(warn);
    }

    if (!state.history.length) {
      var hint = this._h(doc, "div");
      hint.className = "lb-bubble lb-hint";
      hint.dataset.l10nId = this._hintL10n(state.mode);
      hint.textContent = state.isNote
        ? "基于当前笔记内容直接提问；也可切换闲聊 / 库级 / 百科模式。"
        : this._hintFor(state.mode);
      els.msgs.appendChild(hint);

      this._templatesFor(state.mode).forEach(function (t) {
        var b = doc.createElementNS(XHTML_NS, "button");
        b.type = "button"; b.className = "lb-tpl"; b.textContent = t;
        b.addEventListener("click", function () {
          els.input.value = t; els.input.focus();
          els.input.style.height = "auto";
          els.input.style.height = Math.min(els.input.scrollHeight, 120) + "px";
        });
        els.templates.appendChild(b);
      });
    } else {
      var self = this;
      state.history.forEach(function (m, idx) {
        var div = self._h(doc, "div");
        div.className = "lb-bubble lb-" + (m.role === "user" ? "user" : "assistant");
        if (m.role === "assistant" && m.reasoning) {
          var rw = self._h(doc, "div"); rw.className = "lb-reasoning";
          var rt = self._h(doc, "button"); rt.type = "button"; rt.className = "lb-reasoning-toggle";
          rt.textContent = "思考过程 ▸";
          var expanded = self._pref("reasoningExpanded", false);
          var rb = self._h(doc, "div"); rb.className = "lb-reasoning-body"; rb.hidden = !expanded;
          rb.textContent = m.reasoning;
          rt.textContent = expanded ? "思考过程 ▾" : "思考过程 ▸";
          rt.addEventListener("click", function () {
            var open = rb.hidden;
            rb.hidden = !open;
            rt.textContent = open ? "思考过程 ▾" : "思考过程 ▸";
          });
          rw.appendChild(rt); rw.appendChild(rb);
          div.appendChild(rw);
          var ans = self._h(doc, "div"); ans.className = "lb-answer"; ans.textContent = m.content;
          div.appendChild(ans);
        } else {
          div.textContent = m.content;
        }
        if (m.role === "assistant" && Array.isArray(state.lastEvidence) &&
            idx === state.history.length - 1 &&
            self._pref("showCitations", true)) {
          var ev = self._h(doc, "div"); ev.className = "lb-evidence";
          state.lastEvidence.forEach(function (r) {
            var chip = self._h(doc, "span"); chip.className = "lb-chip";
            chip.textContent = "[" + r.key + " § " + (r.section || "") + "]";
            ev.appendChild(chip);
          });
          div.appendChild(ev);
        }
        if (m.role === "assistant" && m.content && m.content.trim() &&
            m.content.indexOf("（云端模型调用失败）") !== 0) {
          var copyBtn = self._h(doc, "button");
          copyBtn.type = "button"; copyBtn.className = "lb-copy";
          copyBtn.textContent = "复制";
          copyBtn.addEventListener("click", function () {
            var ok = self._copyText(m.content);
            copyBtn.textContent = ok ? "已复制 ✓" : "复制失败";
            setTimeout(function () { copyBtn.textContent = "复制"; }, 2000);
          });
          div.appendChild(copyBtn);
          if (((state.mode === "paper" && state.key)) || state.mode === "wiki") {
            var saveBtn = self._h(doc, "button");
            saveBtn.type = "button"; saveBtn.className = "lb-savenote";
            saveBtn.textContent = "存为笔记";
            saveBtn.addEventListener("click", function () { self._saveChatNote(state, idx); });
            div.appendChild(saveBtn);
          }
        }
        els.msgs.appendChild(div);
      });
    }

    var paperScope = state.isNote ? ("笔记 · " + (state.title || "未命名笔记"))
      : (state.title ? ("单篇 · " + state.title) : "单篇 · 未选条目");
    var scopeText = { chat: "闲聊 · 无文献材料", paper: paperScope,
                      library: "库级 · " + (this._activeCollectionName() || "全库") }[state.mode];
    els.footScope.textContent = scopeText;
    els.footModel.textContent = "对话模型：" + (els.llm.value || this._modelFor(state.mode));

    if (this._pref("autoScroll", true)) els.msgs.scrollTop = els.msgs.scrollHeight;
  },

  // ---------------- 候选模型下拉 ----------------

  _activeCollectionName: function () {
    try {
      var pane = Zotero.getActiveZoteroPane();
      var col = pane && pane.getSelectedCollection ? pane.getSelectedCollection() : null;
      return col ? col.name : null;
    } catch (e) { return null; }
  },

  _activeCollection: function () {
    try {
      var pane = Zotero.getActiveZoteroPane();
      return pane && pane.getSelectedCollection ? pane.getSelectedCollection() : null;
    } catch (e) { return null; }
  },

  _fillModelSelect: function (sel, current, keys) {
    if (!sel) return;
    sel.textContent = "";
    var seen = {};
    keys.forEach(function (p) {
      if (seen[p]) return; seen[p] = true;
      var opt = docOpt(sel.ownerDocument, p, p === current);
      sel.appendChild(opt);
    });
    if (current && !seen[current]) {
      var miss = docOpt(sel.ownerDocument, current, true);
      miss.textContent = current + "（已保存）";
      sel.appendChild(miss);
    }
    sel.value = current;

    function docOpt(doc, value, selected) {
      var o = doc.createElementNS(XHTML_NS, "option");
      o.value = value; o.textContent = value; if (selected) o.selected = true;
      return o;
    }
  },

  // 设置页 XUL menulist 动态填充（弹层走原生 menupopup，区别于面板 HTML select）。
  _fillModelMenuList: function (ml, current, keys) {
    if (!ml) return;
    if (typeof ml.removeAllItems === "function") {
      ml.removeAllItems();
    } else if (ml.menupopup) {
      while (ml.menupopup.firstChild) ml.menupopup.removeChild(ml.menupopup.firstChild);
    }
    var seen = {};
    function addItem(label, value) {
      if (typeof ml.appendItem === "function") { ml.appendItem(label, value); return; }
      var doc = ml.ownerDocument;
      var popup = ml.menupopup;
      if (!popup) { popup = doc.createXULElement("menupopup"); ml.appendChild(popup); }
      var mi = doc.createXULElement("menuitem");
      mi.setAttribute("label", label);
      mi.setAttribute("value", value);
      popup.appendChild(mi);
    }
    keys.forEach(function (k) {
      if (seen[k]) return; seen[k] = true;
      addItem(k, k);
    });
    if (current && seen[current] === undefined) {
      addItem(current + "（已保存）", current);
    }
    try { ml.value = current || ""; } catch (e) {}
  },


  _modelSlotPref: { chat: "chatLlm", paper: "paperLlm", library: "libraryLlm",
                    digest: "digestLlm", translate: "translateLlm", tag: "tagLlm",
                    watch: "watchLlm", judge: "judgeLlm", wiki: "wikiLlm" },

  // 按场景取实际生效模型：该场景已保存且可用 → 兜底模型 → 首个可用 → deepseek。
  _modelFor: function (purpose) {
    var slot = this._modelSlotPref[purpose];
    var keys = this._providerKeys();
    var cur = slot ? (this._pref(slot, "") || "") : "";
    if (cur && keys.indexOf(cur) >= 0) return cur;
    var def = this._pref("defaultLlm", "deepseek");
    if (def && keys.indexOf(def) >= 0) return def;
    return keys[0] || "deepseek";
  },
  _loadProviders: function (state) {
    if (!state.els || !state.els.llm) return;
    var keys = this._providerKeys();
    var slot = this._modelSlotPref[state.mode];
    var cur = this._pref(slot, "") || this._pref("defaultLlm", this.defaultLlm);
    this._fillModelSelect(state.els.llm, cur, keys);
  },

  // 设置页注册表改动后，刷新所有已打开面板的模型下拉。
  _refreshPanelProviders: function () {
    var self = this;
    this._stateMap.forEach(function (state) {
      if (state && state.els && state.els.llm) self._loadProviders(state);
    });
  },

  // ---------------- 动作调度 ----------------

  _pushBubble: function (state, content, reasoning) {
    var bubble = { role: "assistant", content: content, reasoning: reasoning || null };
    state.history.push(bubble);
    this._render(state);
    return bubble;
  },


  // ---------------- 写任务队列（提炼/翻译/打标串行；对话不阻塞） ----------------

  _enqueueWrite: function (state, kind, title, runner, purpose) {
    var task = { id: ++this._taskSeq, state: state, kind: kind, title: title,
                 status: "waiting", lines: [], ok: null, summary: "", progress: null,
                 model: purpose ? this._modelFor(purpose) : "",
                 canceled: false, cancelRequested: false };
    state.tasks = state.tasks || [];
    state.tasks.push(task);
    this._allTasks.push(task);
    this.appendOutbox("task_enqueued", { id: task.id, kind: kind, title: title, queue: this._writeQueue.length, busy: this._writeBusy, cancelled: this._cancelled, hasEls: !!(state.els) });
    this._renderTasks(state);
    if (this._cancelled) {
      this._taskFinish(state, task, false, "插件已停止，任务未执行");
      return task;
    }
    this._writeQueue.push({ state: state, task: task, runner: runner });
    this._pumpWriteQueue();
    return task;
  },

  _pumpWriteQueue: function () {
    var self = this;
    if (this._writeBusy) {
      this.appendOutbox("pump_busy_skip", { queue: this._writeQueue.length });
      return;
    }
    var next = this._writeQueue.shift();
    if (!next) return;
    if (next.task.canceled) {
      this.appendOutbox("pump_canceled_skip", { id: next.task.id });
      return;
    }
    if (this._cancelled) {
      this._taskFinish(next.state, next.task, false, "插件已停止，任务未执行");
      return;
    }
    this._writeBusy = true;
    next.task.status = "running";
    this.appendOutbox("pump_start", { id: next.task.id, kind: next.task.kind, title: next.task.title });
    try {
      this._renderTasks(next.state);
    } catch (pe) {
      this.appendOutbox("pump_prepare_error", { id: next.task.id, error: this._errMsg(pe) });
    }
    Promise.resolve().then(function () { return next.runner(next.task); })
      .catch(function (e) {
        self.appendOutbox("runner_catch", { id: next.task.id, error: self._errMsg(e) });
        self._taskFinish(next.state, next.task, false, "任务异常：" + self._errMsg(e));
      })
      .finally(function () {
        self._writeBusy = false;
        self._pumpWriteQueue();
      });
  },

  _taskLine: function (state, task, text, kind) {
    task.lines.push({ kind: kind || "info", text: String(text) });
    this._renderTasks(state);
  },
  _taskProgress: function (state, task, done, total, label) {
    task.progress = { done: done, total: total || 0, label: label || "" };
    this._renderTasks(state);
  },

  _taskFinish: function (state, task, ok, summary) {
    task.status = ok ? "done" : "fail";
    task.ok = ok;
    task.summary = String(summary || "");
    this._renderTasks(state);
    var isItemCard = task.kind === "tree-item";
    if (!isItemCard) {
      this._maybeRevealOnDone(state, task);
      if (!state.els) {
        try { this._alert(task.title + (ok ? " 完成" : " 失败") + "：" + task.summary); } catch (e) {}
      }
    }
  },

  // 仅在开启「完成后自动跳转」时：选中对应条目并把进度窗弹到前台；
  // 默认关闭，保持当前选中条目与焦点不变。
  _maybeRevealOnDone: function (state, task) {
    if (!this._pref("autoJumpOnDone", false)) return;
    var itemKinds = ["digest", "translate", "tag", "chatnote"];
    if (!state || itemKinds.indexOf(task.kind) < 0 || !state.key) return;
    try {
      var pane = Zotero.getActiveZoteroPane();
      var item = this._itemByKeySync(state.key);
      if (pane && item && typeof pane.selectItem === "function") {
        pane.selectItem(item.id);
      }
    } catch (e) { this._diag("reveal-failed", { error: String(e) }); }
    try { if (this._progressWindow && !this._progressWindow.closed) this._progressWindow.focus(); } catch (e) {}
  },

  // 取消等待中的任务：从队列移除并标记为未执行；正在运行的任务只记请求，不在此中断。
  _cancelTask: function (task) {
    if (!task) return;
    if (task.status === "running") {
      task.cancelRequested = true;
      this._taskLine(task.state, task, "已请求取消：当前步骤完成后不再写回。", "info");
      return;
    }
    if (task.status !== "waiting") return;
    for (var i = this._writeQueue.length - 1; i >= 0; i--) {
      if (this._writeQueue[i].task === task) this._writeQueue.splice(i, 1);
    }
    task.canceled = true;
    this._taskFinish(task.state, task, false, "已取消，未执行。");
  },

  _cancelTaskById: function (id) {
    var task = null;
    this._allTasks.forEach(function (t) { if (t && t.id === id) task = t; });
    this._cancelTask(task);
  },

  _cancelWaitingTasks: function () {
    var self = this;
    this._allTasks.forEach(function (t) {
      if (t && t.status === "waiting") self._cancelTask(t);
    });
  },

  // 把任务列表渲染进指定进度盒；供内嵌面板与后台镜像复用。
  _renderTaskBox: function (box, tasks) {
    var doc = box.ownerDocument;
    var self = this;
    box.textContent = "";
    tasks = tasks || [];
    if (!tasks.length) { box.hidden = true; return; }
    box.hidden = false;
    var waitingCount = tasks.filter(function (t) { return t.status === "waiting"; }).length;
    if (waitingCount > 0) {
      var cancelAll = self._h(doc, "button");
      cancelAll.type = "button"; cancelAll.className = "lb-task-cancel-all";
      cancelAll.textContent = "取消全部等待中（" + waitingCount + "）";
      cancelAll.addEventListener("click", function () { self._cancelWaitingTasks(); });
      box.appendChild(cancelAll);
    }
    tasks.forEach(function (task) {
      var card = self._h(doc, "div"); card.className = "lb-task lb-task-" + task.status;
      var head = self._h(doc, "div"); head.className = "lb-task-head";
      var badge = { waiting: "等待中", running: "进行中", done: "✓ 完成", fail: "✗ 失败" }[task.status] || task.status;
      if (task.progress && task.progress.total > 0) {
        var _p = task.progress;
        head.textContent = task.title + " · " + badge + " · " + _p.done + "/" + _p.total + (_p.label ? " " + _p.label : "");
      } else {
        head.textContent = task.title + " · " + badge;
      }
      if (task.status === "waiting") {
        var cancelBtn = self._h(doc, "button");
        cancelBtn.type = "button"; cancelBtn.className = "lb-task-cancel";
        cancelBtn.textContent = "取消";
        cancelBtn.addEventListener("click", function () { self._cancelTask(task); });
        head.appendChild(cancelBtn);
      }
      card.appendChild(head);
      if (task.model) {
        var mline = self._h(doc, "div"); mline.className = "lb-task-model";
        mline.textContent = "模型：" + task.model;
        card.appendChild(mline);
      }
      task.lines.forEach(function (ln) {
        var d = self._h(doc, "div"); d.className = "lb-task-line " + ln.kind;
        var icon = { run: "◐", done: "✓", fail: "✗", info: "·" }[ln.kind] || "·";
        d.textContent = icon + " " + ln.text;
        card.appendChild(d);
      });
      if (task.summary) {
        var s = self._h(doc, "div"); s.className = "lb-task-summary";
        s.textContent = task.summary; card.appendChild(s);
      }
      box.appendChild(card);
    });
  },

  _renderTasks: function (state) {
    var box = state.els && state.els.tasks;
    if (box) {
      this._renderTaskBox(box, state.tasks || []);
    } else {
      // 面板未挂载：把全局任务列表镜像到任意已连接面板的进度区，避免后台任务无处显示。
      var fb = null;
      this._stateMap.forEach(function (s) {
        if (fb) return;
        if (s && s.els && s.els.root && s.els.root.isConnected) fb = s;
      });
      if (fb && fb.els.tasks) this._renderTaskBox(fb.els.tasks, this._allTasks);
    }
  },

  // 独立进度小窗：不依赖条目选中，全库批量任务启动时自动弹出。
  _ensureProgressWindow: function () {
    try {
      if (this._progressWindow && !this._progressWindow.closed) {
        if (this._pref("autoJumpOnDone", false)) { try { this._progressWindow.focus(); } catch (e) {} }
        return;
      }
      var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
      if (!wins.length) {
        this.appendOutbox("progress_window", { status: "no-main-window" });
        this._alert("找不到 Zotero 主窗口，任务进度无法弹出。");
        return;
      }
      var main = wins[0];
      if (typeof main.openDialog !== "function") {
        this.appendOutbox("progress_window", { status: "no-open-dialog" });
        this._alert("当前 Zotero 版本不支持弹出独立进度窗；任务仍会执行，结果留在库内。");
        return;
      }
      var url = "chrome://litbridge/content/progress.xhtml";
      this._progressWindow = main.openDialog(url, "litbridge-progress",
        "chrome,dialog=no,resizable,centerscreen,width=400,height=440", null);
      this.appendOutbox("progress_window", { status: this._progressWindow ? "opened" : "null-returned" });
      if (!this._progressWindow) this._alert("独立进度窗未能打开；任务仍会执行，可在右侧 AI 面板查看结果。");
      var self = this;
      if (this._progressWindow) {
        var w = this._progressWindow;
        if (this._pref("autoJumpOnDone", false)) { try { w.focus(); } catch (e) {} }
        var inspect = function (tag) {
          try {
            var box = w.document ? w.document.getElementById("lb-progress-tasks") : null;
            self.appendOutbox("progress_window", {
              status: tag,
              href: String((w.location && w.location.href) || ""),
              readyState: w.document ? w.document.readyState : "no-doc",
              hasScript: !!(w.LitBridgeProgress),
              childCount: box ? box.childElementCount : -1
            });
          } catch (ie) {
            self.appendOutbox("progress_window", { status: tag + "-inspect-failed", error: String(ie) });
          }
        };
        w.addEventListener("load", function () {
          self._renderProgressWindow();
          try { w.focus(); } catch (e) {}
          inspect("loaded");
          setTimeout(function () { inspect("delayed"); }, 800);
        });
        w.addEventListener("unload", function () {
          if (self._progressWindow && self._progressWindow.closed) self._progressWindow = null;
        });
        [120, 400, 900].forEach(function (ms) {
          setTimeout(function () { self._renderProgressWindow(); }, ms);
        });
        // 首开文档 / 脚本可能晚于 openDialog 返回：递归延时轮询直到进度脚本就绪再补渲染一次。
        var readyElapsed = 0;
        var readyTimer = setTimeout(function poll() {
          readyElapsed += 100;
          var ready = false;
          try { ready = !!(w.LitBridgeProgress && typeof w.LitBridgeProgress.render === "function"); } catch (e) {}
          if (ready) { self._renderProgressWindow(); return; }
          if (readyElapsed < 3000) readyTimer = setTimeout(poll, 100);
        }, 100);
      }
    } catch (e) {
      this.appendOutbox("progress_window", { status: "exception", error: String(e) });
      this._diag("progress-window-failed", { error: String(e) });
    }
  },

  // 遗留自绘进度窗残留刷新；默认进度落在内嵌面板进度区，不再主动开窗。
  _renderProgressWindow: function () {
    try {
      var w = this._progressWindow;
      if (w && !w.closed && w.LitBridgeProgress && typeof w.LitBridgeProgress.render === "function") {
        w.LitBridgeProgress.render(this._allTasks);
      }
    } catch (e) {}
  },

  _confirm: function (text) {
    var win = null;
    try { var wins = Zotero.getMainWindows ? Zotero.getMainWindows() : []; win = wins[0] || null; } catch (e) {}
    try {
      return Services.prompt.confirm(win, "ScholarRead Assist", text);
    } catch (e) {
      // 弹窗异常时不静默判成"取消"：先把异常暴露出来，再 fail-closed 中止写回。
      try { this._alert("确认框弹出失败：" + this._errMsg(e)); } catch (_) {}
      try { this._diag("confirm-dialog-failed", { error: String(e) }); } catch (_) {}
      return false;
    }
  },

  _panelActionForKey: function (key, kind) {
    var state = this._activeState();
    if (state) {
      state.key = key;
      this._panelAction(state, kind);
    } else {
      // 无面板上下文：构造临时状态跑动作，结果只落历史留痕。
      var tmp = Object.assign({}, this._bgState(), { key: key });
      this._panelAction(tmp, kind);
    }
  },

  _regularKeys: function (items) {
    var keys = [];
    if (!items) return keys;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && it.isRegularItem && it.isRegularItem() && !it.deleted) keys.push(it.key);
    }
    return keys;
  },

  // 多选批量：每条目一个状态副本，key 固定到本条；tasks 数组与进度区元素仍与主状态共享，
  // 避免写任务串行排队执行时 state.key 被后续条目覆盖。队列本身串行逐条跑。
  _panelActionForKeys: function (keys, kind) {
    var self = this;
    var base = this._activeState();
    keys.forEach(function (key) {
      var state;
      if (base) {
        state = Object.assign({}, base, { key: key, tasks: base.tasks || [] });
      } else {
        // 无面板上下文：挂到共享后台状态，结果进全局任务列表。
        state = Object.assign({}, self._bgState(), { key: key });
      }
      self._panelAction(state, kind);
    });
  },

  _activeState: function () {
    var body = this._resolveBody(null);
    if (body) return this._stateFor(body);
    // 面板未聚焦/未挂载：回退到任意仍连接的已打开面板状态，让菜单触发的全库任务进度落到面板进度区。
    var fallback = null;
    this._stateMap.forEach(function (s) {
      if (fallback) return;
      if (s && s.els && s.els.root && s.els.root.isConnected) fallback = s;
    });
    return fallback;
  },

  _panelAction: function (state, kind) {
    if (!state) return;
    var needsItem = kind === "summarize" || kind === "translate" || kind === "tag-keywords";
    if (needsItem && state.isNote) {
      this._pushBubble(state, "笔记类型不支持提炼 / 翻译 / 打标；可直接在上方对话区就这篇笔记提问。");
      return;
    }
    if (needsItem && !state.key) {
      var pickMsg = { summarize: "请先在库中选中一篇文献，再提炼本篇。",
        translate: "请先在库中选中一篇文献，再翻译本篇。",
        "tag-keywords": "请先在库中选中一篇文献，再做关键词打标。" }[kind];
      this._pushBubble(state, pickMsg);
      return;
    }
    var strategy = this._pref("keywordStrategy", "rule-first");
    var needModel = needsItem && !(kind === "tag-keywords" && strategy === "rule-only");
    if (needModel && !this._providerKeys().length) {
      var noKey = "还没有填好有效密钥的可用模型：请先在设置页注册表填入 base_url / model / api_key。";
      if (state.els) this._pushBubble(state, noKey); else this._alert(noKey);
      return;
    }
    if (kind === "summarize") { this._summarizeFlow(state); return; }
    if (kind === "translate") { this._translateFlow(state); return; }
    if (kind === "tag-keywords") { this._tagKeywordsFlow(state); return; }
  },

  // ---------------- 动作：AI 提炼（写入条目子笔记） ----------------

  _summarizeFlow: function (state) {
    var self = this;
    var llm = this._modelFor("digest");
    this._enqueueWrite(state, "digest", "提炼本篇", async function (task) {
      self._taskLine(state, task, "开始：提炼本篇（模型：" + llm + "）", "run");
      var item = await self._itemByKey(state.key);
      if (!item || item.deleted) { self._taskFinish(state, task, false, "条目已在回收站，无法处理。"); return; }
      self._taskLine(state, task, "已定位条目 " + state.key + "：" + (item.getField("title") || "（无标题）"), "info");

      var material;
      try { material = await self._loadMaterial(item, self._pref("maxChars", 120000)); }
      catch (e) { self._taskFinish(state, task, false, "读取条目材料失败：" + self._errMsg(e)); return; }
      if (!material.fulltext.trim()) {
        self._taskFinish(state, task, false, "无正文全文缓存：仅有摘要或纯网页链接不足以提炼（插件不会联网打开网页）；请先在 Zotero 保存网页快照，或打开 PDF 让其建立全文索引，再提炼。"); return;
      }
      self._taskLine(state, task, "材料构成：摘要 " + material.abstract.length + " 字，已有提炼稿 " + (material.digest || "").length + " 字，全文 " + material.fulltext.length + " 字。", "info");

      var digestMax = self._pref("digestMaxChars", 2000);
      var userPrompt = "# 论文\n标题：" + material.title + "\n\n" +
        (material.abstract ? "摘要：" + material.abstract + "\n\n" : "") +
        "# 正文\n" + material.fulltext +
        "\n\n# 篇幅约束\n提炼稿正文不超过 " + digestMax + " 字。";

      var draft, final, stage;
      try {
        self._taskLine(state, task, "调用模型生成初稿…", "run");
        draft = (await self._callLlm(llm, [
          { role: "system", content: self._prompt("promptGen", GEN_PROMPT) },
          { role: "user", content: userPrompt }
        ], { temperature: parseFloat(self._pref("digestTemperature", "0.2")) || 0.2 })).answer;
        final = draft; stage = "初稿";

        var rounds = self._pref("rounds", 1);
        if (rounds > 0) {
          try {
            self._taskLine(state, task, "核对初稿忠实度与覆盖…", "run");
            var crit = (await self._callLlm(llm, [
              { role: "system", content: self._prompt("promptCritic", CRITIC_PROMPT) },
              { role: "user", content: "# 论文原文\n" + self._materialBlock(material) + "\n\n# 提炼稿\n" + draft }
            ], { temperature: parseFloat(self._pref("digestTemperature", "0.2")) || 0.2 })).answer;
            var head = (crit.split(/\r?\n/)[0] || "");
            if (head.indexOf("需修订") >= 0) {
              self._taskLine(state, task, "按核对意见修订初稿…", "run");
              final = (await self._callLlm(llm, [
                { role: "system", content: self._prompt("promptEdit", EDIT_PROMPT) },
                { role: "user", content: "# 论文原文\n" + self._materialBlock(material) +
                  "\n\n# 初稿\n" + draft + "\n\n# 核对意见\n" + crit +
                  "\n\n# 篇幅约束\n修订稿正文不超过 " + digestMax + " 字。" }
              ], { temperature: parseFloat(self._pref("digestTemperature", "0.2")) || 0.2 })).answer;
              stage = "核对后修订";
            } else {
              stage = "核对通过";
            }
          } catch (e) {
            stage = "核对失败，采用初稿（" + self._errMsg(e) + "）";
            self._taskLine(state, task, stage, "info");
          }
        }
      } catch (e) {
        self._taskFinish(state, task, false, "云端模型调用失败：" + self._errMsg(e));
        self._diag("summarize-failed", { error: String(e) });
        return;
      }

      if (final && final.length > digestMax) final = final.slice(0, digestMax);
      var digestChars = final.length;
      self._taskLine(state, task, "提炼完成（" + stage + "，提炼稿 " + digestChars + " 字）", "done");
      String(final || "").split(/\r?\n/).slice(0, 40).forEach(function (ln) {
        if (ln.trim()) self._taskLine(state, task, ln, "info");
      });

      var doApply = async function () {
        if (self._cancelled || task.cancelRequested) {
          self._taskFinish(state, task, false, "已取消，未写回笔记。");
          return;
        }
        self._taskLine(state, task, "写入提炼笔记中…", "run");
        try {
          var note = self._existingDigestNote(item);
          if (note && note.getNote()) await self._archiveNote("digest", item.key, note.getNote());
          var isNew = !note;
          if (isNew) { note = new Zotero.Item("note"); note.parentID = item.id; }
          var bodyHtml = "<h3>" + DIGEST_MARK + " · " + self._escHtml(stage) + "</h3>" +
            "<p>" + self._escHtml(material.title) + "</p>" +
            self._mdToHtml(final) +
            '<p style="color:#888;font-size:11px">模型：' + self._escHtml(llm) +
            " · " + new Date().toLocaleString() + "</p>";
          note.setNote(bodyHtml);
          await note.saveTx({ skipSelect: true });
          self._taskFinish(state, task, true,
            "提炼稿已" + (isNew ? "新建子笔记" : "更新已有提炼子笔记") +
            "（条目 " + item.key + "，" + stage + "，" + digestChars + " 字，模型 " + llm + "）。");
          self.appendOutbox("summarize_note", [item.key]);
        } catch (e) {
          self._taskFinish(state, task, false, "写回笔记失败：" + self._errMsg(e));
          self._diag("summarize-write-failed", { error: String(e) });
        }
      };

      // 提炼稿直接写入条目笔记，不再弹人工确认（2026-12-04 判决）；旧提炼稿仍自动归档留痕。
      await doApply();
    }, "digest");
  },

  // ---------------- 动作：标题 / 摘要翻译（写回 extra） ----------------

  _translateFlow: function (state) {
    var self = this;
    var llm = this._modelFor("translate");
    this._enqueueWrite(state, "translate", "翻译标题 / 摘要", async function (task) {
      var item = await self._itemByKey(state.key);
      if (!item || item.deleted) { self._taskFinish(state, task, false, "条目已在回收站，无法处理。"); return; }
      var title = item.getField("title") || "";
      var abstract = item.getField("abstractNote") || "";
      var extra = item.getField("extra") || "";
      self._taskLine(state, task, "已定位条目 " + state.key + "：" + (title || "（无标题）"), "info");
      self._taskLine(state, task, "判定模型：" + llm, "info");

      var force = self._pref("translateForce", false);
      // 翻译固定为外译中（简体中文）；历史偏好 translateTarget 已废弃，不再读取。

      var chineseItem = self._isChineseItem(title, abstract);
      self._taskLine(state, task, "语言判定：" + (chineseItem ? "中文占比达跳过阈值，视为中文条目" : "外文条目，准备译为简体中文"), "info");
      // 中文条目整体不翻译；force 只覆盖已有译文，不把中文原文再译一遍。
      var needT = !chineseItem && (force || !self._extraField(extra, "titleTranslation"));
      var needA = !!abstract.trim() && !chineseItem && (force || !self._extraField(extra, "abstractTranslation"));
      self._taskLine(state, task, "待译范围：" + [needT ? "标题" : null, needA ? "摘要" : null].filter(Boolean).join(" / ") || "无", "info");

      if (chineseItem) {
        self._taskFinish(state, task, true, "标题 / 摘要中文占比达到跳过阈值，视为中文条目，无需翻译。");
        return;
      }

      var titleZh = "", abstractZh = "";
      try {
        if (needT) {
          self._taskLine(state, task, "翻译标题…", "run");
          titleZh = (await self._callLlm(llm, [
            { role: "system", content: self._prompt("promptTitleTranslate", TITLE_TRANSLATE_SYS) },
            { role: "user", content: title }
          ], { temperature: parseFloat(self._pref("translateTemperature", "0")) || 0 })).answer;
        }
        if (needA) {
          self._taskLine(state, task, "翻译摘要…", "run");
          abstractZh = (await self._callLlm(llm, [
            { role: "system", content: self._prompt("promptAbstractTranslate", ABSTRACT_TRANSLATE_SYS) },
            { role: "user", content: abstract }
          ], { temperature: parseFloat(self._pref("translateTemperature", "0")) || 0 })).answer;
        }
      } catch (e) {
        self._taskFinish(state, task, false, "云端模型调用失败：" + self._errMsg(e));
        self._diag("translate-failed", { error: String(e) });
        return;
      }
      titleZh = String(titleZh || "").split().join(" ");
      abstractZh = String(abstractZh || "").split().join(" ");

      if (!needT && !needA) {
        var skipParts = [];
        if (self._extraField(extra, "titleTranslation")) skipParts.push("标题译文已存在");
        if (abstract.trim() && self._extraField(extra, "abstractTranslation")) skipParts.push("摘要译文已存在");
        var skipMsg = (skipParts.join("、") || "标题与摘要") + "，无需翻译；如需覆盖已有译文，可在设置页勾选「翻译强制覆盖」。";
        self._taskLine(state, task, skipMsg, "info");
        self._taskFinish(state, task, true, skipMsg);
        return;
      }

      var newExtra = extra;
      var fields = [];
      if (titleZh) { newExtra = self._setExtraField(newExtra, "titleTranslation", titleZh); fields.push("titleTranslation"); }
      if (abstractZh) { newExtra = self._setExtraField(newExtra, "abstractTranslation", abstractZh); fields.push("abstractTranslation"); }

      if (titleZh) self._taskLine(state, task, "标题：" + titleZh, "info");
      if (abstractZh) self._taskLine(state, task, "摘要：" + abstractZh, "info");

      var doApply = async function () {
        if (self._cancelled || task.cancelRequested) {
          self._taskFinish(state, task, false, "已取消，未写回 extra。");
          return;
        }
        self._taskLine(state, task, "写回 extra 中…", "run");
        try {
          item.setField("extra", newExtra);
          await item.saveTx();
          self._taskFinish(state, task, true, "译文已写回条目 " + item.key + " 的 extra 字段：" + fields.join("、") + "。");
          self.appendOutbox("translate_writeback", [item.key]);
        } catch (e) {
          self._taskFinish(state, task, false, "写回 extra 失败：" + self._errMsg(e));
          self._diag("translate-write-failed", { error: String(e) });
        }
      };

      // 译文写回 extra 属规则性写回，不再弹人工确认（2026-12-02 判决）。
      await doApply();
    }, "translate");
  },

  // ---------------- 动作：关键词打标（单条目，追加 tag） ----------------

  // 单条目关键词提取（无面板状态依赖，供面板流程与批量复用）。
  // 规则提取：从全文作者关键词段（Keywords:/关键词:/KEY WORDS）解析，不调模型。
  _ruleKeywords: function (text) {
    if (!text) return [];
    var head = String(text).slice(0, 60000);
    var m = head.match(/(?:^|\n)[ \t]*(?:KEY\s*WORDS|Keywords?|关键词|关键字)\s*[:：]?[ \t]*(?:\n)?[ \t]*([^\n]{3,600})/i);
    if (!m) return [];
    var raw = m[1].trim();
    if (!raw) return [];
    var lig = { "ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl", "\u00a0": " " };
    Object.keys(lig).forEach(function (a) { raw = raw.split(a).join(lig[a]); });
    raw = raw.split(/\n\s*\n/)[0].trim();
    var parts = raw.split(/\s*[;；·•|、]\s*|\s{2,}|\s*,\s*(?=[A-Za-z\u4e00-\u9fff])/);
    if (parts.length <= 1) parts = raw.split(/\s*，(?=\S)/);
    if (parts.length <= 1) {
      var words = raw.split(/\s+/); var cur = []; parts = [];
      words.forEach(function (w) {
        if (cur.length && cur.length >= 2 && /^[A-Z]/.test(w) && !/^[A-Z]{2,}$/.test(w)) {
          parts.push(cur.join(" ")); cur = [];
        }
        cur.push(w);
        if (cur.length >= 5) { parts.push(cur.join(" ")); cur = []; }
      });
      if (cur.length) parts.push(cur.join(" "));
    }
    var stop = { the: 1, of: 1, and: 1, in: 1, for: 1, a: 1, an: 1, to: 1, on: 1, with: 1 };
    var out = [], seen = {};
    parts.forEach(function (p) {
      var kw = p.replace(/\s+/g, " ").replace(/^[ .。;；,，:：·|-–—]+|[ .。;；,，:：·|-–—]+$/g, "");
      kw = kw.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1");
      if (!kw || kw.length < 2) return;
      var low = kw.toLowerCase();
      if (stop[low] || seen[low]) return;
      if (kw.split(/\s+/).length > 8) return;
      seen[low] = 1; out.push(kw);
      if (out.length >= 15) return;
    });
    return out;
  },

  _parseKeywordLines: function (raw, maxK) {
    var kws = [];
    String(raw || "").split(/\r?\n/).forEach(function (line) {
      line = line.trim().replace(/^[-•·\d.、\s]+/, "").trim();
      if (!line || line === "无" || /无关键词|没有关键词/.test(line)) return;
      line.split(/[、,，;；]/).forEach(function (w) {
        w = w.trim();
        if (w && w.length <= 30 && kws.indexOf(w) < 0) kws.push(w);
      });
    });
    return kws.slice(0, maxK || 15);
  },

  _extractKeywords: async function (item, llm) {
    var material;
    try { material = await this._loadMaterial(item, this._pref("maxChars", 120000)); }
    catch (e) { return { error: "读取条目材料失败：" + this._errMsg(e) }; }
    if (!material.abstract.trim() && !material.digest.trim() && !material.fulltext.trim()) {
      // blocked：缺材料无法打标，属不可重试类失败；调用方据此写入 _keyword_none，
      // 使其不再进入「未打关键词」分组与批量待处理队列。
      return { error: "无摘要、提炼稿与全文缓存：先在 Zotero 打开该条 PDF 建立全文索引，再打标。", blocked: true };
    }

    // 策略：rule-first 规则优先、LLM 兜底；rule-only 仅规则；llm-only 仅模型。
    var strategy = this._pref("keywordStrategy", "rule-first");
    var maxK = this._pref("keywordMax", 8);
    var kws = strategy !== "llm-only" ? this._ruleKeywords(material.fulltext) : [];
    var source = "rule";
    if (!kws.length && strategy !== "rule-only") {
      var user = "标题：" + material.title + "\n摘要：" + material.abstract +
        "\n\n正文要点：" + material.fulltext.slice(0, this._pref("keywordBodyChars", 6000)) +
        "\n\n# 数量约束\n提取关键词不超过 " + maxK + " 个。";
      var raw;
      try {
        raw = (await this._callLlm(llm, [
          { role: "system", content: this._prompt("promptKeyword", KEYWORD_PROMPT) },
          { role: "user", content: user }
        ], { temperature: parseFloat(this._pref("tagJudgeTemperature", "0.1")) || 0.1 })).answer;
      } catch (e) { return { error: "云端模型调用失败：" + this._errMsg(e) }; }
      kws = this._parseKeywordLines(raw, maxK);
      source = "llm";
    }
    kws = kws.slice(0, maxK);

    var oldTags = this._tagNames(item);
    var marker = kws.length ? "_keyword_done" : "_keyword_none";
    var opposite = kws.length ? "_keyword_none" : "_keyword_done";
    var add = kws.filter(function (k) { return oldTags.indexOf(k) < 0; });
    return { kws: kws, oldTags: oldTags, marker: marker, opposite: opposite, add: add, source: source };
  },

  // 把提取结果写回条目（追加关键词 tag + 状态标记，不清空旧标签）。
  _applyKeywords: async function (item, r) {
    try {
      if (r.oldTags.indexOf(r.opposite) >= 0) item.removeTag(r.opposite);
      r.add.forEach(function (k) { item.addTag(k); });
      if (r.oldTags.indexOf(r.marker) < 0) item.addTag(r.marker);
      await item.saveTx();
      return { ok: true };
    } catch (e) { return { ok: false, error: "写回 tag 失败：" + this._errMsg(e) }; }
  },

  // 把条目标记为 _keyword_none（无可提炼材料 / 未提取到关键词），并清除相反标记；不追加关键词。
  _markKeywordNone: async function (item) {
    try {
      var oldTags = this._tagNames(item);
      if (oldTags.indexOf("_keyword_done") >= 0) item.removeTag("_keyword_done");
      if (oldTags.indexOf("_keyword_none") < 0) item.addTag("_keyword_none");
      await item.saveTx();
      return { ok: true };
    } catch (e) { return { ok: false, error: "写回 _keyword_none 失败：" + this._errMsg(e) }; }
  },

  _tagKeywordsFlow: function (state) {
    var self = this;
    var llm = this._modelFor("tag");
    this._enqueueWrite(state, "tag", "关键词打标", async function (task) {
      var item = await self._itemByKey(state.key);
      if (!item || item.deleted) { self._taskFinish(state, task, false, "条目已在回收站，无法处理。"); return; }
      self._taskLine(state, task, "已定位条目 " + state.key + "：" + (item.getField("title") || "（无标题）"), "info");
      self._taskLine(state, task, "提取关键词（规则优先，未命中再调模型）…", "run");

      var ex = await self._extractKeywords(item, llm);
      if (ex.error) {
        if (ex.blocked) {
          self._taskLine(state, task, "无摘要 / 提炼稿 / 全文缓存，标记 _keyword_none", "info");
          var mn = await self._markKeywordNone(item);
          if (mn.ok) {
            self._taskFinish(state, task, true,
              "该条目无摘要、提炼稿与全文缓存，已标记 _keyword_none，后续不再进入「未打关键词」分组。");
            self.appendOutbox("tag_keywords_none", [item.key]);
          } else {
            self._taskFinish(state, task, false, mn.error);
          }
          self._diag("tag-kw-blocked", { error: ex.error });
        } else {
          self._taskFinish(state, task, false, ex.error);
          self._diag("tag-kw-failed", { error: ex.error });
        }
        return;
      }

      self._taskLine(state, task, "关键词：" + (ex.kws.length ? ex.kws.join("、") : "（未提取到关键词）"), "info");
      self._taskLine(state, task, "状态标记：" + ex.marker, "info");

      var doApply = async function () {
        if (self._cancelled || task.cancelRequested) {
          self._taskFinish(state, task, false, "已取消，未写回标签。");
          return;
        }
        self._taskLine(state, task, "写回 tag 中…", "run");
        var ap = await self._applyKeywords(item, ex);
        if (ap.ok) {
          self._taskFinish(state, task, true,
            "已为条目 " + item.key + " 追加 " + ex.add.length + " 个关键词" +
            (ex.add.length ? "（" + ex.add.join("、") + "）" : "") + "，状态标记 " + ex.marker + "。");
          self.appendOutbox("tag_keywords", [item.key]);
        } else {
          self._taskFinish(state, task, false, ap.error);
          self._diag("tag-kw-write-failed", { error: ap.error });
        }
      };

      // 关键词 tag 追加属规则性写回，不再弹人工确认（2026-12-02 判决）。
      await doApply();
    }, "tag");
  },

  // ---------------- 标签合并（LLM 归并） ----------------

  // ---------------- 标签同义持久规则表 ----------------

  // 解析规则表偏好：{ canonical: [variants...] }；返回 groups 原文与 lower→canonical 映射。
  _synonymRules: function () {
    var raw = (this._pref("synonymRulesJson", "") || "").trim();
    var groups = {};
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) groups = parsed;
      } catch (e) { this._diag("syn-rules-parse", { error: String(e) }); }
    }
    var map = {};
    Object.keys(groups).forEach(function (canon) {
      var variants = groups[canon] || [];
      if (!Array.isArray(variants)) return;
      variants.forEach(function (v) {
        var vl = String(v).trim().toLowerCase();
        if (vl) map[vl] = canon;
      });
      map[canon.toLowerCase()] = canon;
    });
    return { groups: groups, map: map };
  },

  _saveSynonymRules: function (groups) {
    this._setPref("synonymRulesJson", JSON.stringify(groups || {}));
  },

  // 把本次 LLM 归并出的分组补进持久规则表：已存在的规范名合并变体，不删旧条目。
  _persistSynonymGroups: function (groups) {
    var rules = this._synonymRules().groups;
    (groups || []).forEach(function (g) {
      var canon = String(g.canonical || "").trim();
      if (!canon) return;
      var list = Array.isArray(rules[canon]) ? rules[canon].slice() : [];
      (g.variants || []).forEach(function (v) {
        v = String(v).trim();
        if (v && v.toLowerCase() !== canon.toLowerCase() && list.indexOf(v) < 0) list.push(v);
      });
      rules[canon] = list;
    });
    this._saveSynonymRules(rules);
  },

  _tagMergeLlm: async function (llm, names) {
    var raw = (await this._callLlm(llm, [
      { role: "system", content: this._prompt("promptMerge", MERGE_PROMPT) },
      { role: "user", content: "现有标签：\n" + names.map(function (n, i) { return (i + 1) + ". " + n; }).join("\n") }
    ], { temperature: parseFloat(this._pref("tagJudgeTemperature", "0.1")) || 0.1 })).answer;
    var json = null;
    var fence = String(raw || "").match(/```(?:json)?\s*([\s\S]*?)```/i);
    var cand = fence ? fence[1] : String(raw || "");
    try { json = JSON.parse(cand); } catch (e) {
      var obj = cand.match(/\{[\s\S]*\}/);
      if (obj) { try { json = JSON.parse(obj[0]); } catch (e2) {} }
    }
    var groups = [];
    if (json && Array.isArray(json.groups)) groups = json.groups;
    else if (Array.isArray(json)) groups = json;
    var out = [];
    groups.forEach(function (g) {
      if (!g || typeof g !== "object") return;
      var canon = String(g.canonical || g.canonicalName || "").trim();
      var variants = Array.isArray(g.variants) ? g.variants.map(String) : [];
      if (canon) out.push({ canonical: canon, variants: variants });
    });
    return out;
  },

  _runTagMerge: async function (scope) {
    var self = this;
    scope = scope || "collection";
    var items;
    try { items = await this._scopeItems(scope); }
    catch (e) { this._alert("拉取范围条目失败：" + this._errMsg(e)); this._diag("tag-merge-scope-failed", { error: String(e) }); return; }
    var tagCount = {};
    items.forEach(function (it) {
      self._tagNames(it).forEach(function (tag) {
        if (!tag || tag.indexOf("_keyword_") === 0) return;
        tagCount[tag] = (tagCount[tag] || 0) + 1;
      });
    });
    var names = Object.keys(tagCount);
    var label = this._scopeName(scope);
    if (names.length < 2) {
      this._alert("范围（" + label + "）内标签少于 2 个，无需合并。");
      return;
    }

    var state = this._safeState();

    this._enqueueWrite(state, "merge", "标签合并", async function (task) {
      self._taskLine(state, task, "范围：" + label + "，标签 " + names.length + " 个，条目 " + items.length + " 个", "info");

      var map = {}, plan = [];
      var lowerCanon = self._pref("mergeLowercase", false);
      // 现有标签集合（小写 -> 原始名），规范名必须来自现有标签，避免凭空造标签。
      var existing = {};
      names.forEach(function (n) { existing[n.toLowerCase()] = n; });

      // 1) 持久规则表先行：规则命中的直接进方案，不再送模型。
      var rules = self._synonymRules();
      Object.keys(rules.map).forEach(function (vl) {
        var canon = rules.map[vl];
        if (lowerCanon) canon = canon.toLowerCase();
        var canonOrig = existing[canon.toLowerCase()];
        if (!canonOrig || !existing[vl]) return;
        var from = existing[vl];
        if (from === canonOrig) return;
        if (vl in map) return;
        map[vl] = canonOrig;
        plan.push({ from: from, to: canonOrig, source: "rule" });
      });
      var ruleCount = plan.length;
      if (ruleCount) self._taskLine(state, task, "持久规则表命中 " + ruleCount + " 组归并。", "info");

      // 2) LLM 只处理规则表未覆盖的标签。
      var covered = {};
      Object.keys(map).forEach(function (k) { covered[k] = true; });
      Object.keys(existing).forEach(function (k) { if (map[k]) covered[k] = true; });
      var remaining = names.filter(function (n) { return !covered[n.toLowerCase()]; });

      var llmGroups = [];
      if (remaining.length >= 2) {
        if (!self._providerKeys().length) {
          self._taskLine(state, task, "未配置可用模型：仅按持久规则表归并，跳过 LLM 归并。", "info");
        } else {
          var llm = self._modelFor("tag");
          try {
            self._taskLine(state, task, "调用模型（" + llm + "）归并剩余同义 / 大小写 / 单复数标签…", "run");
            llmGroups = await self._tagMergeLlm(llm, remaining);
          } catch (e) {
            self._taskLine(state, task, "模型调用失败，仅采用规则表方案：" + self._errMsg(e), "info");
            self._diag("tag-merge-failed", { error: String(e) });
            llmGroups = [];
          }
        }
      } else {
        self._taskLine(state, task, "剩余标签均已被持久规则表覆盖，跳过 LLM 归并。", "info");
      }

      // 3) 组装 LLM 方案；规范名 / 变体都必须是现有标签。
      var llmPlanGroups = [];
      llmGroups.forEach(function (g) {
        var canon = String(g.canonical || "").trim();
        if (lowerCanon) canon = canon.toLowerCase();
        var canonOrig = existing[canon.toLowerCase()];
        if (!canonOrig) {
          self._taskLine(state, task, "跳过分组：规范名 “" + canon + "” 不是现有标签", "info");
          return;
        }
        var keptVariants = [];
        (g.variants || []).forEach(function (v) {
          v = String(v).trim();
          var vl = v.toLowerCase();
          if (!v || vl === canonOrig.toLowerCase()) return;
          if (v.indexOf("_keyword_") === 0) return;
          if (!existing[vl]) return;
          if (vl in map) return;
          map[vl] = canonOrig;
          plan.push({ from: existing[vl], to: canonOrig, source: "llm" });
          keptVariants.push(existing[vl]);
        });
        if (keptVariants.length) llmPlanGroups.push({ canonical: canonOrig, variants: keptVariants });
      });

      // 环检测：沿映射链回溯，成环的映射整条剔除。
      var inCycle = {};
      plan.forEach(function (p) {
        var seen = {};
        var cur = p.from.toLowerCase();
        while (map[cur]) {
          if (seen[cur]) { inCycle[p.from.toLowerCase()] = true; break; }
          seen[cur] = true;
          cur = map[cur].toLowerCase();
        }
      });
      if (Object.keys(inCycle).length) {
        plan = plan.filter(function (p) { return !inCycle[p.from.toLowerCase()]; });
        Object.keys(inCycle).forEach(function (k) { delete map[k]; });
      }
      // 链尾二次归一：规范名若仍是另一组变体，沿映射链追到终点。
      Object.keys(map).forEach(function (k) {
        var cur = map[k], seen = {};
        while (map[String(cur).toLowerCase()] && !seen[String(cur).toLowerCase()]) {
          seen[String(cur).toLowerCase()] = true;
          cur = map[String(cur).toLowerCase()];
        }
        map[k] = cur;
      });
      plan.forEach(function (p) { p.to = map[p.from.toLowerCase()] || p.to; });

      if (!plan.length) {
        var nm = "未发现需要合并的同义标签（范围：" + label + "）。";
        self._taskFinish(state, task, true, nm);
        return;
      }
      plan.forEach(function (p) {
        self._taskLine(state, task, p.to + " ← " + p.from + "（" + (p.source === "rule" ? "规则表" : "模型") + "，挂载 " + (tagCount[p.from] || 0) + "）", "info");
      });

      var doApply = async function () {
        var changed = 0, fail = [];
        for (var i = 0; i < items.length; i++) {
          self._taskProgress(state, task, i + 1, items.length, "合并标签");
          var it = items[i];
          var tags = it.getTags() || [];
          var renamed = {};
          tags.forEach(function (tg) {
            var name = tg.tag || "";
            var tgt = map[name.toLowerCase()];
            if (tgt && name !== tgt) renamed[name] = tgt;
          });
          if (!Object.keys(renamed).length) continue;
          try {
            Object.keys(renamed).forEach(function (from) {
              it.removeTag(from);
              it.addTag(renamed[from]);
            });
            await it.saveTx({ skipDateModifiedUpdate: true });
            changed++;
          } catch (e) { fail.push(it.key + "（" + self._errMsg(e) + "）"); }
        }
        var msg = "标签合并完成：归并 " + plan.length + " 组（规则表 " + ruleCount +
          " / 模型 " + (plan.length - ruleCount) + "），改动条目 " + changed + " 个（范围：" + label + "）。";
        if (fail.length) msg += "\n失败：\n" + fail.slice(0, 20).join("\n");

        // 固化 LLM 归并结果：询问是否写入持久规则表，下次直接按表归并。
        if (llmPlanGroups.length) {
          try {
            if (self._confirm("是否把本次模型归并出的 " + llmPlanGroups.length +
              " 组同义标签写入持久规则表？\n选「取消」则仅本次生效，不落规则表。")) {
              self._persistSynonymGroups(llmPlanGroups);
              msg += "\n已将 " + llmPlanGroups.length + " 组写入持久规则表。";
            }
          } catch (e) {}
        }

        self._taskFinish(state, task, fail.length === 0, msg);
        self.appendOutbox("tag_merge", items.map(function (x) { return x.key; }));
      };

      if (self._pref("confirmWrite", true)) {
        if (!self._confirm("范围：" + label + "\n将按归并方案改名标签，共 " + plan.length + " 组。\n确认写回？")) {
          self._taskFinish(state, task, true, "已取消写回：归并方案仅在进度区预览，未保存。");
          return;
        }
      }
      await doApply();
    }, "tag");
  },

  // ---------------- 期刊订阅导入（RSS + arXiv，迁移自旧 journal_watch.py） ----------------

  _htmlUnescape: function (s) {
    return String(s || "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  },

  _stripHtml: function (s) {
    return this._htmlUnescape(String(s || "")
      .replace(/<!\[CDATA\[/g, "")
      .replace(/\]\]>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")).trim();
  },

  _normalizeTitle: function (s) {
    return this._stripHtml(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
  },

  // 中文占比：CJK 表意字符数 / 去空白后的总字符数（对齐旧 translation_gap.py 口径）。
  _cnRatio: function (text) {
    var s = String(text || "").replace(/\s+/g, "");
    if (!s) return 0;
    var cjk = (s.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    return cjk / s.length;
  },

  // 标题或摘要任一中文占比超过阈值（默认 50%，百分数存储；兼容旧版小数配置），即视为中文条目。
  _isChineseItem: function (title, abstract) {
    var thr = Number(this._pref("cnRatioThreshold", 50));
    thr = thr > 1 ? thr / 100 : thr;
    if (!(thr > 0) || thr >= 1) thr = 0.5;
    return this._cnRatio(title) > thr || this._cnRatio(abstract) > thr;
  },

  _tagText: function (block, tag) {
    var re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i");
    var m = block.match(re);
    return m ? this._stripHtml(m[1]) : "";
  },

  _tagAttr: function (block, tag, attr) {
    var re = new RegExp("<" + tag + "\\s[^>]*" + attr + "\\s*=\\s*\"([^\"]*)\"", "i");
    var m = block.match(re);
    return m ? this._htmlUnescape(m[1]) : "";
  },

  _splitBlocks: function (xml, tag) {
    var re = new RegExp("<" + tag + "\\b[\\s\\S]*?</" + tag + ">", "gi");
    return xml.match(re) || [];
  },

  _parseFeedEntries: function (xml, feed) {
    var self = this;
    var isAtom = /<entry[\s>]/i.test(xml);
    var blocks = this._splitBlocks(xml, isAtom ? "entry" : "item");
    return blocks.map(function (b) {
      var title = self._tagText(b, "title");
      var link = isAtom ? (self._tagAttr(b, "link", "href") || self._tagText(b, "link")) : self._tagText(b, "link");
      var guid = self._tagText(b, "guid") || self._tagText(b, "id") || link;
      var abstract = self._stripHtml(self._tagText(b, "description") || self._tagText(b, "summary"));
      var pub = self._tagText(b, "pubDate") || self._tagText(b, "published") || self._tagText(b, "updated");
      var year = (pub.match(/(19|20)\d{2}/) || [])[0] || "";
      var doi = "";
      var dm = String(link || "").match(/doi\.org\/(10\.[^\s?#]+)/i) || self._tagText(b, "doi");
      if (dm) doi = dm[1] || dm[0];
      var authorBlocks = self._splitBlocks(b, "creator").concat(self._splitBlocks(b, "author"));
      var authors = authorBlocks.map(function (a) {
        return self._stripHtml(self._tagText(a, "name") || a);
      }).filter(Boolean);
      return { guid: guid, title: title, link: link, doi: doi, abstract: abstract, year: year,
               authors: authors, source: feed.name, feedName: feed.name,
               zone: feed.zone || "", issn: feed.issn || "" };
    }).filter(function (r) { return r.title; });
  },

  // ---------------- Crossref 元数据通道（按 ISSN 回填题录，覆盖无公开 RSS 的刊） ----------------

  _crossrefYear: function (entry) {
    var cand = entry['published-print'] || entry['published-online'] || entry.published ||
               entry['published-issue'] || entry.issued;
    var parts = cand && cand['date-parts'] && cand['date-parts'][0];
    return (parts && parts[0]) ? String(parts[0]) : "";
  },

  // 解析单条 Crossref 记录为统一订阅记录结构（与 RSS / arXiv 记录同构）。
  _crossrefToRecord: function (w, feed) {
    var title = this._stripHtml((w.title && w.title[0]) || "");
    if (!title) return null;
    var doi = String(w.DOI || "").trim();
    var link = String(w.URL || (doi ? "https://doi.org/" + doi : "")).trim();
    var abstract = this._stripHtml(String(w.abstract || ""));
    var year = this._crossrefYear(w);
    var authors = (w.author || []).map(function (a) {
      var fam = String(a.family || "").trim(), giv = String(a.given || "").trim();
      return fam && giv ? (fam + " " + giv) : (fam || giv || "");
    }).filter(Boolean);
    return {
      guid: doi || link || title,
      title: title, link: link, doi: doi, abstract: abstract, year: year,
      authors: authors, source: feed.name, feedName: feed.name,
      zone: feed.zone || "", issn: feed.issn || ""
    };
  },

  // 从 Crossref 拉取某刊题录。mode=recent 取近期窗口；mode=full 分页回填历史并受每刊上限保护。
  _fetchCrossrefFeed: async function (feed, mode, state, task) {
    var self = this;
    var records = [];
    var issn = String(feed.issn || "").trim();
    if (!issn || !this._pref("watchCrossrefEnabled", true)) return records;
    var fromDate;
    if (mode === "full") {
      var years = Number(this._pref("watchBackfillYears", 5)) || 5;
      fromDate = "from-pub-date:" + (new Date().getFullYear() - years) + "-01-01";
    } else {
      var days = Number(this._pref("watchRecentDays", 30)) || 30;
      var d = new Date(Date.now() - days * 86400000);
      fromDate = "from-pub-date:" + d.toISOString().slice(0, 10);
    }
    var recentMax = Number(this._pref("watchRecentMaxPerFeed", 50)) || 50;
    var rows = mode === "full" ? 200 : 100;
    var maxPerFeed = mode === "full" ? (Number(this._pref("watchBackfillMaxPerFeed", 500)) || 500) : recentMax;
    var polite = Math.max(Number(this._pref("batchDelay", 60)) || 0, 100);
    var offset = 0;
    while (true) {
      if (task && task.canceled) break;
      await new Promise(function (r) { setTimeout(r, polite); });
      var url = "https://api.crossref.org/journals/" + encodeURIComponent(issn) + "/works" +
        "?rows=" + rows + "&offset=" + offset +
        "&sort=published&order=desc&filter=" + encodeURIComponent(fromDate) +
        "&select=title,DOI,abstract,author,published,published-print,published-online,URL,type&mailto=local@example.com";
      var resp = await Zotero.HTTP.request("GET", url, {
        method: "GET", timeout: Number(self._pref("watchFetchTimeoutSec", 45)) * 1000,
        headers: { "User-Agent": "ScholarReadAssist/1.0 (mailto:local@example.com)" }
      });
      if (resp && resp.status && !(resp.status >= 200 && resp.status < 300)) throw new Error("HTTP " + resp.status);
      var data = JSON.parse(resp.responseText || "{}");
      var items = (data.message && data.message.items) || [];
      if (!items.length) break;
      items.forEach(function (w) {
        if (w.type && w.type !== "journal-article") return;
        var rec = self._crossrefToRecord(w, feed);
        if (rec) records.push(rec);
      });
      offset += rows;
      if (items.length < rows || records.length >= maxPerFeed) break;
      await new Promise(function (r) { setTimeout(r, polite); });
    }
    return records.slice(0, maxPerFeed);
  },

  _journalFeeds: function () {
    var raw = (this._pref("journalTableJson", "") || "").trim();
    var feeds = [];
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.feeds)) feeds = parsed.feeds;
        else if (Array.isArray(parsed)) feeds = parsed;
      } catch (e) { this._diag("journal-table-parse", { error: String(e) }); }
    }
    if (!feeds.length) feeds = (this._loadSeed().feeds || []);
    return feeds.filter(function (f) { return f && f.enabled !== false && (f.rss || f.name || f.issn); });
  },

  _journalDirections: function () {
    var d = (this._pref("journalDirections", "") || "").trim();
    return d || (this._loadSeed().directions || "");
  },

  // 汇总研究树各节点的名称 / 描述 / 关键词，供订阅判定对照；空树返回空串。
  // 篇幅受限时按层级保留：根与上层节点优先，预算耗尽后当前层剩余及更深层整体省略。
  _watchTreeContext: function () {
    var norm;
    try { norm = this._treeSpecNormalize(this._treeSpec()); } catch (e) { return ""; }
    var byDepth = [];
    var walk = function (n, depth) {
      var bits = [];
      if (n.name) bits.push(n.name);
      if (n.description) bits.push("描述：" + n.description);
      if (n.include && n.include.length) bits.push("关键词：" + n.include.join("、"));
      if (bits.length) {
        if (!byDepth[depth]) byDepth[depth] = [];
        byDepth[depth].push(new Array(depth + 1).join("  ") + "- " + bits.join("；"));
      }
      (n.children || []).forEach(function (c) { walk(c, depth + 1); });
    };
    var r = norm.root;
    if (r.name || r.description || r.include.length || r.children.length) walk(r, 0);
    else (r.children || []).forEach(function (c) { walk(c, 0); });

    var LIMIT = Number(this._pref("watchTreeContextMaxChars", 3000)) || 3000, out = [], used = 0, omitted = 0, truncated = false;
    for (var d = 0; d < byDepth.length; d++) {
      var layer = byDepth[d] || [];
      for (var i = 0; i < layer.length; i++) {
        if (truncated) { omitted++; continue; }
        var line = layer[i];
        if (out.length && used + line.length > LIMIT) { truncated = true; omitted++; continue; }
        out.push(line); used += line.length + 1;
      }
    }
    if (omitted > 0) out.push("（另有 " + omitted + " 个深层节点因篇幅省略）");
    return out.join("\n");
  },

  _readJsonFile: async function (name, def) {
    try {
      var dir = this._dataDir("logs");
      if (!dir) return def;
      var file = __LB_joinPath(dir, name);
      if (!(await IOUtils.exists(file))) return def;
      var txt = await IOUtils.readUTF8(file);
      return txt ? JSON.parse(txt) : def;
    } catch (e) { return def; }
  },

  _writeJsonFile: async function (name, obj) {
    try {
      var dir = this._dataDir("logs");
      if (!dir) return;
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      await this._writeJsonAtomic(__LB_joinPath(dir, name), obj || { feeds: {} });
    } catch (e) { this._diag("state-write-failed", { error: String(e) }); }
  },

  _journalState: async function () {
    var legacy = (this._pref("journalStateJson", "") || "").trim();
    if (legacy) {
      var migrated;
      try { migrated = JSON.parse(legacy); } catch (e) { migrated = { feeds: {} }; }
      await this._writeJsonFile("watch-state.json", migrated);
      this._setPref("journalStateJson", "");
      return migrated;
    }
    return await this._readJsonFile("watch-state.json", { feeds: {} });
  },

  _saveJournalState: async function (state) {
    await this._writeJsonFile("watch-state.json", state || { feeds: {} });
  },

  _libraryFingerprints: async function () {
    var items = await this._scopeItems("library");
    var urls = {}, titles = {}, dois = {};
    items.forEach(function (it) {
      var u = (it.getField("url") || "").trim(); if (u) urls[u.toLowerCase()] = true;
      var t = this._normalizeTitle(it.getField("title") || ""); if (t) titles[t] = true;
      var d = (it.getField("DOI") || "").trim().toLowerCase(); if (d) dois[d] = true;
    }, this);
    return { urls: urls, titles: titles, dois: dois, count: items.length };
  },

  _watchJudgeOne: async function (rec, llm, directions, treeText) {
    var hasAbs = !!rec.abstract;
    var body = "# 用户研究方向\n" + directions + "\n\n# 待判定文献\n" +
      "题名：" + rec.title + (rec.source ? "\n期刊：" + rec.source : "") +
      (rec.year ? "\n年份：" + rec.year : "") + (hasAbs ? "\n摘要：" + rec.abstract : "");
    if (treeText) body += "\n\n# 研究树参考（能归入下列任一节点即视为相关）\n" + treeText;
    var raw = (await this._callLlm(llm, [
      { role: "system", content: hasAbs ? this._prompt("promptWatchAbs", WATCH_ABS_SYS) : this._prompt("promptWatchTitle", WATCH_TITLE_SYS) },
      { role: "user", content: body }
    ], { temperature: parseFloat(this._pref("tagJudgeTemperature", "0.1")) || 0.1 })).answer;
    var json = null;
    var fence = String(raw || "").match(/```(?:json)?\s*([\s\S]*?)```/i);
    var cand = fence ? fence[1] : String(raw || "");
    try { json = JSON.parse(cand); } catch (e) {
      var obj = cand.match(/\{[\s\S]*\}/);
      if (obj) { try { json = JSON.parse(obj[0]); } catch (e2) {} }
    }
    if (!json) throw new Error("判定结果不是有效 JSON");
    return {
      verdict: String(json.verdict || "").toLowerCase(),
      tier: String(json.tier || ""),
      reason: String(json.reason || "")
    };
  },

  // 批量订阅判定：按条数 + 字符预算双封顶分批；返回 [{ rec, verdict, reason, tier }]，verdict 为 null 表示判定失败。
  _watchJudgeBatch: async function (items, llm, directions, treeText, state, task) {
    var self = this;
    var batchSize = Math.max(1, parseInt(this._pref("watchJudgeBatchSize", 50), 10) || 50);
    var maxChars = Math.max(2000, parseInt(this._pref("watchBatchMaxChars", 15000), 10) || 15000);
    var results = items.map(function (rec) { return { rec: rec, verdict: null, reason: "", tier: "" }; });

    function recChars(rec) {
      return String(rec.title || "").length + String(rec.abstract || "").length +
        String(rec.source || "").length + 20;
    }
    // 切批：兼顾条数上限与单批字符预算；单条自身超长也单独成批，不硬切条目。
    var batches = [], cur = [], curChars = 0;
    for (var i = 0; i < results.length; i++) {
      var c = recChars(results[i].rec);
      if (cur.length && (cur.length >= batchSize || curChars + c > maxChars)) {
        batches.push(cur); cur = []; curChars = 0;
      }
      cur.push(results[i]); curChars += c;
    }
    if (cur.length) batches.push(cur);

    var done = 0;
    for (var b = 0; b < batches.length; b++) {
      if (this._cancelled || (task && task.cancelRequested)) break;
      var chunk = batches[b];
      if (task) this._taskLine(state, task, "判定第 " + (b + 1) + "/" + batches.length + " 批，本批 " + chunk.length + " 条", "run");
      var lines = chunk.map(function (slot, idx) {
        var rec = slot.rec;
        return (idx + 1) + ". 题名：" + rec.title +
          (rec.source ? "\n   期刊：" + rec.source : "") +
          (rec.year ? "\n   年份：" + rec.year : "") +
          (rec.abstract ? "\n   摘要：" + rec.abstract : "");
      });
      var body = "# 用户研究方向\n" + directions +
        "\n\n# 待判定文献（逐条独立判定，编号与下方列表一一对应）\n" + lines.join("\n");
      if (treeText) body += "\n\n# 研究树参考（能归入下列任一节点即视为相关）\n" + treeText;

      var batchFailed = false, batchErr = "", byId = {};
      try {
        var resp = await this._callLlm(llm, [
          { role: "system", content: WATCH_BATCH_SYS },
          { role: "user", content: body }
        ], { temperature: parseFloat(this._pref("tagJudgeTemperature", "0.1")) || 0.1 });
        this._parseJudgeArray(resp.answer).forEach(function (r) {
          var id = parseInt(r.id, 10);
          if (Number.isFinite(id)) byId[id] = r;
        });
      } catch (e) {
        batchFailed = true;
        batchErr = self._errMsg(e);
        if (task) this._taskLine(state, task, "第 " + (b + 1) + "/" + batches.length + " 批调用失败：" + batchErr + "，转逐条复核", "fail");
      }

      var direct = 0;
      for (var k = 0; k < chunk.length; k++) {
        var slot = chunk[k];
        var hit = byId[k + 1];
        if (hit) {
          var verdict = String(hit.verdict || "").toLowerCase();
          if (verdict === "recommend" || verdict === "skip") {
            slot.verdict = verdict;
            slot.reason = String(hit.reason || "");
            slot.tier = String(hit.tier || "");
            direct++;
            continue;
          }
        }
        batchFailed = true;
      }

      // 整批调用失败，或批内有漏回 / 字段异常的条目：这些条目逐条回退判定一次。
      var needFallback = chunk.filter(function (s) { return !s.verdict; }).length;
      if (batchFailed && needFallback > 0) {
        if (task) self._taskLine(state, task, "批量结果不全，逐条复核剩余 " + needFallback + " 条", "info");
        for (var m = 0; m < chunk.length; m++) {
          var s2 = chunk[m];
          if (s2.verdict) continue;
          try {
            var v = await self._watchJudgeOne(s2.rec, llm, directions, treeText);
            s2.verdict = v.verdict; s2.reason = v.reason; s2.tier = v.tier;
          } catch (e2) {
            s2.verdict = null; s2.reason = self._errMsg(e2);
            if (task) self._taskLine(state, task, "复核失败：" + s2.rec.title.slice(0, 60) + "（" + s2.reason + "）", "fail");
          }
        }
      }

      done += chunk.length;
      if (task) {
        this._taskProgress(state, task, done, results.length, "判定入库");
        this._taskLine(state, task, "第 " + (b + 1) + "/" + batches.length + " 批完成：直接命中 " + direct +
          " · 逐条复核 " + needFallback + "（累计 " + done + "/" + results.length + "）", "info");
      }
      await new Promise(function (res) { setTimeout(res, Number(self._pref("batchDelay", 60)) || 0); });
    }
    return results;
  },

  _createWatchItem: async function (rec, verdict) {
    var item = new Zotero.Item("journalArticle");
    item.libraryID = Zotero.Libraries.userLibraryID;
    item.setField("title", rec.title);
    if (rec.abstract) item.setField("abstractNote", rec.abstract.slice(0, Number(this._pref("watchAbstractMaxChars", 8000)) || 8000));
    if (rec.year) item.setField("date", rec.year);
    if (rec.source) item.setField("publicationTitle", rec.source);
    if (rec.link) item.setField("url", rec.link);
    if (rec.doi) item.setField("DOI", rec.doi);
    if (rec.authors && rec.authors.length) {
      item.setCreators(rec.authors.slice(0, 8).map(function (a) {
        var parts = String(a).split(/\s+/);
        return { creatorType: "author",
                 lastName: parts.length > 1 ? parts.slice(0, -1).join(" ") : String(a),
                 firstName: parts.length > 1 ? parts[parts.length - 1] : "" };
      }));
    }
    var extra = [
      "订阅来源：" + rec.feedName,
      "分区：" + (rec.zone || "未标注"),
      "订阅判定：" + (verdict.tier || "相关"),
      "判定理由：" + (verdict.reason || ""),
      "抓取时间：" + new Date().toLocaleString()
    ].join("\n");
    item.setField("extra", extra);
    item.addTag("期刊订阅");
    await item.saveTx({ skipSelect: true });
    return item;
  },

  _runJournalWatch: async function (mode) {
    mode = mode === "full" ? "full" : "recent";
    var self = this;
    this.appendOutbox("watch_click", { mode: mode });
    var llm = this._modelFor("watch");
    if (!this._providerKeys().length) {
      this.appendOutbox("watch_no_key", { model: llm });
      this._alert("请先在设置页为订阅判定模型填写 api_key，再执行期刊订阅导入。");
      return;
    }
    var feeds = this._journalFeeds();
    if (!feeds.length) {
      this.appendOutbox("watch_no_feeds", {});
      this._alert("期刊源表为空：请在设置页配置期刊 RSS / arXiv / Crossref（ISSN）源。");
      return;
    }
    var directions = this._journalDirections();
    var treeText = this._watchTreeContext();

    var state = this._safeState();
    this.appendOutbox("watch_state", { feeds: feeds.length, keys: this._providerKeys().length, model: llm, hasEls: !!(state.els), tasks: (state.tasks || []).length });

    var watchTitle = mode === "full" ? "期刊订阅导入 · 历史回填" : "期刊订阅导入 · 最近新增";
    this._enqueueWrite(state, "watch", watchTitle, async function (task) {
      try {
      var watchScopeNote = mode === "full"
        ? "历史回填：Crossref 近 " + self._pref("watchBackfillYears", 5) + " 年、每刊上限 " + self._pref("watchBackfillMaxPerFeed", 500) + " 条；RSS / arXiv 仅取最新页"
        : "最近新增：RSS + arXiv + Crossref 近 " + self._pref("watchRecentDays", 30) + " 天、每刊上限 " + self._pref("watchRecentMaxPerFeed", 50) + " 条";
      var arxivOn = self._pref("watchIncludeArxiv", true);
      var crOn = self._pref("watchCrossrefEnabled", true);
      var batchSize = parseInt(self._pref("watchJudgeBatchSize", 50), 10) || 50;
      var batchChars = parseInt(self._pref("watchBatchMaxChars", 15000), 10) || 15000;
      self._taskLine(state, task, "共 " + feeds.length + " 个期刊源；模式：" + (mode === "full" ? "历史回填" : "最近新增") + "。", "info");
      self._taskLine(state, task, "设置：" + watchScopeNote + "；arXiv " + (arxivOn ? "开" : "关") + "；Crossref " + (crOn ? "开" : "关") + "；判定每批 " + batchSize + " 条 / 上限 " + batchChars + " 字；模型 " + llm + "。", "info");
      self._taskLine(state, task, "研究方向画像 " + directions.length + " 字；研究树参考 " + (treeText ? treeText.length + " 字" : "空") + "。", "info");
      self._taskLine(state, task, "准备开始逐刊抓取与判定。", "run");

      var fp = await self._libraryFingerprints();
      self._taskLine(state, task, "库内现有条目 " + fp.count + " 个，已建 URL / 题名 / DOI 指纹。", "info");

      var jstate = await self._journalState();
      var kept = [], skipped = [], failed = [];
      var scoredTotal = 0;
      var imported = [], impFail = [];
      var rootCol = null, journalCol = null, dateCol = null;
      var mainJournalCols = {}, dateJournalCols = {};

      // 分组懒初始化：首个收录条目时才建根分组 / 期刊分组 / 当天日期组
      async function ensureWatchGroups() {
        if (rootCol) return;
        rootCol = await self._ensureGroupRoot();
        journalCol = await self._ensureJournalGroup(rootCol);
        if (mode === "recent") {
          var d0 = new Date();
          var dateLabel = "订阅收录 · " + d0.getFullYear() + "-" +
            String(d0.getMonth() + 1).padStart(2, "0") + "-" +
            String(d0.getDate()).padStart(2, "0");
          dateCol = await self._ensureChildCollection(rootCol, dateLabel);
          self._taskLine(state, task, "归档分组：" + GROUP_ROOT + " / " + dateLabel, "info");
        }
      }

      // 收录条目即时入库并归入全局期刊组与当天日期组子组
      async function importWatchItem(rec, verdict) {
        await ensureWatchGroups();
        var it = await self._createWatchItem(rec, verdict);
        var jname = String(it.getField("publicationTitle") || "").replace(/\s+/g, " ").trim() || "未标注";
        var jk = self._journalKey(jname);
        var mainCol = mainJournalCols[jk];
        if (!mainCol) {
          mainCol = await self._ensureChildCollection(journalCol, jname);
          mainJournalCols[jk] = mainCol;
          self._taskLine(state, task, "新建期刊分组：" + jname, "info");
        }
        it.addToCollection(mainCol.id);
        if (dateCol) {
          var dj = dateJournalCols[jk];
          if (!dj) {
            dj = await self._ensureChildCollection(dateCol, jname);
            dateJournalCols[jk] = dj;
          }
          it.addToCollection(dj.id);
        }
        await it.saveTx({ skipSelect: true });
        return it;
      }

      async function fetchText(url) {
        var resp = await Zotero.HTTP.request("GET", url, {
          method: "GET", timeout: Number(self._pref("watchFetchTimeoutSec", 45)) * 1000,
          headers: { "User-Agent": "ScholarReadAssist/1.0" }
        });
        if (resp && resp.status && !(resp.status >= 200 && resp.status < 300)) {
          throw new Error("HTTP " + resp.status);
        }
        return resp.responseText || "";
      }

      for (var fi = 0; fi < feeds.length; fi++) {
        var feed = feeds[fi];
        var stateKey = feed.issn || feed.name;
        var feedState = (jstate.feeds && jstate.feeds[stateKey]) || { scored: [] };
        var scored = {};
        (feedState.scored || []).forEach(function (g) { scored[g] = true; });

        self._taskProgress(state, task, fi, feeds.length, "期刊 " + feed.name);
        self._taskLine(state, task, "—— 第 " + (fi + 1) + "/" + feeds.length + " 个期刊：" + feed.name + (feed.issn ? "（ISSN " + feed.issn + "）" : ""), "run");

        // —— 阶段一：抓取该刊全部通道，先缓存候选，不立即判定 ——
        var records = [];
        var chRss = 0, chArxiv = 0, chCr = 0;
        if (feed.rss) {
          try {
            self._taskLine(state, task, "抓取 RSS：" + feed.name, "run");
            var xml = await fetchText(feed.rss);
            var rssRecs = self._parseFeedEntries(xml, feed);
            rssRecs.forEach(function (r) { r._channel = "RSS"; });
            chRss = rssRecs.length;
            records = records.concat(rssRecs);
          } catch (e) {
            self._taskLine(state, task, "RSS 抓取失败（" + feed.name + "）：" + self._errMsg(e), "info");
          }
        }
        if (self._pref("watchIncludeArxiv", true) && feed.name) {
          try {
            self._taskLine(state, task, "检索 arXiv：" + feed.name, "run");
            var aq = "http://export.arxiv.org/api/query?search_query=" +
              encodeURIComponent("jr:\"" + feed.name + "\"") +
              "&max_results=" + (Number(self._pref("watchArxivMax", 15)) || 15) + "&sortBy=submittedDate&sortOrder=descending";
            var ax = await fetchText(aq);
            var axRecs = self._parseFeedEntries(ax, feed);
            axRecs.forEach(function (r) { r._channel = "arXiv"; });
            chArxiv = axRecs.length;
            records = records.concat(axRecs);
          } catch (e) {
            self._taskLine(state, task, "arXiv 检索失败（" + feed.name + "）：" + self._errMsg(e), "info");
          }
        }
        if (self._pref("watchCrossrefEnabled", true) && feed.issn) {
          try {
            self._taskLine(state, task, "Crossref 元数据：" + feed.name, "run");
            var cr = await self._fetchCrossrefFeed(feed, mode, state, task);
            cr.forEach(function (r) { r._channel = "Crossref"; });
            chCr = cr.length;
            records = records.concat(cr);
            self._taskLine(state, task, "Crossref 取到 " + cr.length + " 条：" + feed.name, "info");
          } catch (e) {
            self._taskLine(state, task, "Crossref 抓取失败（" + feed.name + "）：" + self._errMsg(e), "info");
          }
        }

        // 去重（库内指纹 + 历史已判定 + 本轮渠道间），形成待判定候选
        // 本轮渠道间：DOI / 题名归一化 / URL 任一相同即视为同一篇；信息更全的渠道优先保留（Crossref > arXiv > RSS）
        function _channelRank(rec) {
          if (rec._channel === "Crossref") return 2;
          if (rec._channel === "arXiv") return 1;
          return 0;
        }
        records.sort(function (a, b) { return _channelRank(b) - _channelRank(a); });
        var pending = [];
        var seenRunDoi = {}, seenRunUrl = {}, seenRunTitle = {}, seenRunGuid = {};
        var dupLibrary = 0, dupRun = 0;
        for (var ri = 0; ri < records.length; ri++) {
          var rec = records[ri];
          if (!rec.title) continue;
          var nt = self._normalizeTitle(rec.title);
          var dKey = rec.doi ? rec.doi.toLowerCase() : "";
          var uKey = rec.link ? rec.link.toLowerCase() : "";
          if (rec.guid && scored[rec.guid]) { dupLibrary++; continue; }
          if (uKey && fp.urls[uKey]) { dupLibrary++; continue; }
          if (nt && fp.titles[nt]) { dupLibrary++; continue; }
          if (dKey && fp.dois[dKey]) { dupLibrary++; continue; }
          // 本轮渠道间互比：DOI / 题名 / URL 任一命中即判重
          if (dKey && seenRunDoi[dKey]) { dupRun++; continue; }
          if (uKey && seenRunUrl[uKey]) { dupRun++; continue; }
          if (nt && seenRunTitle[nt]) { dupRun++; continue; }
          if (rec.guid && seenRunGuid[rec.guid]) { dupRun++; continue; }
          if (dKey) seenRunDoi[dKey] = true;
          if (uKey) seenRunUrl[uKey] = true;
          if (nt) seenRunTitle[nt] = true;
          if (rec.guid) seenRunGuid[rec.guid] = true;
          pending.push(rec);
        }

        self._taskLine(state, task,
          "抓取完成：" + feed.name + "，候选 " + pending.length +
          " 条（RSS " + chRss + " · arXiv " + chArxiv + " · Crossref " + chCr + "）" +
          (records.length !== pending.length
            ? "，去重 " + (records.length - pending.length) + " 条（库内 " + dupLibrary + " · 本轮渠道间 " + dupRun + "）"
            : ""), "info");

        if (!pending.length) {
          jstate.feeds[stateKey] = feedState;
          await new Promise(function (r) { setTimeout(r, Number(self._pref("batchDelay", 60)) || 0); });
          continue;
        }

        // —— 阶段二：批量判定是否入库 ——
        self._taskLine(state, task, "开始判定 " + pending.length + " 条是否入库：" + feed.name, "run");
        var judged = await self._watchJudgeBatch(pending, llm, directions, treeText, state, task);

        var feedKept = 0, feedSkip = 0, feedFail = 0;
        for (var ji = 0; ji < judged.length; ji++) {
          var slot = judged[ji];
          var rec = slot.rec;
          if (!slot.verdict) {
            feedFail++;
            failed.push({ rec: rec, reason: slot.reason || "判定失败" });
            self._taskLine(state, task, "判定失败（暂不记已判定，下次重试）：" + rec.title.slice(0, 60) +
              (slot.reason ? "（" + slot.reason + "）" : ""), "fail");
            continue;
          }
          scoredTotal++;
          if (rec.guid) {
            scored[rec.guid] = true;
            feedState.scored = feedState.scored || [];
            feedState.scored.push(rec.guid);
            if (feedState.scored.length > 5000) feedState.scored = feedState.scored.slice(-5000);
          }
          var verdict = { verdict: slot.verdict, tier: slot.tier, reason: slot.reason };
          if (slot.verdict === "recommend") {
            feedKept++;
            kept.push({ rec: rec, verdict: verdict });
            try {
              var it = await importWatchItem(rec, verdict);
              imported.push(it.key);
              self._taskLine(state, task, "收录（" + slot.tier + "）已入库入组：" + rec.title.slice(0, 80), "done");
            } catch (e) {
              impFail.push(rec.title.slice(0, 60) + "（" + self._errMsg(e) + "）");
              self._taskLine(state, task, "入库失败：" + self._errMsg(e), "fail");
            }
          } else {
            feedSkip++;
            skipped.push({ rec: rec, verdict: verdict });
            self._taskLine(state, task, "跳过（" + (slot.tier || slot.verdict) + "）：" + rec.title.slice(0, 60), "info");
          }
        }
        self._taskLine(state, task, "本刊判定结束：收录 " + feedKept + " · 跳过 " + feedSkip + " · 失败 " + feedFail, "info");

        jstate.feeds[stateKey] = feedState;
        await new Promise(function (r) { setTimeout(r, Number(self._pref("batchDelay", 60)) || 0); });
      }

      try {
        var logRows = kept.concat(skipped).map(function (x) {
          return JSON.stringify({ at: new Date().toISOString(), verdict: x.verdict.verdict,
            tier: x.verdict.tier, reason: x.verdict.reason, title: x.rec.title,
            source: x.rec.source, link: x.rec.link });
        });
        if (logRows.length) __LB_append(self._dataDir("logs"), "watch-verdict.jsonl", logRows.join("\n") + "\n");
      } catch (e) {}

      await self._saveJournalState(jstate);
      var finishMsg;
      if (!kept.length) {
        finishMsg = "本次订阅判定 " + scoredTotal + " 条：收录 0，跳过 " + skipped.length + "，失败 " + failed.length + "。";
      } else {
        finishMsg = "期刊订阅导入完成：新入库 " + imported.length + " 条，跳过 " + skipped.length +
          "，判定失败 " + failed.length + "。";
      }
      if (impFail.length) finishMsg += "\n入库失败：\n" + impFail.slice(0, 20).join("\n");
      self._taskFinish(state, task, impFail.length === 0 && failed.length === 0, finishMsg);
      self.appendOutbox("watch_import", imported);
      } catch (e) {
        self.appendOutbox("watch_error", { error: self._errMsg(e) });
        self._taskFinish(state, task, false, "订阅任务异常：" + self._errMsg(e));
      }
    }, "watch");
  },

  // ---------------- 研究主题树（迁移自旧 tree_update.py / tree_node.py） ----------------

  _treeSpec: function () {
    var raw = (this._pref("treeSpecJson", "") || "").trim();
    if (raw) {
      try { return JSON.parse(raw); } catch (e) { this._diag("tree-spec-parse", { error: String(e) }); }
    }
    return this._loadSeed().treeSpec || {};
  },
  _splitKeywords: function (str) {
    return String(str || "").split(/[,，、;；]/).map(function (x) { return x.trim(); }).filter(Boolean);
  },

  // 把旧规格（root + dimensions 两层）规范成任意深度的嵌套节点树。
  _treeSpecNormalize: function (spec) {
    spec = spec && typeof spec === "object" ? spec : {};
    var mk = function (n) {
      n = n && typeof n === "object" ? n : {};
      return {
        name: String(n.name || "").trim(),
        description: String(n.description || "").trim(),
        include: Array.isArray(n.include) ? n.include.map(String) : [],
        children: Array.isArray(n.children) ? n.children.map(mk) : []
      };
    };
    // 兼容早期多视图遗留结构 { views: [{ view, root: {...} }] }：折叠为一棵，各视图根作为一级节点。
    if (!spec.root && !Array.isArray(spec.dimensions) && Array.isArray(spec.views)) {
      spec = {
        view: "",
        root: {
          name: "", description: "", include: [],
          children: spec.views.map(function (v) {
            var node = mk(v && v.root);
            if (!node.name && v && String(v.view || "").trim()) node.name = String(v.view).trim();
            return node;
          })
        }
      };
    }
    var root = mk(spec.root);
    if (!root.children.length && Array.isArray(spec.dimensions)) {
      root.children = spec.dimensions.map(function (dim) {
        var dn = mk(dim);
        dn.children = Array.isArray(dim.children) ? dim.children.map(mk) : [];
        return dn;
      });
    }
    return { view: String(spec.view || "").trim(), root: root };
  },

  // 嵌套规格 → 平铺行（level 为缩进层级，0 为根节点）。
  _specToRows: function (spec) {
    var norm = this._treeSpecNormalize(spec);
    var rows = [];
    var walk = function (n, level) {
      rows.push({ level: level, name: n.name, description: n.description, keywords: n.include.join(", ") });
      (n.children || []).forEach(function (c) { walk(c, level + 1); });
    };
    var r = norm.root;
    if (r.name || r.description || r.include.length || r.children.length) walk(r, 0);
    else (r.children || []).forEach(function (c) { walk(c, 0); });
    return { view: norm.view, rows: rows };
  },

  // 平铺行 → 嵌套规格。
  _rowsToSpec: function (view, rows) {
    var self = this;
    var clean = (rows || []).filter(function (r) { return String(r.name || "").trim(); });
    var mk = function (r) {
      return {
        name: String(r.name).trim(),
        description: String(r.description || "").trim(),
        include: self._splitKeywords(r.keywords),
        children: []
      };
    };
    if (!clean.length) {
      return { view: String(view || "").trim(), root: { name: "", description: "", include: [], children: [] } };
    }
    var root = mk(clean[0]);
    var stack = [{ level: clean[0].level || 0, node: root }];
    for (var i = 1; i < clean.length; i++) {
      var n = mk(clean[i]);
      var lvl = clean[i].level || 0;
      while (stack.length > 1 && stack[stack.length - 1].level >= lvl) stack.pop();
      stack[stack.length - 1].node.children.push(n);
      stack.push({ level: lvl, node: n });
    }
    return { view: String(view || "").trim(), root: root };
  },

  // 嵌套规格 → Markdown 大纲。
  _specToMarkdown: function (spec) {
    var norm = this._treeSpecNormalize(spec);
    var treeLabel = norm.view || norm.root.name || "（未命名）";
    var lines = ["# 树：" + treeLabel];
    var walk = function (n, depth) {
      var indent = new Array(depth + 1).join("  ");
      lines.push(indent + "- " + (n.name || "（未命名）"));
      if (n.description) lines.push(indent + "  描述：" + n.description);
      if (n.include.length) lines.push(indent + "  关键词：" + n.include.join(", "));
      (n.children || []).forEach(function (c) { walk(c, depth + 1); });
    };
    walk(norm.root, 0);
    return lines.join("\n");
  },

  // Markdown 大纲 → 嵌套规格。
  _markdownToSpec: function (md) {
    var self = this;
    var view = "";
    var rows = [];
    String(md || "").split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var vm = line.match(/^#\s*(?:视图|树)[:：]\s*(.+)$/);
      if (vm) { view = vm[1].trim(); return; }
      var bullet = line.match(/^(\s*)-\s+(.+)$/);
      if (bullet) {
        var level = Math.floor(bullet[1].length / 2);
        rows.push({ level: level, name: bullet[2].trim(), description: "", keywords: "" });
        return;
      }
      var dm = line.match(/^\s*描述[:：]\s*(.+)$/);
      var km = line.match(/^\s*关键词[:：]\s*(.+)$/);
      if (rows.length) {
        if (dm) rows[rows.length - 1].description = dm[1].trim();
        if (km) rows[rows.length - 1].keywords = km[1].trim();
      }
    });
    return self._rowsToSpec(view, rows);
  },



  _ensureChildCollection: async function (parent, name) {
    var kids = parent.getChildCollections ? parent.getChildCollections(false, false) : [];
    for (var i = 0; i < kids.length; i++) { if (kids[i].name === name) return kids[i]; }
    var col = new Zotero.Collection();
    col.libraryID = Zotero.Libraries.userLibraryID;
    col.name = name;
    col.parentID = parent.id;
    await col.saveTx();
    return col;
  },

  _itemSearchText: async function (item) {
    var parts = [item.getField("title") || "", item.getField("abstractNote") || ""];
    var digest = this._existingDigestNote(item);
    if (digest) parts.push(this._stripNoteHtml(digest.getNote()));
    var attIds = item.getAttachments(false) || [];
    for (var a = 0; a < attIds.length; a++) {
      var t = await this._attachmentFullText(Zotero.Items.get(attIds[a]));
      if (t && t.trim()) { parts.push(t.trim().slice(0, 4000)); break; }
    }
    return parts.join("\n").toLowerCase();
  },

  _keywordsHit: function (text, keywords) {
    if (!keywords || !keywords.length) return false;
    for (var i = 0; i < keywords.length; i++) {
      var k = String(keywords[i] || "").trim().toLowerCase();
      if (k && text.indexOf(k) >= 0) return true;
    }
    return false;
  },

  _treeRootName: function (view) { return "树/" + view; },

  _collectionNote: async function (col) {
    var childIds = [];
    try { childIds = col.getChildItems(true, false) || []; } catch (e) {}
    for (var i = 0; i < childIds.length; i++) {
      var n0 = Zotero.Items.get(childIds[i]);
      if (n0 && n0.isNote() && !n0.deleted) return n0;
    }
    var all = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true);
    for (var j = 0; j < all.length; j++) {
      var n = all[j];
      if (n && n.isNote() && !n.deleted && (n.getCollections() || []).indexOf(col.id) >= 0) return n;
    }
    return null;
  },

  _upsertCollectionNote: async function (col, bodyHtml) {
    var note = await this._collectionNote(col);
    if (note && note.getNote()) await this._archiveNote("tree-" + col.id, col.key || col.name, note.getNote());
    if (!note) {
      note = new Zotero.Item("note");
      note.libraryID = Zotero.Libraries.userLibraryID;
      note.addToCollection(col.id);
    }
    note.setNote(bodyHtml);
    await note.saveTx({ skipSelect: true });
    return note;
  },

  _syncCollectionMembers: async function (col, memberIds, task, state, label) {
    var current = col.getChildItems(true, false) || [];
    var want = {};
    memberIds.forEach(function (id) { want[id] = true; });
    var added = 0, removed = 0;
    for (var i = 0; i < current.length; i++) {
      var id = current[i];
      if (!want[id]) {
        var it = Zotero.Items.get(id);
        if (it) {
          it.removeFromCollection(col.id);
          await it.saveTx({ skipDateModifiedUpdate: true });
          removed++;
        }
      }
    }
    for (var j = 0; j < memberIds.length; j++) {
      if (current.indexOf(memberIds[j]) < 0) {
        var add = Zotero.Items.get(memberIds[j]);
        if (add) {
          add.addToCollection(col.id);
          await add.saveTx({ skipDateModifiedUpdate: true });
          added++;
        }
      }
    }
    if (task) this._taskLine(state, task, label + "：加入 " + added + "，移出 " + removed + "。", "info");
  },

  // 按树规格同步插件树下的合集：缺的建出、规格已移除的节点合集删除（条目保留在文库）。
  // 固定插件桶（关键词 / 翻译 / 提炼 / 人工笔记 / 期刊分组）整支保留；绝不触碰用户其他根合集。
  _syncTreeCollections: async function (spec, task, state) {
    var self = this;
    var groupRoot = await self._ensureGroupRoot();
    var rootNode = spec.root || { name: "", description: "", include: [], children: [] };
    var rootName = rootNode.name || spec.view || "研究树";

    var fixedNames = {};
    Object.keys(GROUP_COLLECTIONS).forEach(function (k) { fixedNames[GROUP_COLLECTIONS[k]] = true; });
    Object.keys(GROUP_LEGACY_NAMES).forEach(function (k) { fixedNames[GROUP_LEGACY_NAMES[k]] = true; });
    fixedNames[GROUP_JOURNAL] = true;

    var findChild = function (parent, name) {
      var kids = parent.getChildCollections ? parent.getChildCollections(false, false) : [];
      for (var i = 0; i < kids.length; i++) { if (kids[i].name === name) return kids[i]; }
      return null;
    };
    var expected = {};

    var noteHtml = function (node) {
      return "<h3>" + self._escHtml(node.name || rootName) + "</h3>" +
        (node.description ? "<p>描述：" + self._escHtml(node.description) + "</p>" : "") +
        (node.include.length ? "<p>关键词：" + self._escHtml(node.include.join("、")) + "</p>" : "");
    };

    var ensureWalk = async function (parentCol, node, depth) {
      var name = node.name || (depth === 0 ? rootName : "未命名");
      var col = findChild(parentCol, name);
      if (!col) {
        col = new Zotero.Collection();
        col.libraryID = Zotero.Libraries.userLibraryID;
        col.name = name;
        col.parentID = parentCol.id;
        await col.saveTx();
      }
      expected[col.id] = true;
      await self._upsertCollectionNote(col, noteHtml(node));
      for (var c = 0; c < (node.children || []).length; c++) {
        await ensureWalk(col, node.children[c], depth + 1);
      }
      return col;
    };

    // 固定中间层容器：ScholarRead Assist → 研究树 → 根节点合集 → 子节点。
    var wrapper = findChild(groupRoot, TREE_GROUP_NAME);
    if (!wrapper) {
      wrapper = new Zotero.Collection();
      wrapper.libraryID = Zotero.Libraries.userLibraryID;
      wrapper.name = TREE_GROUP_NAME;
      wrapper.parentID = groupRoot.id;
      await wrapper.saveTx();
    }
    expected[wrapper.id] = true;

    var specEmpty = !rootNode.name && !rootNode.description && !rootNode.include.length && !rootNode.children.length;
    if (!specEmpty) await ensureWalk(wrapper, rootNode, 0);

    var collectTree = function (parent) {
      var kids = parent.getChildCollections ? parent.getChildCollections(false, false) : [];
      var res = [];
      kids.forEach(function (k) {
        if (fixedNames[String(k.name || "")]) return;
        res.push(k);
        res = res.concat(collectTree(k));
      });
      return res;
    };
    var depthOf = function (col) {
      var d = 0, cur = col;
      while (cur && cur.parentID) { d++; cur = Zotero.Collections.get(cur.parentID); }
      return d;
    };
    var orphans = collectTree(groupRoot).filter(function (c) { return !expected[c.id]; });
    orphans.sort(function (a, b) { return depthOf(b) - depthOf(a); });
    var removed = 0;
    for (var i = 0; i < orphans.length; i++) {
      var oc = orphans[i];
      try {
        // 删除合集即断开其合集—条目关联；条目、PDF、笔记仍保留在文库。
        await oc.deleteTx();
        removed++;
        if (task) self._taskLine(state, task, "移除规格外的节点合集「" + oc.name + "」（条目保留在文库）。", "info");
      } catch (e) {
        if (task) self._taskLine(state, task, "合集「" + oc.name + "」移除失败：" + self._errMsg(e), "info");
      }
    }
    return { expected: Object.keys(expected).length, removed: removed };
  },

  _itemByKeySync: function (key) {
    try { return Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key); }
    catch (e) { return null; }
  },

  _parseJudgeArray: function (raw) {
    var json = null;
    var fence = String(raw || "").match(/```(?:json)?\s*([\s\S]*?)```/i);
    var cand = fence ? fence[1] : String(raw || "");
    try { json = JSON.parse(cand); } catch (e) {
      var obj = cand.match(/\[[\s\S]*\]/);
      if (obj) { try { json = JSON.parse(obj[0]); } catch (e2) {} }
    }
    if (!json) return [];
    if (Array.isArray(json)) return json;
    return Array.isArray(json.results) ? json.results : [];
  },

  // ---------------- 节点整理：判定域 / 标准 / 状态 ----------------

  // 排除合集名名单 → 合集 ID 集合（含子合集）。
  _excludedCollectionIds: function () {
    var names = String(this._pref("treeExcludeCollections", "") || "")
      .split(/[,，;；\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
    var byName = {};
    names.forEach(function (n) { byName[n.toLowerCase()] = true; });
    var ids = {};
    var walk = function (col) {
      ids[col.id] = true;
      var kids = col.getChildCollections ? col.getChildCollections(false, false) : [];
      kids.forEach(walk);
    };
    this._allCollections().forEach(function (c) {
      if (byName[String(c.name || "").toLowerCase()]) walk(c);
    });
    return ids;
  },

  _itemInCollectionSet: function (item, idSet) {
    var ids = item.getCollections() || [];
    for (var i = 0; i < ids.length; i++) if (idSet[ids[i]]) return true;
    return false;
  },

  // 解析节点笔记中的“描述 / 关键词”两段标准；缺省回退首行 / 节点名。
  _parseNodeCriteria: function (col, noteText) {
    var text = String(noteText || "");
    var desc = "", keywords = [];
    var lines = text.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      var md = ln.match(/^描述[:：]\s*(.+)$/);
      var mk = ln.match(/^关键词[:：]\s*(.+)$/);
      if (md) desc = md[1].trim();
      else if (mk) keywords = mk[1].split(/[,，、;；]/).map(function (x) { return x.trim(); }).filter(Boolean);
    }
    if (!desc) {
      var first = lines.map(function (x) { return x.trim(); }).filter(Boolean)[0];
      desc = first || col.name || "";
    }
    return { description: desc, keywords: keywords };
  },

  // 节点整理状态（增量时间戳）持久化 JSON。
  _treeState: async function () {
    var st = await this._readJsonFile("tree-state.json", { nodes: {} });
    if (!st || typeof st !== "object" || !st.nodes) st = { nodes: {} };
    return st;
  },

  _saveTreeState: async function (st) {
    await this._writeJsonFile("tree-state.json", st || { nodes: {} });
  },

  // 判定域：父合集整棵子树递归——父直属 + 其下所有子分组 / 孙分组条目都纳入当前节点候选；
  // 根节点父级是固定分组容器（研究树 / 插件根）时回退全库；排除名单内合集及其子合集条目。
  _nodeDomainItems: async function (nodeCol, excludedIds) {
    var self = this;
    var parent = null;
    try { parent = nodeCol.parentID ? Zotero.Collections.get(nodeCol.parentID) : null; } catch (e) { parent = null; }
    var parentIsWrapper = parent && (parent.name === TREE_GROUP_NAME || parent.name === GROUP_ROOT);
    var raw = [];
    if (parent && !parentIsWrapper) {
      raw = this._subtreeItems(parent).filter(function (it) { return self._treeItemOk(it); });
    } else {
      raw = await this._scopeItems("library", true);
    }
    if (excludedIds && Object.keys(excludedIds).length) {
      raw = raw.filter(function (it) { return !self._itemInCollectionSet(it, excludedIds); });
    }
    return raw;
  },

  // 合集整棵子树的合集 ID 集合（含自身，递归子/孙分组，排除回收站合集）。
  _subtreeCollectionIds: function (col) {
    var ids = {};
    if (!col) return ids;
    var normCol = function (k) {
      return (typeof k === "number" || typeof k === "string") ? Zotero.Collections.get(k) : k;
    };
    var walk = function (c) {
      if (!c || ids[c.id]) return;
      ids[c.id] = true;
      var kids = c.getChildCollections ? c.getChildCollections(false, false) : [];
      kids.forEach(function (k) { walk(normCol(k)); });
    };
    walk(col);
    return ids;
  },

  // 合集整棵子树的条目（直属 + 子孙分组，按条目去重；不做类型/回收站过滤，由调用方判定）。
  _subtreeItems: function (col) {
    var ids = this._subtreeCollectionIds(col);
    var out = [], seen = {};
    Object.keys(ids).forEach(function (cid) {
      var c = Zotero.Collections.get(cid);
      if (!c) return;
      var direct = c.getChildItems ? c.getChildItems(false, false) : [];
      direct.forEach(function (it) {
        var id = (typeof it === "number" || typeof it === "string") ? it : it.id;
        if (!id || seen[id]) return;
        seen[id] = true;
        var item = Zotero.Items.get(id);
        if (item) out.push(item);
      });
    });
    return out;
  },

  // 增量判定：仅保留给定时间戳之后新增的条目。
  _isNewSince: function (item, ts) {
    if (!ts) return true;
    var t = new Date(ts).getTime();
    if (!Number.isFinite(t)) return true;
    var added = item.dateAdded ? new Date(item.dateAdded).getTime() : NaN;
    return Number.isFinite(added) && added > t;
  },

  // 从旧节点笔记中剥出综述正文（去掉描述 / 关键词标准行）。
  _existingSummaryText: function (note) {
    if (!note) return "";
    var lines = this._stripNoteHtml(note.getNote()).split(/\r?\n/);
    var out = [];
    lines.forEach(function (ln) {
      var t = ln.trim();
      if (/^(描述|关键词)[:：]/.test(t)) return;
      if (/^成员\s*\d+\s*篇/.test(t) || /生成时间[:：]/.test(t)) return;
      out.push(ln);
    });
    return out.join("\n").trim();
  },

  // 组装节点笔记 HTML：顶部描述 / 关键词标准 + 综述区 + 元信息。
  _buildNodeNoteHtml: function (criteria, summaryHtml, memberCount) {
    var kw = (criteria.keywords || []).join("、");
    var desc = this._escHtml(criteria.description || "（未填写描述）");
    var kwHtml = kw ? this._escHtml(kw) : "（待归纳）";
    var summary = summaryHtml ? this._mdToHtml(summaryHtml) : "<p>（暂无综述）</p>";
    return "<h3>描述：" + desc + "</h3>" +
      "<p>关键词：" + kwHtml + "</p>" +
      '<hr style="margin:6px 0"/>' +
      '<div class="lb-node-summary">' + summary + "</div>" +
      '<p style="color:#888;font-size:11px">成员 ' + memberCount +
      " 篇 · 生成时间：" + this._escHtml(new Date().toLocaleString()) + "</p>";
  },

  // 依据节点描述、成员标题 / 提炼要点 / 标签，由 LLM 归纳节点关键词。
  _refreshNodeKeywords: async function (nodeCol, criteria, members, llm, task, state) {
    var lines = [];
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      var mat = null;
      try { mat = await this._loadMaterial(m, this._pref("maxChars", 120000)); } catch (e) { mat = null; }
      var tags = this._tagNames(m).join("、");
      var kdig = (mat && mat.digest) || "";
      lines.push("- " + (m.getField("title") || "（无标题）") +
        (tags ? "｜标签：" + tags : "") +
        (kdig ? "｜要点：" + kdig : ""));
    }
    var resp = await this._callLlm(llm, [
      { role: "system", content: this._prompt("promptTreeKeywords", TREE_KEYWORDS_SYS) },
      { role: "user", content: "节点描述：" + criteria.description + "\n\n# 成员文献\n" + lines.join("\n") }
    ], { temperature: 0.1 });
    var arr = this._parseJudgeArray(resp.answer);
    var kws = [];
    arr.forEach(function (r) {
      if (typeof r === "string") kws.push(r);
      else if (r && (r.keyword || r.term)) kws.push(r.keyword || r.term);
    });
    if (!kws.length) {
      var flat = String(resp.answer || "").match(/[^\s,，、;；"'\[\]{}]+/g);
      if (flat) kws = flat.slice(0, 10);
    }
    criteria.keywords = kws.slice(0, 10).map(function (x) { return String(x).trim(); }).filter(Boolean);
    return criteria;
  },

  // 基于最终成员的标题与提炼稿生成节点综述。
  _generateNodeSummary: async function (members, criteria, llm) {
    var digestLines = [];
    for (var i = 0; i < members.length; i++) {
      var fm = null;
      try { fm = await this._loadMaterial(members[i], this._pref("maxChars", 120000)); } catch (e) { fm = null; }
      var sdig = (fm && fm.digest) || "无提炼稿";
      digestLines.push("- " + (members[i].getField("title") || "（无标题）") + "：" + sdig);
    }
    var summaryMax = this._pref("summaryMaxChars", 500);
    var resp = await this._callLlm(llm, [
      { role: "system", content: this._prompt("promptTreeSummary", TREE_SUMMARY_SYS) },
      { role: "user", content: "节点：" + criteria.description + "\n\n# 文献\n" + digestLines.join("\n") +
        "\n\n# 篇幅约束\n节点综述不超过 " + summaryMax + " 字。" }
    ], { temperature: parseFloat(this._pref("summaryTemperature", "0.2")) || 0.2 });
    var summary = resp.answer || "";
    if (summary && summary.length > summaryMax) summary = summary.slice(0, summaryMax);
    return summary;
  },

  _runTreeBuild: function () {
    var self = this;
    var spec = this._treeSpecNormalize(this._treeSpec());
    var view = String(spec.view || spec.root.name || "研究树").trim();
    var input = null;
    try { input = Services.prompt(null, "ScholarRead Assist", "研究树名称（根节点合集名）：", view); } catch (e) {}
    if (input === null) return;
    if (input && input.trim()) view = input.trim();

    var state = this._safeState();

    this._enqueueWrite(state, "tree", "按规则建研究树", async function (task) {
      var items = await self._scopeItems("library", true);
      self._taskLine(state, task, "全库条目 " + items.length + " 个；视图：" + view, "info");
      self._taskLine(state, task, "开始按规则构建研究树分组…", "run");

      var root = await self._ensureGroupRoot();
      var wrapper = await self._ensureChildCollection(root, TREE_GROUP_NAME);
      var rootNode = spec.root;
      var rootCol = await self._ensureChildCollection(wrapper, rootNode.name || view || "研究树");

      var textCache = {};
      var rootMembers = items;
      if (rootNode.include.length) {
        rootMembers = [];
        for (var i = 0; i < items.length; i++) {
          var txt = await self._itemSearchText(items[i]);
          textCache[items[i].id] = txt;
          if (self._keywordsHit(txt, rootNode.include)) rootMembers.push(items[i]);
        }
      } else {
        for (var j = 0; j < items.length; j++) textCache[items[j].id] = await self._itemSearchText(items[j]);
      }
      rootMembers = rootMembers.filter(function (x) { return self._treeEligible(x); });
      self._taskLine(state, task, "根节点「" + (rootNode.name || view) + "」命中 " + rootMembers.length + " 篇。", "info");

      var counts = [];
      function rootNoteHtml(node) {
        return "<h3>" + self._escHtml(node.name || view) + "</h3>" +
          (node.description ? "<p>描述：" + self._escHtml(node.description) + "</p>" : "") +
          (node.include.length ? "<p>关键词：" + self._escHtml(node.include.join("、")) + "</p>" : "");
      }
      await self._syncCollectionMembers(rootCol, rootMembers.map(function (x) { return x.id; }),
        task, state, rootNode.name || view);
      counts.push((rootNode.name || view) + " " + rootMembers.length + " 篇");
      await self._upsertCollectionNote(rootCol, rootNoteHtml(rootNode));

      async function buildNode(parentCol, node, parentMembers, depth) {
        var col = await self._ensureChildCollection(parentCol, node.name || "未命名");
        var members = parentMembers;
        if (node.include.length) {
          members = [];
          for (var mi = 0; mi < parentMembers.length; mi++) {
            var pit = parentMembers[mi];
            if (!textCache[pit.id]) textCache[pit.id] = await self._itemSearchText(pit);
            if (self._keywordsHit(textCache[pit.id], node.include)) members.push(pit);
          }
        }
        members = members.filter(function (x) { return self._treeEligible(x); });
        await self._syncCollectionMembers(col, members.map(function (x) { return x.id; }),
          task, state, node.name || "未命名");
        self._taskLine(state, task, new Array(depth + 1).join("  ") + "节点「" + (node.name || "未命名") + "」归入 " + members.length + " 篇", "info");
        counts.push(new Array(depth + 1).join("  ") + (node.name || "未命名") + " " + members.length + " 篇");
        await self._upsertCollectionNote(col, rootNoteHtml(node));
        for (var c = 0; c < (node.children || []).length; c++) {
          await buildNode(col, node.children[c], members, depth + 1);
        }
      }
      for (var rc = 0; rc < (rootNode.children || []).length; rc++) {
        await buildNode(rootCol, rootNode.children[rc], rootMembers, 1);
      }

      // 兜底清扫：研究树分支下所有现存节点集合（含历史遗留、不在当前规格内的孤儿节点），
      // 剔除无 AI 提炼且无人记的不合格直接成员；固定状态桶在插件根下，不在本分支内，不受影响。
      var treeCols = [];
      (function walkCol(c) {
        var kids = c.getChildCollections ? c.getChildCollections(false, false) : [];
        kids.forEach(function (k) { treeCols.push(k); walkCol(k); });
      })(wrapper);
      var pruned = 0;
      for (var wi = 0; wi < treeCols.length; wi++) {
        var wcol = treeCols[wi];
        var wids = wcol.getChildItems(true, false) || [];
        for (var wj = 0; wj < wids.length; wj++) {
          var wit = Zotero.Items.get(wids[wj]);
          if (!wit || typeof wit.isRegularItem !== "function" || wit.deleted) continue;
          if (self._treeEligible(wit)) continue;
          await self._setItemCollection(wcol, wit, false);
          pruned++;
        }
      }
      if (pruned) self._taskLine(state, task, "兜底清扫研究树历史遗留不合格成员 " + pruned + " 篇。", "info");

      self._taskFinish(state, task, true, "研究树「" + view + "」已按规则建好：根 " + rootMembers.length +
        " 篇，子节点 " + counts.length + " 个。");
      self.appendOutbox("tree_build", rootMembers.map(function (x) { return x.key; }));
    });
  },

  _resolveTreeNode: function () {
    var self = this;
    var active = this._activeCollection();
    // 合集右键菜单：当前选中合集即目标，不再额外弹名输入框（避免弹窗被主窗挡住 / 异常导致静默返回）。
    if (active) {
      this.appendOutbox("tree_resolve_node", { active: active.name, source: "selected" });
      return active;
    }
    var name = null;
    var promptErr = null;
    try {
      name = Services.prompt(null, "ScholarRead Assist", "要整理的节点合集名：", "");
    } catch (e) { promptErr = self._errMsg(e); }
    this.appendOutbox("tree_resolve_node", { active: null, name: name, promptError: promptErr });
    if (name === null) return null; // 用户在合集名弹窗选择了取消
    var nodeCol = this._findCollectionByName(String(name || "").trim());
    if (!nodeCol) { this._alert("未找到合集「" + name + "」。"); return null; }
    return nodeCol;
  },

  // 按规格自上而下解析已存在的树合集：祖先先于后代；合集尚未建出时 col 为 null。
  _resolveTreeCollections: async function (spec) {
    var self = this;
    var groupRoot = await this._ensureGroupRoot();
    var rootNode = spec.root;
    var rootName = rootNode.name || spec.view || "研究树";
    var out = [];
    var findChild = function (parent, name) {
      if (!parent) return null;
      var kids = parent.getChildCollections ? parent.getChildCollections(false, false) : [];
      for (var i = 0; i < kids.length; i++) { if (kids[i].name === name) return kids[i]; }
      return null;
    };
    var walk = function (parentCol, node, depth) {
      var col = findChild(parentCol, node.name || rootName);
      out.push({ col: col, node: node, depth: depth, name: node.name || rootName });
      (node.children || []).forEach(function (c) { walk(col, c, depth + 1); });
    };
    var wrapper = findChild(groupRoot, TREE_GROUP_NAME);
    walk(wrapper || groupRoot, rootNode, 0);
    return out;
  },

  // 解析树流程目标节点列表：tools=整树自上而下；collection=当前选中节点。
  _resolveTreeTargets: async function (scope, nodeCol) {
    if (scope === "collection") return [{ col: nodeCol, name: nodeCol.name }];
    var spec = this._treeSpecNormalize(this._treeSpec());
    var resolved = await this._resolveTreeCollections(spec);
    return resolved.filter(function (t) { return t.col; });
  },

  // 单篇条目任务卡片：不进串行写队列，由节点协调任务批量驱动；可单独取消。
  _makeItemTask: function (state, title) {
    var task = { id: ++this._taskSeq, state: state, kind: "tree-item", title: title,
                 status: "waiting", lines: [], ok: null, summary: "", progress: null,
                 model: this._modelFor("judge"), canceled: false, cancelRequested: false };
    state.tasks = state.tasks || [];
    state.tasks.push(task);
    this._allTasks.push(task);
    this._renderTasks(state);
    return task;
  },

  // 判定域 + 范围模式过滤（全量 / 增量 / 关键词预筛）。
  _nodeJudgePool: async function (nodeCol, excluded, treeState, task, state) {
    var self = this;
    var domain = await self._nodeDomainItems(nodeCol, excluded);
    var note = await self._collectionNote(nodeCol);
    var criteria = self._parseNodeCriteria(nodeCol, note ? self._stripNoteHtml(note.getNote()) : "");
    var mode = self._pref("treeScopeMode", "full");
    var nodeState = (treeState.nodes && treeState.nodes[nodeCol.id]) || {};
    var pool = domain.slice();
    if (mode === "incremental") {
      pool = pool.filter(function (it) { return self._isNewSince(it, nodeState.lastJudgedAt); });
      self._taskLine(state, task, "增量模式：判定域 " + domain.length + " 篇，上次判定后新增 " + pool.length + " 篇。", "info");
    } else if (mode === "keyword") {
      if (criteria.keywords.length) {
        var hit = [];
        for (var d = 0; d < domain.length; d++) {
          var txt = await self._itemSearchText(domain[d]);
          if (self._keywordsHit(txt, criteria.keywords)) hit.push(domain[d]);
        }
        pool = hit;
        self._taskLine(state, task, "关键词预筛：判定域 " + domain.length + " 篇，命中关键词 " + pool.length + " 篇。", "info");
      } else {
        self._taskLine(state, task, "节点暂无关键词，关键词预筛退化为全量判定。", "info");
      }
    } else {
      self._taskLine(state, task, "节点「" + nodeCol.name + "」全量判定域 " + domain.length + " 篇。", "info");
    }
    return { note: note, criteria: criteria, pool: pool, domainCount: domain.length };
  },

  // 单篇加入 / 移出节点合集。
  _setItemCollection: async function (col, item, inIt) {
    var cur = col.getChildItems(true, false) || [];
    if (inIt) {
      if (cur.indexOf(item.id) < 0) {
        item.addToCollection(col.id);
        await item.saveTx({ skipDateModifiedUpdate: true });
      }
    } else if (cur.indexOf(item.id) >= 0) {
      item.removeFromCollection(col.id);
      await item.saveTx({ skipDateModifiedUpdate: true });
    }
  },

  // 节点协调任务：节点内每篇文献一张卡片；首轮按批调用模型，in/out 单篇即写回；
  // 存疑条目统一留到最后，逐篇读全文兜底判定。
  _judgeNodeItems: async function (col, task, state) {
    var self = this;
    var llm = self._modelFor("judge");
    var excluded = self._excludedCollectionIds();
    var treeState = await self._treeState();
    var poolRes = await self._nodeJudgePool(col, excluded, treeState, task, state);
    var criteria = poolRes.criteria;
    var pool = poolRes.pool;
    self._taskLine(state, task, "开始判定节点「" + col.name + "」归属，候选 " + pool.length + " 条（模型：" + llm + "）。", "run");

    if (!pool.length) {
      self._taskFinish(state, task, true, "节点「" + col.name + "」无可判定条目。");
      return;
    }

    var cards = pool.map(function (it) {
      var t = (it.getField("title") || "（无标题）").slice(0, 40);
      var card = self._makeItemTask(state, "条目：" + t);
      card.item = it;
      card.decision = null;
      return card;
    });

    var batch = Math.max(1, parseInt(self._pref("judgeBatchSize", 5), 10) || 5);
    var uncertain = [];
    var added = 0, removed = 0, uncertainN = 0;

    // 首轮：按批调用模型（标题 + 提炼稿）。
    for (var s = 0; s < cards.length; s += batch) {
      if (self._cancelled || task.cancelRequested) {
        cards.forEach(function (c) { if (c.status === "waiting") self._cancelTask(c); });
        self._taskFinish(state, task, true, "已停止：未判定条目未写回。");
        return;
      }
      var chunk = cards.slice(s, s + batch);
      var lines = [];
      for (var ci = 0; ci < chunk.length; ci++) {
        var it = chunk[ci].item;
        var mat = null;
        try { mat = await self._loadMaterial(it, self._pref("maxChars", 120000)); } catch (e) { mat = null; }
        var digest = (mat && mat.digest) || "";
        chunk[ci].eligible = self._treeEligible(it);
        var block = "题名：" + (it.getField("title") || "（无标题）");
        if (digest) block += "\nAI 提炼稿：" + digest;
        lines.push((ci + 1) + ". key=" + it.key + "\n" + block);
      }
      chunk.forEach(function (c) { c.status = "running"; self._renderTasks(state); });

      var resp = null;
      try {
        self._taskProgress(state, task, Math.min(s + batch, cards.length), cards.length, "首轮判定");
        resp = await self._callLlm(llm, [
          { role: "system", content: self._prompt("promptTreeJudge", TREE_JUDGE_SYS) },
          { role: "user", content: "节点：" + col.name + "\n主题描述：" + criteria.description +
            "\n关键词：" + (criteria.keywords.join("、") || "（无）") +
            "\n\n# 候选文献\n" + lines.join("\n") }
        ], { temperature: parseFloat(self._pref("tagJudgeTemperature", "0.1")) || 0.1 });
      } catch (e) {
        chunk.forEach(function (c) {
          self._taskLine(state, c, "批次调用失败：" + self._errMsg(e), "fail");
          self._taskFinish(state, c, false, "调用失败，未写回。");
        });
        continue;
      }

      var decided = {};
      self._parseJudgeArray(resp.answer).forEach(function (r) {
        var card = null;
        chunk.forEach(function (c) { if (c.item.key === r.key) card = c; });
        if (!card) return;
        decided[card.item.key] = true;
        var decision = String(r.decision || "").toLowerCase();
        var reason = String(r.reason || "");
        if (decision === "in") {
          card.decision = "in";
          self._taskLine(state, card, "归入：" + (reason || "符合节点主题"), "run");
        } else if (decision === "out") {
          card.decision = "out";
          self._taskLine(state, card, "移出：" + (reason || "不符合节点主题"), "run");
        } else {
          card.decision = "uncertain";
          self._taskLine(state, card, "存疑：" + (reason || "材料不足，待全文兜底"), "info");
        }
      });
      // 模型未回传 key 的条目按存疑处理，避免漏判直接丢弃。
      chunk.forEach(function (c) { if (!decided[c.item.key]) c.decision = "uncertain"; });

      for (var k = 0; k < chunk.length; k++) {
        var c = chunk[k];
        if (c.canceled) continue;
        if (c.decision === "in" && !c.eligible) {
          // 口径 B 硬闸门：无 AI 提炼且无人记，不自动进树，落待定待提炼后再判。
          c.decision = "uncertain";
          self._taskLine(state, c, "缺 AI 提炼且无人记，按口径 B 待定，未自动进树", "info");
        }
        if (c.decision === "in") {
          await self._setItemCollection(col, c.item, true);
          added++;
          self._taskFinish(state, c, true, "已归入节点合集。");
        } else if (c.decision === "out") {
          await self._setItemCollection(col, c.item, false);
          removed++;
          self._taskFinish(state, c, true, "已移出节点合集。");
        } else {
          uncertain.push(c);
        }
      }
      self._renderTasks(state);
    }

    // 全文兜底：存疑条目统一放到最后，逐篇单独判定。
    if (uncertain.length && self._pref("treeFulltextUncertain", true)) {
      self._taskLine(state, task, "存疑 " + uncertain.length + " 篇，读全文逐篇二次判定…", "run");
      for (var u = 0; u < uncertain.length; u++) {
        if (self._cancelled || task.cancelRequested) {
          uncertain.slice(u).forEach(function (c) { if (c.status === "waiting") self._cancelTask(c); });
          break;
        }
        var uc = uncertain[u];
        uc.status = "running";
        self._renderTasks(state);
        var mat = null;
        try { mat = await self._loadMaterial(uc.item, self._pref("maxChars", 120000)); } catch (e) { mat = null; }
        if (mat) { mat.abstract = ""; mat.humanNotes = []; }
        var fallback = mat || { title: uc.item.getField("title") || "", abstract: "", digest: "", humanNotes: [], fulltext: "" };
        var block = self._materialBlock(fallback);
        try {
          var r2 = await self._callLlm(llm, [
            { role: "system", content: self._prompt("promptTreeJudge", TREE_JUDGE_SYS) },
            { role: "user", content: "节点：" + col.name + "\n主题描述：" + criteria.description +
              "\n关键词：" + (criteria.keywords.join("、") || "（无）") +
              "\n\n# 文献全文材料\n" + block +
              "\n\n材料已给全，必须判定 in 或 out，不要再返回 uncertain。" }
          ], { temperature: 0 });
          var decided2 = self._parseJudgeArray(r2.answer)[0];
          var dec = decided2 ? String(decided2.decision || "").toLowerCase() : "";
          if (dec === "in" && uc.eligible) {
            await self._setItemCollection(col, uc.item, true);
            added++;
            self._taskFinish(state, uc, true, "全文兜底：归入节点合集。");
          } else if (dec === "in") {
            uncertainN++;
            self._taskFinish(state, uc, false, "缺 AI 提炼且无人记，按口径 B 待定，未自动进树。");
          } else if (dec === "out") {
            await self._setItemCollection(col, uc.item, false);
            removed++;
            self._taskFinish(state, uc, true, "全文兜底：移出节点合集。");
          } else {
            uncertainN++;
            self._taskFinish(state, uc, false, "全文兜底后仍存疑，未改动归属。");
          }
        } catch (e) {
          uncertainN++;
          self._taskFinish(state, uc, false, "二次判定失败：" + self._errMsg(e));
        }
      }
    } else if (uncertain.length) {
      uncertain.forEach(function (c) { uncertainN++; self._taskFinish(state, c, false, "存疑，未改动归属。"); });
    }

    // 准入清扫：当前节点直接成员中，无 AI 提炼且无人记的不合格条目强制移出研究树（兜底，不依赖判定池覆盖）。
    var directMembers = col.getChildItems(true, false) || [];
    for (var di = 0; di < directMembers.length; di++) {
      var dit = Zotero.Items.get(directMembers[di]);
      if (!dit || typeof dit.isRegularItem !== "function" || dit.deleted) continue;
      if (self._treeEligible(dit)) continue;
      await self._setItemCollection(col, dit, false);
      removed++;
      self._taskLine(state, dit, "无提炼/人记，移出研究树节点", "info");
    }

    // 节点收尾：刷新关键词 / 综述，落盘节点状态。只统计合格成员。
    var finalMembers = self._subtreeItems(col).filter(function (it) {
      return self._treeItemOk(it) && self._treeEligible(it);
    });

    if (self._pref("treeAutoRefreshKeywords", true) && finalMembers.length) {
      try {
        criteria = await self._refreshNodeKeywords(col, criteria, finalMembers, llm, task, state);
      } catch (e) {
        self._taskLine(state, task, "节点关键词刷新失败：" + self._errMsg(e), "info");
      }
    }
    var summary = "";
    if (self._pref("treeAutoSummary", true) && finalMembers.length) {
      try {
        summary = await self._generateNodeSummary(finalMembers, criteria, llm);
      } catch (e) {
        self._taskLine(state, task, "综述生成失败，保留原综述：" + self._errMsg(e), "info");
        summary = self._existingSummaryText(poolRes.note);
      }
    } else {
      summary = self._existingSummaryText(poolRes.note);
    }
    await self._upsertCollectionNote(col, self._buildNodeNoteHtml(criteria, summary, finalMembers.length));

    treeState.nodes[col.id] = {
      lastJudgedAt: new Date().toISOString(),
      memberKeys: finalMembers.map(function (x) { return x.key; })
    };
    await self._saveTreeState(treeState);

    self._taskFinish(state, task, true, "节点「" + col.name + "」：归入 " + added +
      "，移出 " + removed + "，存疑 " + uncertainN + "，成员 " + finalMembers.length + " 篇。");
  },

  // scope="tools"：整棵树自上而下，每节点一个协调任务；节点内每篇文献一张可取消卡片。
  _runTreeJudgeNode: function (scope) {
    var self = this;
    try {
      if (!this._providerKeys().length) {
        this.appendOutbox("tree_judge_entry", { scope: scope, reason: "no-keys" });
        this._alert("请先在设置页为判定模型填写 api_key，再执行节点归属判定。");
        return;
      }
      var global = scope !== "collection";
      var nodeCol = global ? null : this._resolveTreeNode();
      if (!global && !nodeCol) {
        this.appendOutbox("tree_judge_entry", { scope: scope, reason: "no-node-collection" });
        return; // 用户在合集名弹窗选择了取消
      }
      var state = this._safeState();
      this.appendOutbox("tree_judge_entry", {
        scope: scope, global: global, node: nodeCol ? nodeCol.name : null,
        hasEls: !!(state && state.els), keys: this._providerKeys(),
        model: this._modelFor("judge")
      });

      this._resolveTreeTargets(scope, nodeCol).then(function (targets) {
        self.appendOutbox("tree_judge_targets", { count: targets.length,
          names: targets.map(function (t) { return t.name; }) });
        if (!targets.length) {
          self._alert("未找到研究树合集：请先在设置页保存树规格（会自动同步分组），或先按规则建研究树。");
          return;
        }
        targets.forEach(function (target, idx) {
          var title = global ? "判定节点「" + target.name + "」（" + (idx + 1) + "/" + targets.length + "）"
                             : "AI 判定节点归属";
          self._enqueueWrite(state, "tree", title, function (task) {
            return self._judgeNodeItems(target.col, task, state);
          }, "judge");
        });
      }).catch(function (e) {
        self.appendOutbox("tree_judge_targets", { error: self._errMsg(e), stack: (e && e.stack) || "" });
        self._alert("解析研究树失败：" + self._errMsg(e));
      });
    } catch (e) {
      this.appendOutbox("tree_judge_entry", { fatal: this._errMsg(e), stack: (e && e.stack) || "" });
      this._alert("启动节点判定失败：" + this._errMsg(e));
    }
  },

  // 生成节点综述：tools=整树逐节点独立任务；collection=当前节点。
  _runTreeSummaryNode: function (scope) {
    var self = this;
    if (!this._providerKeys().length) { this._alert("请先在设置页填写判定模型 api_key。"); return; }
    var global = scope !== "collection";
    var nodeCol = global ? null : this._resolveTreeNode();
    if (!global && !nodeCol) return;
    var state = this._safeState();

    this._resolveTreeTargets(scope, nodeCol).then(function (targets) {
      if (!targets.length) { self._alert("未找到研究树合集，未生成综述。"); return; }
      targets.forEach(function (target, idx) {
        var llm = self._modelFor("judge");
        var title = global ? "生成节点综述「" + target.name + "」（" + (idx + 1) + "/" + targets.length + "）"
                           : "生成节点综述";
        self._enqueueWrite(state, "tree", title, async function (task) {
          if (self._cancelled || task.cancelRequested) {
            self._taskFinish(state, task, false, "已取消，未执行。"); return;
          }
          var col = target.col;
          self._taskLine(state, task, "开始生成节点综述「" + col.name + "」（模型：" + llm + "）…", "run");
          var note = await self._collectionNote(col);
          var criteria = self._parseNodeCriteria(col, note ? self._stripNoteHtml(note.getNote()) : "");
          var members = self._subtreeItems(col).filter(function (it) { return self._treeItemOk(it); });
          if (!members.length) {
            self._taskFinish(state, task, true, "节点「" + col.name + "」暂无成员，跳过。"); return;
          }
          try {
            var summary = await self._generateNodeSummary(members, criteria, llm);
            await self._upsertCollectionNote(col, self._buildNodeNoteHtml(criteria, summary, members.length));
            self._taskFinish(state, task, true, "节点「" + col.name + "」综述已更新（" + members.length + " 篇）。");
          } catch (e) {
            self._taskFinish(state, task, false, "节点「" + col.name + "」综述生成失败：" + self._errMsg(e));
          }
        }, "judge");
      });
    }).catch(function (e) { self._alert("解析研究树失败：" + self._errMsg(e)); });
  },

  // 刷新节点关键词：tools=整树逐节点独立任务；collection=当前节点。
  _runTreeRefreshKeywords: function (scope) {
    var self = this;
    if (!this._providerKeys().length) { this._alert("请先在设置页填写判定模型 api_key。"); return; }
    var global = scope !== "collection";
    var nodeCol = global ? null : this._resolveTreeNode();
    if (!global && !nodeCol) return;
    var state = this._safeState();

    this._resolveTreeTargets(scope, nodeCol).then(function (targets) {
      if (!targets.length) { self._alert("未找到研究树合集，未刷新关键词。"); return; }
      targets.forEach(function (target, idx) {
        var llm = self._modelFor("judge");
        var title = global ? "刷新节点关键词「" + target.name + "」（" + (idx + 1) + "/" + targets.length + "）"
                           : "刷新节点关键词";
        self._enqueueWrite(state, "tree", title, async function (task) {
          if (self._cancelled || task.cancelRequested) {
            self._taskFinish(state, task, false, "已取消，未执行。"); return;
          }
          var col = target.col;
          self._taskLine(state, task, "开始刷新节点关键词「" + col.name + "」（模型：" + llm + "）…", "run");
          var note = await self._collectionNote(col);
          var criteria = self._parseNodeCriteria(col, note ? self._stripNoteHtml(note.getNote()) : "");
          var members = self._subtreeItems(col).filter(function (it) { return self._treeItemOk(it); });
          if (!members.length) {
            self._taskFinish(state, task, true, "节点「" + col.name + "」暂无成员，跳过。"); return;
          }
          try {
            criteria = await self._refreshNodeKeywords(col, criteria, members, llm, task, state);
            var summary = self._existingSummaryText(note);
            await self._upsertCollectionNote(col, self._buildNodeNoteHtml(criteria, summary, members.length));
            self._taskFinish(state, task, true, "节点「" + col.name + "」关键词已更新：" + criteria.keywords.join("、"));
          } catch (e) {
            self._taskFinish(state, task, false, "节点「" + col.name + "」关键词刷新失败：" + self._errMsg(e));
          }
        }, "judge");
      });
    }).catch(function (e) { self._alert("解析研究树失败：" + self._errMsg(e)); });
  },

  _initTreeEditor: function (doc, setStatus) {
    var self = this;
    var rowsBox = doc.getElementById("lb-tree-rows");
    var mdBox = doc.getElementById("lb-prefs-tree-md");
    var visualBox = doc.getElementById("lb-tree-visual");
    var mdWrap = doc.getElementById("lb-tree-md-box");
    if (!rowsBox || !mdBox) return;

    var state = { rows: [], selected: -1, mode: "visual" };
    var rowEls = [];
    var focused = null; // { idx, kind } — 记录当前焦点所在行与字段，重建后恢复

    function readSpec() {
      var raw = (self._pref("treeSpecJson", "") || "").trim();
      var spec;
      if (raw) { try { spec = JSON.parse(raw); } catch (e) { spec = {}; } }
      else spec = self._seedFor("treeSpecJson") || {};
      return spec;
    }

    // 根节点名即这棵树的名称；根节点未命名时回退“研究树”。
    function rootName() {
      var first = state.rows[0];
      return (first && String(first.name || "").trim()) || "研究树";
    }

    function load() {
      var spec = readSpec();
      var parsed = self._specToRows(spec);
      state.rows = parsed.rows; state.selected = -1;
      focused = null;
      mdBox.value = self._specToMarkdown(spec);
      render();
    }

    // 选中态只改高亮样式，绝不重建 DOM——重建会销毁正在点击/输入的输入框并丢掉焦点。
    function refreshSelection() {
      rowEls.forEach(function (el, i) {
        if (!el) return;
        el.box.style.outline = (state.selected === i) ? "2px solid #2a7" : "";
      });
    }

    function restoreFocus() {
      if (!focused) return;
      var el = rowEls[focused.idx];
      if (!el) return;
      var field = el[focused.kind];
      if (field) {
        field.focus();
        try { field.selectionStart = field.selectionEnd = field.value.length; } catch (e) {}
      }
    }

    function render() {
      rowEls = [];
      while (rowsBox.firstChild) rowsBox.removeChild(rowsBox.firstChild);
      state.rows.forEach(function (r, idx) {
        // 每节点两行：第一行 名字 + 关键词 + 操作按钮；第二行 描述全宽，避免描述被挤窄。
        var h = self._h(doc, "div");
        h.style.cssText = "display:flex;flex-direction:column;margin-top:5px;";
        var indentW = (r.level * 18) + "px";

        var line1 = self._h(doc, "div");
        line1.style.cssText = "display:flex;align-items:center;";
        var ind1 = self._h(doc, "span");
        ind1.style.display = "inline-block";
        ind1.style.width = indentW;
        line1.appendChild(ind1);

        var fields = {};
        function bindField(kind, initial, placeholder, style, line) {
          var f = self._h(doc, "input");
          f.value = initial;
          if (style) f.style.cssText = style;
          f.placeholder = placeholder;
          f.addEventListener("input", function () { r[kind] = f.value; });
          // 点击只登记选中行并刷新高亮，不触发重建，保证焦点正常落到输入框。
          f.addEventListener("click", function () {
            state.selected = idx;
            refreshSelection();
          });
          f.addEventListener("focus", function () { focused = { idx: idx, kind: kind }; });
          line.appendChild(f);
          fields[kind] = f;
          return f;
        }
        bindField("name", r.name, "节点名", "width:150px;", line1);
        bindField("keywords", r.keywords, "关键词，逗号分隔", "flex:1;margin-left:6px;", line1);

        function btn(label, fn, title) {
          var b = self._h(doc, "button");
          b.textContent = label; b.style.marginLeft = "4px"; b.title = title || "";
          b.addEventListener("click", function (e) { e.stopPropagation(); fn(); });
          return b;
        }
        line1.appendChild(btn("＋子", function () { addChild(idx); }, "在该节点下加子级"));
        line1.appendChild(btn("＋同级", function () { addSibling(idx); }, "在其后加同级"));
        line1.appendChild(btn("←", function () { outdent(idx); }, "减少缩进"));
        line1.appendChild(btn("→", function () { indent(idx); }, "增加缩进"));
        line1.appendChild(btn("↑", function () { move(idx, -1); }, "上移"));
        line1.appendChild(btn("↓", function () { move(idx, 1); }, "下移"));
        line1.appendChild(btn("✕", function () { remove(idx); }, "删除节点"));

        var line2 = self._h(doc, "div");
        line2.style.cssText = "display:flex;align-items:center;margin-top:3px;";
        var ind2 = self._h(doc, "span");
        ind2.style.display = "inline-block";
        ind2.style.width = indentW;
        line2.appendChild(ind2);
        bindField("description", r.description, "描述（写进节点笔记，供 AI 判定参考）", "flex:1;margin-left:6px;", line2);

        h.appendChild(line1);
        h.appendChild(line2);

        rowEls.push({ box: h, name: fields.name, description: fields.description, keywords: fields.keywords });
        rowsBox.appendChild(h); // 关键：把行容器挂到列表容器上，否则整栏不渲染
      });
      refreshSelection();
      restoreFocus();
    }

    function addChild(idx) {
      var lv = state.rows[idx] ? state.rows[idx].level : 0;
      state.rows.splice(idx + 1, 0, { level: lv + 1, name: "", description: "", keywords: "" });
      state.selected = idx + 1;
      focused = { idx: idx + 1, kind: "name" };
      render();
    }
    function addSibling(idx) {
      var lv = state.rows[idx] ? state.rows[idx].level : 0;
      state.rows.splice(idx + 1, 0, { level: lv, name: "", description: "", keywords: "" });
      state.selected = idx + 1;
      focused = { idx: idx + 1, kind: "name" };
      render();
    }
    function remove(idx) {
      state.rows.splice(idx, 1);
      state.selected = -1;
      focused = null;
      render();
    }
    function move(idx, dir) {
      var j = idx + dir; if (j < 0 || j >= state.rows.length) return;
      var t = state.rows[idx]; state.rows[idx] = state.rows[j]; state.rows[j] = t;
      state.selected = j;
      if (focused && focused.idx === idx) focused = { idx: j, kind: focused.kind };
      render();
    }
    function indent(idx) {
      var max = idx > 0 ? state.rows[idx - 1].level + 1 : 0;
      if (state.rows[idx].level < max) { state.rows[idx].level++; render(); }
    }
    function outdent(idx) {
      if (state.rows[idx].level > 0) { state.rows[idx].level--; render(); }
    }

    function setMode(m) {
      state.mode = m;
      if (visualBox) visualBox.hidden = m !== "visual";
      if (mdWrap) mdWrap.hidden = m !== "md";
    }

    function save() {
      try {
        // 当前在 Markdown 大纲模式时，先把大纲解析回行编辑器，保证两种模式互相覆盖、以最后保存为准。
        if (state.mode === "md") {
          var parsed = self._markdownToSpec(mdBox.value);
          var p = self._specToRows(parsed);
          state.rows = p.rows; state.selected = -1; focused = null;
        }
        state.rows.forEach(function (r, i) {
          if (!String(r.name || "").trim()) throw new Error("第 " + (i + 1) + " 行缺少节点名");
        });
        var spec = self._rowsToSpec(rootName(), state.rows);
        self._setPref("treeSpecJson", JSON.stringify(spec, null, 2));
        mdBox.value = self._specToMarkdown(spec);
        var bg = self._bgState();
        self._enqueueWrite(bg, "tree", "同步研究树分组", async function (task) {
          try {
            var r = await self._syncTreeCollections(spec, task, bg);
            self._taskLine(bg, task, "分组同步完成：保留 " + r.expected + " 个节点合集，移除 " + r.removed + " 个规格外合集。", "info");
            self._taskFinish(bg, task, true, "研究树分组已按规格同步。");
          } catch (e) {
            self._taskFinish(bg, task, false, "分组同步失败：" + self._errMsg(e));
          }
        });
        setStatus("树规格已保存，分组正在后台同步…", true);
      } catch (e) { setStatus("保存失败：" + self._errMsg(e), false); }
    }

    function parseMd() {
      try {
        var spec = self._markdownToSpec(mdBox.value);
        var p = self._specToRows(spec);
        state.rows = p.rows; state.selected = -1;
        focused = null;
        setMode("visual"); render();
        setStatus("大纲已解析到可视化", true);
      } catch (e) { setStatus("解析失败：" + self._errMsg(e), false); }
    }
    function formatMd() {
      mdBox.value = self._specToMarkdown(self._rowsToSpec(rootName(), state.rows));
    }

    if (!doc.__lbTreeWired) {
      doc.__lbTreeWired = true;
      var bind = function (id, fn) { var b = doc.getElementById(id); if (b) b.addEventListener("click", fn); };
      bind("lb-tree-mode-md", function () { setMode("md"); });
      bind("lb-tree-mode-visual", function () { setMode("visual"); });
      bind("lb-tree-add-root", function () {
        state.rows.push({ level: 0, name: "", description: "", keywords: "" });
        state.selected = state.rows.length - 1;
        focused = { idx: state.rows.length - 1, kind: "name" };
        render();
      });
      bind("lb-tree-add-child", function () {
        if (state.selected >= 0) addChild(state.selected);
        else {
          state.rows.push({ level: 0, name: "", description: "", keywords: "" });
          state.selected = state.rows.length - 1;
          focused = { idx: state.rows.length - 1, kind: "name" };
          render();
        }
      });
      bind("lb-tree-md-parse", parseMd);
      bind("lb-tree-md-format", formatMd);
      bind("lb-prefs-tree-reload", load);
      bind("lb-prefs-tree-save", save);
    }
    doc.__lbTreeLoad = load;
    load();
  },

  // ---------------- 库级检索 ----------------

  _searchLibrary: async function (term, col) {
    var self = this;
    async function run(cond) {
      var s = new Zotero.Search();
      s.libraryID = Zotero.Libraries.userLibraryID;
      s.addCondition("noChildren", "true", "");
      if (col) s.addCondition("collection", "is", col.key);
      s.addCondition(cond, "contains", term);
      return await s.search();
    }
    var ids = [], seen = {};
    var conds = ["quicksearch-everything", "title", "abstractNote"];
    for (var c = 0; c < conds.length; c++) {
      var found;
      try { found = await run(conds[c]); } catch (e) { continue; }
      (found || []).forEach(function (id) { if (!seen[id]) { seen[id] = true; ids.push(id); } });
      if (ids.length) break;
    }
    return ids;
  },

  _gatherLibraryEvidence: async function (question, limit) {
    var terms = String(question || "").split(/[\s,，。？?；;、:：！!]+/).filter(function (t) { return t.length >= 2; });
    if (!terms.length) terms = [String(question || "").trim()];

    var col = this._activeCollection();
    var ctx = col ? "已限定分组「" + col.name + "」成员。" : "未限定分组：全库扁平检索（证据面较宽，噪声可能更高）。";

    var seen = {}, rows = [];
    for (var i = 0; i < terms.length; i++) {
      if (rows.length >= limit) break;
      var ids = await this._searchLibrary(terms[i], col);
      for (var j = 0; j < ids.length && rows.length < limit; j++) {
        if (seen[ids[j]]) continue;
        seen[ids[j]] = true;
        var it = Zotero.Items.get(ids[j]);
        if (!it || !it.isRegularItem()) continue;
      if (it.deleted) continue;
        var abs = it.getField("abstractNote") || "";
        var ft = "";
        var attIds = it.getAttachments(false) || [];
        for (var a = 0; a < attIds.length; a++) {
          var t = await this._attachmentFullText(Zotero.Items.get(attIds[a]));
          if (t && t.trim()) { ft = t.trim(); break; }
        }
        var snippet = abs.trim() || ft.slice(0, 500);
        rows.push({ key: it.key, title: it.getField("title") || "",
                    section: abs.trim() ? "摘要" : "全文",
                    snippet: snippet, query_term: terms[i] });
      }
    }
    return { ctx: ctx, rows: rows };
  },

  _bundleLibrary: function (question, ctx, rows) {
    var parts = [
      "# 全库讨论证据包",
      "生成时间：" + new Date().toLocaleString(),
      "问题：" + question,
      "范围：" + ctx,
      "",
      "## 证据（每条须在回答中按 [key § section] 引用）"
    ];
    if (!rows.length) {
      parts.push("（未检到相关证据。此时应如实说未检到，不得凭一般知识编造出处。）");
    }
    rows.forEach(function (r, i) {
      parts.push("### [" + (i + 1) + "] [" + r.key + " § " + r.section + "]（命中词：" + r.query_term + "）");
      parts.push(r.snippet || "");
      parts.push("");
    });
    parts = parts.concat([
      "## 给回答 AI 的要求",
      "1. 只依据上面证据回答；证据不足处写「库中未检到明确依据」。",
      "2. 关键论断逐条标注来源 [key § section]。",
      "3. 区分证据直接支持的结论与你的推断；推断明确写「推断」。",
      "4. 若证据互相矛盾，并列呈现而非择一。"
    ]);
    return parts.join("\n");
  },

  
  // ---------------- 百科模式：外部公开源检索 ----------------

  // OpenAlex 摘要倒排索引还原为纯文本
  _abstractFromInverted: function (inv) {
    if (!inv || typeof inv !== "object") return "";
    var positions = [];
    Object.keys(inv).forEach(function (word) {
      (inv[word] || []).forEach(function (pos) { positions.push([pos, word]); });
    });
    positions.sort(function (a, b) { return a[0] - b[0]; });
    return positions.map(function (p) { return p[1]; }).join(" ").replace(/\s+/g, " ").trim();
  },

  _webGet: async function (url) {
    var resp = await Zotero.HTTP.request("GET", url, {
      method: "GET", timeout: 20000,
      headers: { "User-Agent": "ScholarReadAssist/1.0 (mailto:local@example.com)" }
    });
    if (resp && resp.status && !(resp.status >= 200 && resp.status < 300)) {
      throw new Error("HTTP " + resp.status);
    }
    return resp.responseText || "";
  },

  _gatherWebEvidence: async function (term, limit) {
    // 预留：搜索 API（wikiSearchApiUrl / wikiSearchApiKey）。首版仅直抓公开学术源；
    // 后续接入商用搜索 API 时，可在此优先调用 API 并把结果并入 rows。
    var self = this;
    var q = String(term || "").trim();
    var rows = [];
    var seen = {};
    var cap = Math.max(1, Number(limit) || 5);

    function add(source, title, year, snippet, url, doi) {
      title = String(title || "").trim();
      if (!title) return;
      var key = (doi || title).toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      snippet = String(snippet || "").replace(/\s+/g, " ").trim().slice(0, 600);
      rows.push({ key: "W" + (rows.length + 1), section: source, title: title,
                  year: year || "", snippet: snippet, url: url || "", doi: doi || "" });
    }

    // OpenAlex（学术元数据 + 可还原摘要）
    try {
      var oaUrl = "https://api.openalex.org/works?search=" + encodeURIComponent(q) +
        "&per-page=" + cap + "&select=title,publication_year,doi,abstract_inverted_index,primary_location";
      var oa = JSON.parse(await self._webGet(oaUrl));
      (oa.results || []).forEach(function (w) {
        var loc = w.primary_location && w.primary_location.source;
        var url = w.doi || (loc && loc.landing_page_url) || "";
        add("OpenAlex", w.title || "", w.publication_year || "",
          self._abstractFromInverted(w.abstract_inverted_index), url, w.doi || "");
      });
    } catch (e) { self._diag("wiki-openalex-failed", { error: String(e) }); }

    // Crossref（题录 + 少量摘要）
    try {
      var crUrl = "https://api.crossref.org/works?query.bibliographic=" + encodeURIComponent(q) +
        "&rows=" + cap + "&select=title,DOI,published,container-title,abstract";
      var cr = JSON.parse(await self._webGet(crUrl));
      (cr.message && cr.message.items || []).forEach(function (w) {
        var title = Array.isArray(w.title) ? w.title[0] : (w.title || "");
        var year = w.published && w.published["date-parts"] && w.published["date-parts"][0]
          ? w.published["date-parts"][0][0] : "";
        var abs = String(w.abstract || "").replace(/<[^>]+>/g, " ");
        var url = w.DOI ? ("https://doi.org/" + w.DOI) : "";
        add("Crossref", title, year, abs, url, w.DOI || "");
      });
    } catch (e) { self._diag("wiki-crossref-failed", { error: String(e) }); }

    return { rows: rows.slice(0, cap) };
  },

  _bundleWiki: function (term, rows) {
    var parts = [
      "# 百科介绍证据包",
      "生成时间：" + new Date().toLocaleString(),
      "词条 / 问题：" + term,
      "",
      "## 外部检索资料（引用时按 [W编号 § 来源] 标注）"
    ];
    if (!rows.length) {
      parts.push("（未检到相关外部文献。此时可凭通识撰写概念介绍，但须明确标注未获外部文献佐证，不得杜撰出处、数据或结论。）");
    }
    rows.forEach(function (r) {
      parts.push("### [" + r.key + " § " + r.section + (r.year ? " · " + r.year : "") + "] " + r.title);
      if (r.url) parts.push("链接：" + r.url);
      parts.push(r.snippet || "（该条目无摘要）");
      parts.push("");
    });
    parts = parts.concat([
      "## 给撰写 AI 的要求",
      "1. 先综合上面的外部资料，再补充通识解释；事实性论断优先以资料为准。",
      "2. 引用资料处标注 [W编号 § 来源]；资料未覆盖的内容属通识说明，不要伪装成文献结论。",
      "3. 区分已被文献支持的结论与推断；资料互相矛盾时并陈。",
      "4. 未检到资料时，按证据包首条提示处理。"
    ]);
    return parts.join("\n");
  },

// ---------------- 对话发送 ----------------

  _send: async function (state) {
    if (!state.els) return;
    if (state.sending) return;
    var question = (state.els.input.value || "").trim();
    if (!question) return;

    if (this._cancelled) return;

    if (state.mode === "paper" && !state.key) {
      state.history.push({ role: "assistant", content: "请先在库中选中一篇文献，再用单篇模式提问。" });
      this._render(state);
      return;
    }

    var llm = this._modelFor(state.mode);
    var prior = state.history.slice(0);
    var limit = this._pref("historyLimit", 20);
    if (prior.length > limit) prior = prior.slice(prior.length - limit);
    var history = prior.map(function (h) { return { role: h.role, content: h.content }; });

    state.history.push({ role: "user", content: question });
    this._logHistory({ event: "msg", convId: state.convId, mode: state.mode, key: state.key,
                       role: "user", content: question, at: new Date().toISOString() });
    state.els.input.value = "";
    state.els.input.style.height = "auto";

    var pending = { role: "assistant", content: "思考中…" };
    state.history.push(pending);
    state.sending = true;
    this._render(state);
    state.els.send.disabled = true;

    var self = this;
    var messages, evidence = null;
    var wikiMax = 0;

    try {
      if (state.mode === "paper") {
        var item = await this._itemByKey(state.key);
        if (!item || item.deleted) throw new Error("条目已在回收站，无法提问。");
        var material = await this._loadMaterial(item, this._pref("maxChars", 120000));
        messages = [{ role: "system", content: this._prompt("promptPaper", PAPER_SYSTEM_PROMPT) },
                    { role: "user", content: this._materialBlock(material) }]
          .concat(history);
        messages.push({ role: "user", content: question });
      } else if (state.mode === "library") {
        var gathered = await this._gatherLibraryEvidence(question, this._pref("libraryLimit", 8));
        evidence = gathered.rows;
        var bundle = this._bundleLibrary(question, gathered.ctx, gathered.rows);
        messages = [{ role: "system", content: this._prompt("promptLib", LIB_SYSTEM_PROMPT) }].concat(history);
        messages.push({ role: "user", content: "问题：" + question + "\n\n证据包：\n" + bundle });
      } else if (state.mode === "wiki") {
        var wgathered = await this._gatherWebEvidence(question, this._pref("wikiEvidenceLimit", 5));
        evidence = wgathered.rows;
        var wbundle = this._bundleWiki(question, wgathered.rows);
        wikiMax = this._pref("wikiMaxChars", 3000);
        messages = [{ role: "system", content: this._prompt("promptWiki", WIKI_SYSTEM_PROMPT) }].concat(history);
        messages.push({ role: "user", content: "问题：" + question + "\n\n证据包：\n" + wbundle +
          "\n\n# 篇幅约束\n百科讲解正文不超过 " + wikiMax + " 字。" });
      } else {
        messages = [{ role: "system", content: this._prompt("promptFree", FREE_SYSTEM_PROMPT) }].concat(history);
        messages.push({ role: "user", content: question });
      }

      var res = await this._callLlm(llm, messages, { temperature: parseFloat(this._pref("chatTemperature", "0.2")) || 0.2 });
      if (wikiMax && res.answer && res.answer.length > wikiMax) res.answer = res.answer.slice(0, wikiMax);
      pending.content = res.answer;
      pending.reasoning = res.reasoning || null;
      state.lastEvidence = evidence;
      this._logHistory({ event: "msg", convId: state.convId, mode: state.mode, key: state.key,
                         role: "assistant", content: pending.content, at: new Date().toISOString() });
    } catch (e) {
      pending.content = "（云端模型调用失败）" + this._errMsg(e);
      pending.reasoning = null;
      state.lastEvidence = null;
      this._diag("send-failed", { error: String(e) });
    } finally {
      state.sending = false;
      if (state.els) state.els.send.disabled = false;
      this._render(state);
    }
  },

  // 复制纯文本到系统剪贴板；成功返回 true。
  _copyText: function (text) {
    try {
      var str = String(text || "");
      // 插件沙箱未注入 Components；复用平台剪贴板封装。
      if (Zotero.Utilities && Zotero.Utilities.Internal &&
        Zotero.Utilities.Internal.copyTextToClipboard) {
        Zotero.Utilities.Internal.copyTextToClipboard(str);
        return true;
      }
      return false;
    } catch (e) {
      this._diag("clipboard-failed", { error: String(e) });
      return false;
    }
  },

  // 把单篇对话的一条问答保存为条目子笔记（新建，不覆盖已有笔记）。
  _saveChatNote: function (state, idx) {
    var self = this;
    if (state.mode !== "paper" && state.mode !== "wiki") {
      this._pushBubble(state, "仅单篇 / 百科模式下可把对话答复存为笔记。");
      return;
    }
    if (state.mode === "paper" && !state.key) {
      this._pushBubble(state, "请先在库中选中一篇文献，再保存为条目笔记。");
      return;
    }
    var m = state.history[idx];
    if (!m || m.role !== "assistant" || !m.content || !m.content.trim()) return;
    var question = "";
    for (var i = idx - 1; i >= 0; i--) {
      if (state.history[i].role === "user") { question = state.history[i].content; break; }
    }
    this._enqueueWrite(state, "chatnote", "保存对话为笔记", async function (task) {
      var parentItem = null;
      var sourceNote = null;
      var standalone = state.mode === "wiki";
      if (state.mode === "paper") {
        var anchor = await self._itemByKey(state.key);
        if (!anchor || anchor.deleted) { self._taskFinish(state, task, false, "条目已在回收站，无法保存笔记。"); return; }
        if (state.isNote) {
          // 子笔记对话：答复存到父条目下；顶层独立笔记没有父条目，则存为独立笔记。
          sourceNote = anchor;
          if (anchor.parentID) {
            var cand = Zotero.Items.get(anchor.parentID);
            if (cand && !(typeof cand.isNote === "function" && cand.isNote()) && !cand.deleted) parentItem = cand;
          }
        } else {
          parentItem = anchor;
        }
        standalone = !parentItem;
      }

      var chatModeLabel = { paper: "条目问答", wiki: "百科", note: "子笔记" }[state.mode] || state.mode;
      self._taskLine(state, task, "保存对话为笔记（模式：" + chatModeLabel + "）…", "info");
      self._taskLine(state, task, "写入对话答复笔记中…", "run");
      try {
        var note = new Zotero.Item("note");
        var titleHtml;
        if (parentItem) {
          note.parentID = parentItem.id;
          titleHtml = "对话问答 · " + self._escHtml(parentItem.getField("title") || "（无标题）");
        } else if (state.mode === "wiki") {
          titleHtml = "百科 · " + self._escHtml((question || "百科条目").slice(0, 80));
        } else {
          var srcTitle = sourceNote ? self._noteTitle(sourceNote) : "";
          titleHtml = "对话问答 · " + self._escHtml((question || srcTitle || "对话").slice(0, 80));
        }
        var showQuestion = (state.mode === "paper") && question;
        var bodyHtml = "<h3>" + titleHtml + "</h3>" +
          (showQuestion ? "<p><b>问：</b>" + self._escHtml(question) + "</p>" : "") +
          "<p><b>答：</b></p>" + self._mdToHtml(m.content) +
          '<p style="color:#888;font-size:11px">模型：' + self._escHtml(self._modelFor(state.mode)) +
          " · " + new Date().toLocaleString() + "</p>";
        note.setNote(bodyHtml);
        await note.saveTx({ skipSelect: true });
        if (parentItem) self.appendOutbox("chat_note", [parentItem.key]);
        self._taskFinish(state, task, true, parentItem
          ? "已把对话答复保存为条目 " + parentItem.key + " 的子笔记。"
          : "已保存为独立笔记。");
      } catch (e) {
        self._taskFinish(state, task, false, "写回笔记失败：" + self._errMsg(e));
        self._diag("chat-note-write-failed", { error: String(e) });
      }
    }, state.mode);
  },

  // ---------------- 首启说明（写入插件数据目录，不占用文献库） ----------------

  _ensureReadme: async function () {
    if (this._pref("readmeVersion", "") === this.version) return;
    try {
      var dir = this._dataDir("");
      if (!dir) return;
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      var file = __LB_joinPath(dir, "README.md");
      await IOUtils.writeUTF8(file, this._readmeMarkdown());
      this._setPref("readmeVersion", this.version);
      this.appendOutbox("readme_written", []);
    } catch (e) {
      this._diag("readme-failed", { error: String(e) });
    }
  },

  _readmeMarkdown: function () {
    var lines = [
      "# ScholarRead Assist · 插件说明",
      "",
      "本插件自包含运行：不需要安装 Python 或启动本地后端；对话、提炼、翻译、打标直连云端 OpenAI 兼容模型，条目读写走 Zotero 内置接口。",
      "",
      "## 安装后第一步：填写模型密钥",
      "- 在 Zotero 设置（偏好）面板中找到本插件，即可打开插件设置页。",
      "- 内置默认仅 deepseek（model: deepseek-chat）；在设置页「模型注册表」里为它填入你自己的 API Key，保存后即可使用。",
      "- 如需其他模型，在注册表 JSON 中追加一个 OpenAI 兼容端点（base_url / model / api_key 等）；只有填了 Key 的模型才会出现在下拉菜单。",
      "",
      "## 面板（条目详情侧栏 ScholarRead Assist）",
      "- 闲聊：不附文献材料，模型按自身知识回答。",
      "- 单篇：基于本篇摘要、提炼稿与完整全文作答。",
      "- 库级：检索全库（或当前分组）相关条目，带 [key § 出处] 回答。",
      "",
      "## 单条目动作（右键菜单或面板动作栏）",
      "- 获取 AI 提炼：生成提炼稿，作为子笔记挂到该条目（覆盖旧提炼稿）。",
      "- 翻译标题/摘要：云端翻译后直接写回 extra 的 titleTranslation / abstractTranslation（规则性写回，不再弹窗确认）；标题或摘要中文占比超过 50% 的条目视为中文，自动跳过、不进「未翻译」分组。",
      "- 关键词打标：按设置页策略提取（规则优先 / 仅规则 / 仅模型），追加为 tag 并打 _keyword_done / _keyword_none 标记（规则性写回，不再弹窗确认）。",
      "",
      "## 界面分区与任务进度",
      "- 面板上下两区：上方「ScholarRead Assist · AI 对话区」用于闲聊 / 单篇 / 库级问答；下方「ScholarRead Assist · 进度区」展示提炼、翻译、打标等写任务的进度与结果。",
      "- 对话与写任务并行；提炼 / 翻译 / 打标在进度区内串行执行，排队中的任务显示「等待中」，已完成 / 失败的任务记录保留在进度区。",
      "- 每个场景（闲聊 / 单篇 / 库级 / 提炼 / 翻译 / 打标）可在设置页单独选择模型；未单独选择的场景回退到兜底模型。",
      "",
      "## 全局入口与批量操作",
      "- 「工具」菜单：批量打标、标签合并与四类分组默认作用于全库。",
      "- 在某个分组上右键：批量打标、标签合并、四类分组与期刊分组只作用于当前分组；开始确认与结束汇总都会标明本次范围。",
      "- 每次整理分组都会双向对账：符合条件的保留或加入，已不符合条件或不在本次范围内的条目自动从该集合剔除。",
      "- 四类分组挂在左侧「ScholarRead Assist」根分组下作为子节点；旧版平铺集合首次整理时自动迁入并更名。",
      "- 按期刊分组：范围内某期刊文章数达到设置页门槛（默认 10 篇）即在根分组下按期刊建子分组；不再达标的旧期刊组会在下次整理时清理删除，组内不符合的条目同步剔除。",
      "- 标签合并：收集范围内现有标签，先按持久同义规则表归并，剩余标签交模型归并同义 / 大小写 / 单复数写法，预览确认后批量改名去重；本次模型新归并的组可询问后写入规则表。",
      "- 期刊订阅导入：按设置页期刊源表抓取 RSS / arXiv / Crossref，依据研究方向画像逐条判定，推荐条目直接新建为期刊条目并打「期刊订阅」标签；已判定来源记入本地状态，瞬态失败下次重试。",
      "- 研究主题树：按树规格的根关键词在全库圈定根节点，逐层把条目同步到维度 / 子节点集合；对选中节点用模型判定归属（归入 / 移出 / 存疑），判定结果直接双向对账写回归属，并生成节点综述写回节点笔记。",
      "- 批量打标会跳过已带 _keyword_done / _keyword_none 标记的条目；开始前确认范围与待处理数量，结束后汇总成功 / 失败数，失败条目可在本地日志回溯。",
      "- 可在设置页调整：关键词策略与上限、提炼稿字数、对话温度、批量间隔、思考过程是否默认展开、合并后标签是否小写、期刊分组门槛、各动作温度与判定批次、请求超时、各场景提示词等；翻译固定为简体中文。",
      "",
      "## 其他 Zotero 插件推荐",
      "- Better BibTeX：稳定引用键，BibTeX / 引用导出。",
      "- Better Notes for Zotero：文献笔记、知识卡片与双链管理。",
      "- Translate for Zotero / Zotero PDF2zh：PDF 标题、摘要与全文翻译。",
      "- Zotero OCR：识别扫描版 PDF 的文字。",
      "- Zotero 插件市场：在 Zotero 内浏览、安装与更新插件。",
      "- zotxt：与 Markdown / Obsidian 等工具联动导出条目。",
      "- Green Frog：从 easyScholar 更新期刊信息。",
      "- Sci-PDF：自动抓取文献 PDF。",
      "- 以上为其他常用 Zotero 插件，按需在插件市场安装；本插件不依赖它们运行。",
      "",
      "## 注意",
      "- 条目缺全文时，先在 Zotero 打开其 PDF 让其建立全文索引，再做提炼或单篇问答。",
      "- API Key 只保存在本机 Zotero 偏好中，不会随插件包分发。",
      "- 插件本地数据（历史、日志、临时文件）默认放在 Zotero 配置目录下的 scholarread-assist 子文件夹；可在设置页 dataDir 自定义。",
      "",
      "## 附：我对 AI 辅助科研文献阅读的一些思考",
      "",
      "## 一、能程序化的事，交给程序",
      "AI 把编程的门槛压得很低，凡是能由程序实现的事，几乎都变得触手可及，本插件就是一个例子。文献的导入、归类与管理，本来就属于程序擅长处理的环节；把这些环节交给程序，文献库自然能保持得井井有条。",
      "",
      "## 二、思路比步骤更重要",
      "AI 时代，能力由 AI 承担，个人具体技能的分量在下降，判断与思路的分量在上升。落到读论文这件事上：文章里方法和步骤的比重进一步降低，而“能做什么、要做什么”这类方向性判断的比重在提高。因此，让 AI 把思路层面的内容先提炼出来，再由人来阅读和判断，就显得很有必要。与此同时，AI 拉高了科研效率，论文与期刊数量很可能继续增长，迫使我们以更高的效率获取信息；多层总结正是为这一点设计的：先由 AI 总结单篇，再按主题分组，最后对分组再次总结。",
      "",
      "## 三、文献库既用来读，也用来查",
      "文献库不只是用来读的，也是用来用的。人难免会遗忘，检索因此是刚需。标签和分组，归根到底都是为了把文献管理得更便于查找：例如分别建立“仿真”和“SH 波”两个树分组，再用 Zotero 高级检索取两者的交集，就能筛出交叉领域的内容；叠加 AI 提炼稿与自己的手写笔记，等于为日后的检索进一步铺好了路。",
      "",
      "## 四、让 AI 依托你的文献库工作",
      "AI 会极大地推动科研，我们自然希望它在工作时更懂自己的研究方向。但指望通用大模型仅凭公开训练就掌握这些专业知识并不现实，让它依托自己的文献库才是可行的路径。文献库体量庞大、表述又相对自由，因此借助标签、树分组，再配合常规的数据库检索方式，才更有可能把 AI 的查询代价压得更低、效率提得更高，让它真正依托这套文献库开展工作。",
      "",
      "## 五、结语",
      "这套插件，凝聚了我对 AI 辅助科研文献阅读的全部理解与体会，希望它对您也能有所帮助。"
    ];
    return lines.join("\n");
  },

  _escHtml: function (s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  },

  _mdToHtml: function (md) {
    var self = this;
    var esc = function (s) { return self._escHtml(s); };
    var lines = String(md || "").split(/\r?\n/);
    var html = [];
    var inList = false;
    function closeList() { if (inList) { html.push("</ul>"); inList = false; } }
    lines.forEach(function (ln) {
      var s = ln.trim();
      if (!s) { closeList(); return; }
      if (/^#\s+/.test(s)) { closeList(); html.push("<h3>" + esc(s.replace(/^#\s+/, "")) + "</h3>"); }
      else if (/^##\s+/.test(s)) { closeList(); html.push("<h4>" + esc(s.replace(/^##\s+/, "")) + "</h4>"); }
      else if (/^>\s?/.test(s)) { closeList(); html.push("<blockquote>" + esc(s.replace(/^>\s?/, "")) + "</blockquote>"); }
      else if (/^-\s+/.test(s)) {
        if (!inList) { html.push("<ul>"); inList = true; }
        html.push("<li>" + esc(s.replace(/^-\s+/, "")) + "</li>");
      } else { closeList(); html.push("<p>" + esc(s) + "</p>"); }
    });
    closeList();
    return html.join("");
  },

  // ---------------- 首选项页接线 ----------------

  _onPrefsLoad: function (win) {
    var self = this;
    var doc = win && win.document;
    if (!doc) return;
    try {
      if (doc.l10n && typeof doc.l10n.addResourceIds === "function") {
        doc.l10n.addResourceIds(["lit-pipeline.ftl"]);
      }
    } catch (e) {}

    var jsonBox = doc.getElementById("lb-prefs-providers-json");
    var status = doc.getElementById("lb-prefs-status");

    var selects = [
      ["lb-prefs-defaultLlm", "defaultLlm"],
      ["lb-prefs-chatLlm", "chatLlm"],
      ["lb-prefs-paperLlm", "paperLlm"],
      ["lb-prefs-libraryLlm", "libraryLlm"],
      ["lb-prefs-digestLlm", "digestLlm"],
      ["lb-prefs-translateLlm", "translateLlm"],
      ["lb-prefs-tagLlm", "tagLlm"],
      ["lb-prefs-watchLlm", "watchLlm"],
      ["lb-prefs-judgeLlm", "judgeLlm"],
      ["lb-prefs-wikiLlm", "wikiLlm"]
    ];

    function setStatus(msg, ok) {
      if (!status) return;
      status.textContent = msg;
      status.style.color = ok ? "#2a7" : "#c33";
    }

    function refreshSelects() {
      var keys = self._providerKeys();
      selects.forEach(function (pair) {
        var sel = doc.getElementById(pair[0]);
        self._fillModelMenuList(sel, self._pref(pair[1], ""), keys);
      });
    }

    function summarize() {
      var keys = self._providerKeys();
      var cur = self._pref("defaultLlm", self.defaultLlm);
      if (!keys.length) {
        setStatus("暂无可用模型：请在下方注册表填好 base_url / model / api_key（不能是占位文字）后保存。", false);
      } else if (cur && keys.indexOf(cur) < 0) {
        setStatus("兜底模型「" + cur + "」当前不可用；可用：" + keys.join("、"), false);
      } else {
        setStatus("可用模型 " + keys.length + " 个；各场景可分别选择，未单独选择的场景回退到兜底模型。", true);
      }
    }

    function loadJson() {
      var raw = (self._pref("providersJson", "") || "").trim();
      if (jsonBox) jsonBox.value = raw || self._defaultRegistryJson();
    }

    function bindConfigBox(boxId, reloadId, saveId, prefKey, isJson, validator) {
      var box = doc.getElementById(boxId);
      if (!box) return;
      function load() {
        var raw = (self._pref(prefKey, "") || "").trim();
        if (isJson) {
          if (raw) { box.value = raw; return; }
          var seed = self._seedFor(prefKey);
          box.value = seed ? JSON.stringify(seed, null, 2) : "{}";
        } else {
          box.value = raw;
        }
      }
      if (!doc.__lbPrefsWired) {
        var reload = doc.getElementById(reloadId);
        var save = doc.getElementById(saveId);
        if (reload) reload.addEventListener("click", function () { load(); setStatus("已重新载入", true); });
        if (save) save.addEventListener("click", function () {
          var text = box.value || "";
          try {
            if (isJson) {
              var d = JSON.parse(text);
              if (validator) validator(d);
              self._setPref(prefKey, JSON.stringify(d, null, 2));
            } else {
              self._setPref(prefKey, text);
            }
            setStatus("已保存 " + prefKey, true);
          } catch (e) {
            setStatus("保存失败：" + self._errMsg(e), false);
          }
        });
      }
      load();
    }

    if (!doc.__lbPrefsWired) {
      doc.__lbPrefsWired = true;
      selects.forEach(function (pair) {
        var sel = doc.getElementById(pair[0]);
        if (sel) sel.addEventListener("command", function () {
          self._setPref(pair[1], sel.value || "");
          self._refreshPanelProviders();
          summarize();
        });
      });
      var prefInputs = [
        ["lb-prefs-chatTemperature", "chatTemperature"],
        ["lb-prefs-historyLimit", "historyLimit"],
        ["lb-prefs-libraryLimit", "libraryLimit"],
        ["lb-prefs-rounds", "rounds"],
        ["lb-prefs-maxChars", "maxChars"],
        ["lb-prefs-keywordMax", "keywordMax"],
        ["lb-prefs-digestMaxChars", "digestMaxChars"],
        ["lb-prefs-batchDelay", "batchDelay"],
        ["lb-prefs-journalMinCount", "journalMinCount"],
        ["lb-prefs-dataDir", "dataDir"],
        ["lb-prefs-chunkMaxChars", "chunkMaxChars"],
        ["lb-prefs-chunkMinChars", "chunkMinChars"],
        ["lb-prefs-cnRatioThreshold", "cnRatioThreshold"],
        ["lb-prefs-digestTemperature", "digestTemperature"],
        ["lb-prefs-translateTemperature", "translateTemperature"],
        ["lb-prefs-tagJudgeTemperature", "tagJudgeTemperature"],
        ["lb-prefs-summaryTemperature", "summaryTemperature"],
        ["lb-prefs-judgeBatchSize", "judgeBatchSize"],
        ["lb-prefs-summaryMaxChars", "summaryMaxChars"],
        ["lb-prefs-wikiMaxChars", "wikiMaxChars"],
        ["lb-prefs-keywordBodyChars", "keywordBodyChars"],
        ["lb-prefs-treeExcludeCollections", "treeExcludeCollections"],
        ["lb-prefs-requestTimeoutSec", "requestTimeoutSec"],
        ["lb-prefs-watchRecentDays", "watchRecentDays"],
        ["lb-prefs-watchRecentMaxPerFeed", "watchRecentMaxPerFeed"],
        ["lb-prefs-watchBackfillYears", "watchBackfillYears"],
        ["lb-prefs-watchBackfillMaxPerFeed", "watchBackfillMaxPerFeed"],
        ["lb-prefs-watchArxivMax", "watchArxivMax"],
        ["lb-prefs-watchTreeContextMaxChars", "watchTreeContextMaxChars"],
        ["lb-prefs-watchAbstractMaxChars", "watchAbstractMaxChars"],
        ["lb-prefs-watchFetchTimeoutSec", "watchFetchTimeoutSec"]
      ];
      var dirCur = doc.getElementById("lb-prefs-dataDirCurrent");
      function refreshDataDir() {
        if (!dirCur) return;
        var root = self._dataRoot();
        if (root) {
          dirCur.textContent = "当前实际目录：" + root;
        } else {
          var err = self._dataDirError ? " —— " + self._dataDirError : "";
          dirCur.textContent = "当前实际目录：（解析失败）" + err;
        }
      }
      refreshDataDir();
      prefInputs.forEach(function (pair) {
        var box = doc.getElementById(pair[0]);
        if (!box) return;
        box.addEventListener("change", function () {
          self._setPref(pair[1], box.value);
          if (pair[1] === "dataDir") refreshDataDir();
        });
      });
      var settingsStatus = doc.getElementById("lb-prefs-settings-status");
      function setSettingsStatus(msg, ok) {
        if (!settingsStatus) return;
        settingsStatus.textContent = msg;
        settingsStatus.style.color = ok ? "#2a7" : "#c33";
      }
      var exportBtn = doc.getElementById("lb-prefs-export-settings");
      var importBtn = doc.getElementById("lb-prefs-import-settings");
      if (exportBtn) exportBtn.addEventListener("click", async function () {
        try {
          var p = await self._exportSettings(win);
          if (p) setSettingsStatus("已导出：" + p, true);
        } catch (e) { setSettingsStatus("导出失败：" + self._errMsg(e), false); }
      });
      if (importBtn) importBtn.addEventListener("click", async function () {
        try {
          var n = await self._importSettings(win);
          if (n === null) return;
          refreshSelects(); loadJson(); summarize();
          var cfg = {
            "lb-prefs-synonyms-json": "synonymRulesJson",
            "lb-prefs-feeds-json": "journalTableJson",
            "lb-prefs-directions": "journalDirections"
          };
          Object.keys(cfg).forEach(function (id) {
            var b = doc.getElementById(id);
            if (b) b.value = self._pref(cfg[id], "");
          });
          if (doc.__lbTreeLoad) doc.__lbTreeLoad();
          refreshDataDir();
          prefInputs.forEach(function (pair) {
            var box = doc.getElementById(pair[0]);
            if (box) box.value = self._pref(pair[1], self._settingsDefault(pair[1]));
          });
          promptLoad();
          setSettingsStatus("已导入 " + n + " 项设置", true);
        } catch (e) { setSettingsStatus("导入失败：" + self._errMsg(e), false); }
      });
      var reloadBtn = doc.getElementById("lb-prefs-reload");
      var saveBtn = doc.getElementById("lb-prefs-save");
      if (reloadBtn) reloadBtn.addEventListener("click", function () {
        loadJson(); refreshSelects(); self._refreshPanelProviders(); summarize();
        setStatus("已重新载入", true);
      });
      if (saveBtn && jsonBox) saveBtn.addEventListener("click", function () {
        var text = jsonBox.value || "";
        try {
          var d = JSON.parse(text);
          if (!d || !d.providers || typeof d.providers !== "object") {
            throw new Error("JSON 顶层须为对象，且 providers 为对象");
          }
          self._setPref("providersJson", JSON.stringify(d, null, 2));
          refreshSelects();
          self._refreshPanelProviders();
          summarize();
        } catch (e) {
          setStatus("保存失败：" + self._errMsg(e), false);
        }
      });
    }

    loadJson();
    refreshSelects();
    summarize();

    bindConfigBox("lb-prefs-synonyms-json", "lb-prefs-synonyms-reload", "lb-prefs-synonyms-save",
      "synonymRulesJson", true, function (d) {
        if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("须为 { 规范标签: [别名…] } 对象");
        Object.keys(d).forEach(function (k) {
          if (!Array.isArray(d[k])) throw new Error("「" + k + "」的别名须为数组");
        });
      });
    bindConfigBox("lb-prefs-feeds-json", "lb-prefs-feeds-reload", "lb-prefs-feeds-save",
      "journalTableJson", true, function (d) {
        if (!d || !Array.isArray(d.feeds)) throw new Error("须为 { \"feeds\": […] }");
      });
    bindConfigBox("lb-prefs-directions", "lb-prefs-directions-reload", "lb-prefs-directions-save",
      "journalDirections", false);
    self._initTreeEditor(doc, setStatus);
    // ---------------- 提示词定制 ----------------
    var promptReg = self._promptRegistry();
    var promptBoxes = {};
    var promptStatus = doc.getElementById("lb-prompt-status");
    function promptSetStatus(msg, ok) {
      if (!promptStatus) return;
      promptStatus.textContent = msg;
      promptStatus.style.color = ok ? "#2a7" : "#c33";
    }
    function promptLoad() {
      promptReg.forEach(function (item) {
        var box = doc.getElementById("lb-prompt-" + item.key);
        if (!box) return;
        promptBoxes[item.key] = box;
        var raw = (self._pref(item.key, "") || "");
        box.value = raw.trim() ? raw : item.builtin;
      });
    }
    if (!doc.__lbPrefsWired) {
      var promptSave = doc.getElementById("lb-prompt-save");
      var promptReset = doc.getElementById("lb-prompt-reset");
      if (promptSave) promptSave.addEventListener("click", function () {
        promptReg.forEach(function (item) {
          var box = promptBoxes[item.key];
          if (!box) return;
          var v = (box.value || "").replace(/\s+$/, "");
          self._setPref(item.key, v === item.builtin ? "" : v);
        });
        promptSetStatus("已保存；未改动的条目保持内置默认", true);
      });
      if (promptReset) promptReset.addEventListener("click", function () {
        promptReg.forEach(function (item) {
          self._setPref(item.key, "");
          var box = promptBoxes[item.key];
          if (box) box.value = item.builtin;
        });
        promptSetStatus("已恢复内置默认", true);
      });
    }
    promptLoad();
  },

  // ---------------- 样式（作用域注入区块 .custom-style 槽位） ----------------

  _injectStyle: function (body) {
    var section = body.closest ? body.closest("item-pane-custom-section") : null;
    var css = this._panelCss();
    var existing = section ? section.querySelector(".custom-style") : null;
    if (existing) { existing.textContent = css; return; }
    var doc = body.ownerDocument;
    var st = this._h(doc, "style");
    st.className = "custom-style";
    st.textContent = css;
    var coll = section ? section.querySelector("collapsible-section") : null;
    (coll || body).appendChild(st);
  },

  // ===================== 知识库数据集（原料层 + 规则切块，只读派生） =====================

  _datasetRoot: function () {
    var root = this._dataDir("dataset");
    if (!root) return null;
    try { IOUtils.makeDirectory(root, { ignoreExisting: true }); } catch (e) {}
    return root;
  },

  _datasetSub: function (sub) {
    var root = this._datasetRoot();
    if (!root) return null;
    var dir = __LB_joinPath(root, sub);
    try { IOUtils.makeDirectory(dir, { ignoreExisting: true }); } catch (e) {}
    return dir;
  },

  // 向上取分组名字链：根在前。
  _collectionPath: function (col) {
    var names = [];
    var cur = col;
    var guard = 0;
    while (cur && guard < 20) {
      if (cur.name) names.unshift(cur.name);
      var pid = cur.parentID || cur.parentKey;
      cur = pid ? (Zotero.Collections.get(pid) || null) : null;
      guard++;
    }
    return names;
  },

  _collectionsOf: function (item) {
    var ids = item.getCollections() || [];
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var col = Zotero.Collections.get(ids[i]);
      if (!col) continue;
      out.push({ id: col.id, key: col.key || "", name: col.name || "", path: this._collectionPath(col) });
    }
    return out;
  },

  // djb2 变更检测哈希（非密码学，仅判断内容是否变化）。
  _hashText: function (text) {
    var h = 5381;
    var s = String(text || "");
    for (var i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8);
  },

  _hashParts: function (parts) {
    var h = 5381;
    parts.forEach(function (p) {
      var s = String(p || "");
      for (var i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; }
      h = (h ^ 0x9e3779b9) >>> 0;
    });
    return ("0000000" + h.toString(16)).slice(-8);
  },

  // 标题归一化：小写、去标点、压缩空白，用于合并指纹兜底匹配。
  _dsNormTitle: function (s) {
    return String(s || "").toLowerCase()
      .replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ").trim();
  },

  _dsNormDoi: function (s) {
    return String(s || "").toLowerCase().trim()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/\s+/g, "");
  },

  // 作者数组（"last, first"），抽出第一作者姓。
  _authorsOf: function (item) {
    var authors = [];
    try {
      var creators = item.getCreators ? item.getCreators() : [];
      authors = creators.map(function (c) {
        return [c.lastName, c.firstName].filter(Boolean).join(", ");
      }).filter(Boolean);
    } catch (e) {}
    return authors;
  },

  // 罗马数字转整数（仅用于年份兜底；非法序列返回 0）。
  _romanToInt: function (r) {
    var map = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    var v = 0, prev = 0;
    for (var i = r.length - 1; i >= 0; i--) {
      var c = map[r[i]];
      if (!c) return 0;
      if (c < prev) v -= c; else v += c;
      prev = c;
    }
    return v;
  },

  // 从日期字段提取四位年份：优先 1000–2099 阿拉伯数字；其次合法罗马数字年份；
  // 支持 1998、1998-03、1998/03/01、1998.03、March 1998、1998年3月、c1998、[1998] 等写法。
  // 两位年与卷期号歧义大，不做猜测，取不到则留空。
  _extractYear: function (date) {
    var s = String(date || "").trim();
    if (!s) return "";
    var m = s.match(/(1[0-9]{3}|20[0-9]{2})/);
    if (m) return m[1];
    var rm = s.match(/\b(M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3}))\b/);
    if (rm) {
      var v = this._romanToInt(rm[1]);
      if (v >= 1000 && v <= 2099) return String(v);
    }
    return "";
  },

  // 关联条目 key：relatedItems 数组 + relations URI 末段（合并后保留的指向）。
  _dsRelKeys: function (item) {
    var keys = [];
    try {
      var rels = item.relatedItems || [];
      rels.forEach(function (r) { if (r && r.key) keys.push(r.key); });
    } catch (e) {}
    try {
      var obj = item.relations || {};
      Object.keys(obj).forEach(function (pred) {
        var val = obj[pred];
        var arr = Array.isArray(val) ? val : [val];
        arr.forEach(function (uri) {
          var m = String(uri || "").match(/items\/([23456789ABCDEFGH]{8})/);
          if (m) keys.push(m[1]);
        });
      });
    } catch (e) {}
    return keys.filter(function (k, i) { return keys.indexOf(k) === i; });
  },

  // 把旧派生 JSON 移入 _orphan 留痕（可回滚）；move 失败则复制后删源。
  _dsArchiveFile: async function (srcDir, key, destDir) {
    var src = __LB_joinPath(srcDir, key + ".json");
    try { if (!await IOUtils.exists(src)) return false; } catch (e) { return false; }
    var dest = __LB_joinPath(destDir, key + ".json");
    try { await IOUtils.move(src, dest, { ignoreExisting: true }); return true; }
    catch (e) {
      try {
        var txt = await IOUtils.readUTF8(src);
        await IOUtils.writeUTF8(dest, txt);
        try { await IOUtils.remove(src); } catch (e2) {}
        return true;
      } catch (e3) { return false; }
    }
  },

  // 原子写 JSON：先落同目录 .tmp，全部写完再替换正式文件，避免中途异常留下半截坏 JSON。
  _writeTextAtomic: async function (file, text) {
    var tmp = file + ".tmp";
    await IOUtils.writeUTF8(tmp, text);
    try { if (await IOUtils.exists(file)) await IOUtils.remove(file); } catch (e0) {}
    try {
      await IOUtils.move(tmp, file, { overwrite: true });
    } catch (e1) {
      await IOUtils.writeUTF8(file, text);
      try { if (await IOUtils.exists(tmp)) await IOUtils.remove(tmp); } catch (e2) {}
    }
  },

  _writeJsonAtomic: async function (file, obj) {
    await this._writeTextAtomic(file, JSON.stringify(obj, null, 2));
  },

  // 轻量元数据快照：不读附件全文、不遍历笔记正文，供版本/元数据粗筛。
  _itemMeta: function (item) {
    var authors = this._authorsOf(item);
    var year = this._extractYear(item.getField("date") || "");
    // 导出给检索库的标签排除内部打标状态标记（_keyword_done / _keyword_none）；
    // 打标流程自身仍通过 _tagNames 识别这些标记，不受此过滤影响。
    var tags = this._tagNames(item).filter(function (t) {
      return t.indexOf("_keyword_") !== 0;
    }).sort();
    var cols = this._collectionsOf(item).map(function (c) {
      return (c.key || c.id) + "::" + c.path.join(" > ");
    }).sort();
    var title = item.getField("title") || "";
    var meta = {
      version: item.version || 0,
      title: title,
      itemType: item.itemType || "",
      authors: authors,
      publicationTitle: item.getField("publicationTitle") || "",
      year: year,
      DOI: this._dsNormDoi(item.getField("DOI") || ""),
      url: (item.getField("url") || "").trim(),
      tags: tags,
      collections: cols
    };
    meta.metaHash = this._hashParts([
      meta.title, meta.itemType, meta.authors.join("|"), meta.publicationTitle,
      meta.year, meta.DOI, meta.url, meta.tags.join("|"), meta.collections.join("||")
    ]);
    return meta;
  },

  // ---- 规则切块（直译旧 chunk.py，纯规则） ----
  _DS_BACKMATTER: /^\s*(references?|参考文献|致谢|acknowledg|appendix|附录|bibliography)/i,
  _DS_HEADING: /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/,
  _DS_CHUNK_MAX: 600,
  _DS_CHUNK_MIN: 120,

  _dsSplitByHeadings: function (text) {
    var self = this;
    var lines = String(text || "").split(/\r?\n/);
    var sections = [], path = [], buf = [];
    function flush() {
      var body = buf.join("\n").trim();
      if (!body) { buf = []; return; }
      var p = path.join(" > ");
      var tail = p.split(" > ").pop() || "";
      if (!self._DS_BACKMATTER.test(tail)) sections.push({ section: p, body: body });
      buf = [];
    }
    lines.forEach(function (ln) {
      var m = ln.match(self._DS_HEADING);
      if (m) {
        flush();
        var level = m[1].length;
        var title = m[2].trim();
        path = path.slice(0, level - 1).concat([title]);
      } else { buf.push(ln); }
    });
    flush();
    return sections;
  },

  _dsChunkText: function (text, maxChars, minChars) {
    var paras = String(text || "").split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean);
    var chunks = [], buf = [], size = 0;
    paras.forEach(function (p) {
      if (p.length > maxChars) {
        if (buf.length) { chunks.push(buf.join("\n\n")); buf = []; size = 0; }
        for (var i = 0; i < p.length; i += maxChars) chunks.push(p.slice(i, i + maxChars));
        return;
      }
      if (size + p.length > maxChars && buf.length) { chunks.push(buf.join("\n\n")); buf = []; size = 0; }
      buf.push(p); size += p.length;
    });
    if (buf.length) {
      var tail = buf.join("\n\n");
      if (chunks.length && tail.length < minChars) chunks[chunks.length - 1] += "\n\n" + tail;
      else chunks.push(tail);
    }
    return chunks;
  },

  _dsChunksForLayer: function (key, layer, noteKey, text, out) {
    if (!text || !text.trim()) return;
    var self = this;
    var maxChars = Math.max(100, Number(this._pref("chunkMaxChars", this._DS_CHUNK_MAX)) || this._DS_CHUNK_MAX);
    var minChars = Math.min(maxChars, Math.max(20, Number(this._pref("chunkMinChars", this._DS_CHUNK_MIN)) || this._DS_CHUNK_MIN));
    var sections = this._dsSplitByHeadings(text);
    if (!sections.length) {
      self._dsChunkText(text, maxChars, minChars).forEach(function (c) {
        out.push({ chunkId: key + "::" + out.length, layer: layer, noteKey: noteKey || "",
          section: "", text: c, chars: 0 });
      });
      return;
    }
    sections.forEach(function (sec) {
      var cs = self._dsChunkText(sec.body, maxChars, minChars);
      cs.forEach(function (c) {
        out.push({ chunkId: key + "::" + out.length, layer: layer, noteKey: noteKey || "",
          section: sec.section, text: c, chars: 0 });
      });
    });
    out.forEach(function (c) { c.chars = c.text.length; });
  },

  _assembleItemRecord: async function (item) {
    var self = this;
    var meta = this._itemMeta(item);
    var title = meta.title;
    var abstract = item.getField("abstractNote") || "";
    var extra = item.getField("extra") || "";
    var digestNote = this._existingDigestNote(item);
    var digest = digestNote ? this._stripNoteHtml(digestNote.getNote()) : "";

    var humanNotes = [];
    var noteIds = item.getNotes(true) || [];
    noteIds.forEach(function (nid) {
      var n = Zotero.Items.get(nid);
      if (!n || !n.isNote() || n.deleted) return;
      if (digestNote && n.id === digestNote.id) return;
      var t = self._stripNoteHtml(n.getNote());
      if (t.trim()) humanNotes.push({ noteKey: n.key || String(n.id), text: t });
    });

    var includeFt = this._pref("includeFulltext", true) !== false;
    var ftParts = [];
    if (includeFt) {
      var attIds = item.getAttachments(false) || [];
      for (var j = 0; j < attIds.length; j++) {
        var t = await this._attachmentFullText(Zotero.Items.get(attIds[j]));
        if (t && t.trim()) ftParts.push(t.trim());
      }
    }
    var fulltext = includeFt ? ftParts.join("\n\n") : "";

    var chunks = [];
    this._dsChunksForLayer(item.key, "abstract", "", abstract, chunks);
    if (digest) this._dsChunksForLayer(item.key, "digest", digestNote.key || "", digest, chunks);
    humanNotes.forEach(function (hn) {
      self._dsChunksForLayer(item.key, "humanNote", hn.noteKey, hn.text, chunks);
    });
    if (fulltext) this._dsChunksForLayer(item.key, "fulltext", "", fulltext, chunks);

    var noteFinger = humanNotes.map(function (h) { return h.noteKey + "=" + h.text; }).join("\n");
    var contentHash = this._hashParts([title, abstract, extra, digest, noteFinger, fulltext]);

    var hasMaterial = abstract.trim() || digest.trim() || humanNotes.length || fulltext.trim();
    return {
      schema: "litbridge-dataset/1",
      key: item.key,
      itemID: item.id,
      version: meta.version,
      generatedAt: new Date().toISOString(),
      title: title,
      itemType: meta.itemType,
      authors: meta.authors,
      publicationTitle: meta.publicationTitle,
      year: meta.year,
      DOI: (item.getField("DOI") || "").trim(),
      url: meta.url,
      abstract: abstract,
      extra: extra,
      translations: {
        title: this._extraField(extra, "titleTranslation") || "",
        abstract: this._extraField(extra, "abstractTranslation") || ""
      },
      tags: meta.tags,
      collections: this._collectionsOf(item),
      relations: this._dsRelKeys(item),
      materials: {
        abstract: { text: abstract, chars: abstract.length },
        digest: { text: digest, noteKey: digestNote ? (digestNote.key || "") : "", chars: digest.length },
        humanNotes: humanNotes,
        fulltext: { source: includeFt ? "fulltext-cache" : "disabled", chars: fulltext.length }
      },
      chunks: chunks,
      metaHash: meta.metaHash,
      contentHash: contentHash,
      hash: contentHash,
      status: hasMaterial ? "ok" : "empty"
    };
  },

  // 节点综述笔记判定：挂在分组下，且正文含节点笔记标准结构（描述/关键词/成员行）。
  _dsIsNodeNote: function (text, collections) {
    if (!collections || !collections.length) return false;
    return /^(描述|关键词)[:：]/m.test(text) || /^成员\s*\d+\s*篇/m.test(text);
  },

  // 从节点综述纯文本中剥掉描述/关键词/成员/生成时间标准行，留下综述正文。
  _dsNodeSummaryText: function (text) {
    var lines = String(text || "").split(/\r?\n/);
    var out = [];
    lines.forEach(function (ln) {
      var t = ln.trim();
      if (/^(描述|关键词)[:：]/.test(t)) return;
      if (/^成员\s*\d+\s*篇/.test(t) || /生成时间[:：]/.test(t)) return;
      out.push(ln);
    });
    return out.join("\n").trim();
  },

  // 树准入：有 AI 提炼稿或人记才允许进导航树；仅有摘要 / 仅有全文的不合格，不挂树成员。
  _dsItemQualifies: function (rec) {
    var mats = (rec && rec.materials) || {};
    var dg = (mats.digest && mats.digest.chars) || 0;
    var hn = (mats.humanNotes && mats.humanNotes.length) || 0;
    return dg > 0 || hn > 0;
  },

  // treeSpec 节点名 → { description, keywords } 映射（重名取首个），供树索引补节点说明。
  // 导出导航树白名单：设置里显式纳入的分组名 / 完整路径（其嵌套后代自动带入）。
  _dsExportWhitelist: function () {
    var raw = String(this._pref("treeExportCollections", "") || "");
    var names = {}, paths = {};
    raw.split(/[,，;；\n]/).map(function (x) { return x.trim(); }).filter(Boolean)
      .forEach(function (s) {
        var parts = s.split(/\s*>\s*/).filter(Boolean);
        if (parts.length > 1) paths[parts.join(" > ").toLowerCase()] = true;
        names[s.toLowerCase()] = true;
        parts.forEach(function (p) { names[p.toLowerCase()] = true; });
      });
    return { names: names, paths: paths };
  },

  // 判定分组路径是否纳入导出导航树：研究树整支 ∪ 白名单分组及其后代；
  // 期刊分组 / 订阅收录 / 状态桶 / Highlight / other 不进导航。
  _dsPathExportable: function (pathArr) {
    if (!pathArr || !pathArr.length) return false;
    var root = String(pathArr[0] || "").toLowerCase();
    if (root === "other" || root === "highlight") return false;
    var second = String(pathArr[1] || "");
    if (second === GROUP_JOURNAL) return false;
    if (second.indexOf("订阅收录") === 0) return false;
    var buckets = [GROUP_COLLECTIONS.translate, GROUP_COLLECTIONS.digest,
                   GROUP_COLLECTIONS.humanNote, GROUP_COLLECTIONS.tag];
    if (buckets.indexOf(second) >= 0) return false;
    if (pathArr.indexOf(TREE_GROUP_NAME) >= 0) return true;
    var wl = this._dsExportWhitelist();
    var full = pathArr.join(" > ").toLowerCase();
    if (wl.paths[full]) return true;
    for (var p in wl.paths) { if (full.indexOf(p + " > ") === 0) return true; }
    for (var i = 0; i < pathArr.length; i++) {
      if (wl.names[String(pathArr[i] || "").toLowerCase()]) return true;
    }
    return false;
  },

  _dsSpecMap: function () {
    var map = {};
    try {
      var spec = this._treeSpecNormalize(this._treeSpec());
      var walk = function (n) {
        if (n && n.name && !map[n.name]) {
          map[n.name] = { description: n.description || "", keywords: (n.include || []).slice() };
        }
        (n.children || []).forEach(walk);
      };
      walk(spec.root);
    } catch (e) {}
    return map;
  },

  _assembleNoteRecord: function (note) {
    var text = this._stripNoteHtml(note.getNote());
    var collections = this._collectionsOf(note);
    var colPaths = collections.map(function (c) { return (c.key || c.id) + "::" + c.path.join(" > "); }).sort();
    var parentKey = "";
    try {
      if (note.parentItemID) {
        var parent = Zotero.Items.get(note.parentItemID);
        parentKey = parent && parent.key ? parent.key : "";
      }
    } catch (e) {}
    var kind = this._dsIsNodeNote(text, collections) ? "nodeSummary" : "note";
    var nodePath = collections.length ? collections[0].path.join(" > ") : "";
    var noteKey = note.key || String(note.id);
    var hash = this._hashParts([text, colPaths.join("||"), parentKey, kind, nodePath]);
    var noteChunks = [];
    this._dsChunksForLayer(noteKey, kind === "nodeSummary" ? "nodeSummary" : "note", noteKey, text, noteChunks);
    return {
      schema: "litbridge-dataset/1",
      noteKey: noteKey,
      version: note.version || 0,
      generatedAt: new Date().toISOString(),
      text: text,
      chunks: noteChunks,
      collections: collections,
      parentKey: parentKey,
      kind: kind,
      nodePath: nodePath,
      hash: hash,
      chars: text.length
    };
  },

  // 派生索引文件：集中切块 JSONL、笔记 JSONL、标签/分组树映射、规则副本。
  // 这些是从 items/notes 原料可重建的派生物，供外部 MCP 只读消费；不回写 Zotero。
  _writeDatasetDerived: async function (liveItems, liveNotes, itemsDir, notesDir, task, state) {
    var self = this;
    var root = this._datasetRoot();
    var tagMap = {}, treeAgg = {}, chunkLines = [], noteLines = [], nodeNoteByPath = {};
    var missingItems = 0, badItems = 0, missingNotes = 0, badNotes = 0, noteChunkCount = 0;

    function colPath(col) {
      if (Array.isArray(col)) return col;
      if (col && Array.isArray(col.path)) return col.path;
      if (typeof col === "string") return col.split(/\s*>\s*|::/).filter(Boolean);
      return [];
    }

    for (var i = 0; i < liveItems.length; i++) {
      if (self._cancelled) return;
      var key = liveItems[i].key;
      var file = __LB_joinPath(itemsDir, key + ".json");
      var rec = null;
      try {
        if (await IOUtils.exists(file)) rec = JSON.parse(await IOUtils.readUTF8(file));
        else missingItems++;
      } catch (e) { badItems++; }
      if (!rec) continue;
      var chunks = Array.isArray(rec.chunks) ? rec.chunks : [];
      chunks.forEach(function (c) {
        chunkLines.push(JSON.stringify({
          chunkId: c.chunkId, key: key, layer: c.layer,
          section: c.section || "", noteKey: c.noteKey || "",
          chars: c.chars || 0, text: c.text || ""
        }));
      });
      (rec.tags || []).forEach(function (t) {
        if (!t) return;
        if (!tagMap[t]) tagMap[t] = [];
        if (tagMap[t].indexOf(key) < 0) tagMap[t].push(key);
      });
      (rec.collections || []).forEach(function (col) {
        var path = colPath(col);
        if (!path.length || !self._dsPathExportable(path)) return;
        for (var li = 1; li <= path.length; li++) {
          var anc = path.slice(0, li);
          var apk = anc.join(" > ");
          if (!treeAgg[apk]) treeAgg[apk] = { path: anc, name: anc[anc.length - 1], count: 0, keys: [] };
        }
        if (!self._dsItemQualifies(rec)) return;
        var pk = path.join(" > ");
        if (treeAgg[pk].keys.indexOf(key) < 0) { treeAgg[pk].keys.push(key); treeAgg[pk].count++; }
      });
    }

    for (var n = 0; n < liveNotes.length; n++) {
      var nk = liveNotes[n].noteKey;
      var nf = __LB_joinPath(notesDir, nk + ".json");
      var nrec = null;
      try {
        if (await IOUtils.exists(nf)) nrec = JSON.parse(await IOUtils.readUTF8(nf));
        else missingNotes++;
      } catch (e) { badNotes++; }
      if (!nrec) continue;
      noteLines.push(JSON.stringify({
        noteKey: nrec.noteKey, version: nrec.version || 0, chars: nrec.chars || 0,
        parentKey: nrec.parentKey || "", hash: nrec.hash || "",
        kind: nrec.kind || "note", nodePath: nrec.nodePath || "",
        collections: (nrec.collections || []).map(function (c) { return colPath(c).join(" > "); }),
        text: nrec.text || ""
      }));
      // 笔记材料切块：优先复用单体文件内嵌块；缺则现场切。综述与普通笔记都入块层。
      var noteLayer = nrec.kind === "nodeSummary" ? "nodeSummary" : "note";
      var noteChunks = (Array.isArray(nrec.chunks) && nrec.chunks.length) ? nrec.chunks.slice() : [];
      if (!noteChunks.length) {
        self._dsChunksForLayer(nrec.noteKey || "", noteLayer, nrec.noteKey || "", nrec.text || "", noteChunks);
      }
      noteChunkCount += noteChunks.length;
      noteChunks.forEach(function (c) {
        chunkLines.push(JSON.stringify({
          chunkId: c.chunkId, key: "", layer: c.layer, section: c.section || "",
          noteKey: c.noteKey || "", chars: c.chars || 0, text: c.text || ""
        }));
      });
      if (nrec.kind === "nodeSummary") {
        var rawSum = self._dsNodeSummaryText(nrec.text || "");
        var maxSum = Math.max(100, Number(self._pref("summaryMaxChars", 500)) || 500);
        var summary = rawSum.length > maxSum ? rawSum.slice(0, maxSum) : rawSum;
        (nrec.collections || []).forEach(function (c) {
          var p = colPath(c);
          if (!p.length || !self._dsPathExportable(p)) return;
          for (var li = 1; li <= p.length; li++) {
            var anc = p.slice(0, li), apk = anc.join(" > ");
            if (!treeAgg[apk]) treeAgg[apk] = { path: anc, name: anc[anc.length - 1], count: 0, keys: [] };
          }
          if (!summary) return;
          var pk = p.join(" > ");
          var prev = nodeNoteByPath[pk];
          if (!prev || (nrec.version || 0) >= (prev.version || 0)) {
            nodeNoteByPath[pk] = { noteKey: nrec.noteKey || "", summary: summary, version: nrec.version || 0 };
          }
        });
      }
    }

    // 清单摘要期望块数，用于与实读聚合到的块数对账。
    var expectedChunks = liveItems.reduce(function (s, r) { return s + (Number(r.chunks) || 0); }, 0) + noteChunkCount;

    // chunks.jsonl：先写同目录临时文件，全部批次落盘后原子替换正式文件，避免中途取消/异常留下半截。
    var chunksFile = __LB_joinPath(root, "chunks.jsonl");
    if (chunkLines.length) {
      var tmpFile = chunksFile + ".tmp";
      try {
        await IOUtils.writeUTF8(tmpFile, chunkLines[0] + "\n");
        for (var ci = 1; ci < chunkLines.length; ) {
          var batch = chunkLines.slice(ci, ci + 500);
          await IOUtils.writeUTF8(tmpFile, batch.join("\n") + "\n", { mode: "appendOrCreate" });
          ci += batch.length;
        }
        try { if (await IOUtils.exists(chunksFile)) await IOUtils.remove(chunksFile); } catch (e0) {}
        try {
          await IOUtils.move(tmpFile, chunksFile, { overwrite: true });
        } catch (e1) {
          var copyTxt = await IOUtils.readUTF8(tmpFile);
          await IOUtils.writeUTF8(chunksFile, copyTxt);
          try { await IOUtils.remove(tmpFile); } catch (e2) {}
        }
      } catch (e3) {
        try { if (await IOUtils.exists(tmpFile)) await IOUtils.remove(tmpFile); } catch (e4) {}
        await IOUtils.writeUTF8(chunksFile, chunkLines.join("\n") + "\n");
      }
    } else {
      await IOUtils.writeUTF8(chunksFile, "");
    }

    var notesFile = __LB_joinPath(root, "notes.jsonl");
    await this._writeTextAtomic(notesFile, noteLines.length ? noteLines.join("\n") + "\n" : "");

    var tagsOut = {};
    Object.keys(tagMap).sort().forEach(function (t) { tagsOut[t] = { count: tagMap[t].length, keys: tagMap[t] }; });
    await this._writeJsonAtomic(__LB_joinPath(root, "index-tags.json"),
      { schema: "litbridge-index-tags/1", generatedAt: new Date().toISOString(),
        count: Object.keys(tagsOut).length, tags: tagsOut });

    var specMap = self._dsSpecMap();
    Object.keys(treeAgg).forEach(function (pk) {
      var a = treeAgg[pk];
      var spec = specMap[a.name] || {};
      var nn = nodeNoteByPath[pk] || {};
      a.parentPath = a.path.slice(0, -1).join(" > ");
      a.depth = a.path.length;
      a.description = spec.description || "";
      a.keywords = spec.keywords || [];
      a.summary = nn.summary || "";
      a.noteKey = nn.noteKey || "";
    });
    Object.keys(treeAgg).forEach(function (pk) {
      var a = treeAgg[pk];
      a.children = Object.keys(treeAgg).filter(function (qk) {
        var q = treeAgg[qk];
        return q.path.length === a.path.length + 1 &&
          q.path.slice(0, -1).join(" > ") === pk;
      }).sort();
    });
    Object.keys(treeAgg).forEach(function (pk) {
      var a = treeAgg[pk];
      var desc = [];
      Object.keys(treeAgg).forEach(function (qk) {
        if (qk === pk || qk.indexOf(pk + " > ") === 0) {
          treeAgg[qk].keys.forEach(function (k) {
            if (desc.indexOf(k) < 0) desc.push(k);
          });
        }
      });
      a.descendantKeys = desc;
      a.descendantCount = desc.length;
    });
    var views = Object.keys(treeAgg).sort().map(function (pk) {
      var a = treeAgg[pk];
      return {
        view: "分组树", name: a.name, path: a.path, pathStr: pk,
        parentPath: a.parentPath, children: a.children, depth: a.depth,
        description: a.description, keywords: a.keywords,
        summary: a.summary, noteKey: a.noteKey,
        count: a.count, keys: a.keys,
        descendantKeys: a.descendantKeys, descendantCount: a.descendantCount
      };
    });
    await this._writeJsonAtomic(__LB_joinPath(root, "index-trees.json"),
      { schema: "litbridge-index-trees/1", generatedAt: new Date().toISOString(), views: views });

    var rules = {
      schema: "litbridge-rules/1",
      generatedAt: new Date().toISOString(),
      synonyms: this._synonymRules().groups || {},
      treeSpec: this._treeSpec() || {},
      feeds: this._journalFeeds() || [],
      directions: this._journalDirections() || ""
    };
    await this._writeJsonAtomic(__LB_joinPath(root, "rules.json"), rules);

    if (task) {
      var warn = "";
      var missing = missingItems + badItems + missingNotes + badNotes;
      if (missing > 0) {
        warn = "；告警：条目缺文件 " + missingItems + " / 损坏 " + badItems +
          "，笔记缺文件 " + missingNotes + " / 损坏 " + badNotes + "（已跳过，未进索引）";
      }
      if (expectedChunks !== chunkLines.length) {
        warn += "；块数对账不符：清单 " + expectedChunks + "，索引实得 " + chunkLines.length +
          "（缺 " + Math.max(0, expectedChunks - chunkLines.length) + " 块，多为条目文件未读回）";
      }
      this._taskLine(state, task, "派生索引：切块 " + chunkLines.length + " 行，笔记 " +
        noteLines.length + " 行，标签 " + Object.keys(tagsOut).length + "，分组节点 " +
        views.length + warn + "。", "done");
    }
  },


  _readDatasetManifest: async function () {
    try {
      var root = this._datasetRoot();
      var file = __LB_joinPath(root, "manifest.json");
      if (await IOUtils.exists(file)) return JSON.parse(await IOUtils.readUTF8(file));
    } catch (e) { this._diag("dataset-manifest-read", { error: String(e) }); }
    return { items: [], notes: [] };
  },

  _writeDatasetSchema: async function () {
    var root = this._datasetRoot();

    var readme = [
      "# 文献知识库数据集（自描述，可被 agent 直接读取）",
      "",
      "本目录由 Zotero 插件 ScholarRead Assist 导出。权威数据在 Zotero 库，这里是只读派生副本，可随时由库重建。",
      "不借助任何 MCP 或脚本，也可以直接读本目录回答问题；接了 MCP 检索会更快更准。",
      "",
      "## 一分钟导航（没有 MCP 时怎么用）",
      "1. 先读 manifest.json：items[] 是全库花名册（key/title/authors/year/DOI/collections/status/chunks），notes[] 是顶层笔记。",
      "2. 按兴趣定位候选条目：",
      "   - 按标签：读 index-tags.json，标签映射到 keys[]；",
      "   - 按分组树：读 index-trees.json，分组路径映射到 keys[]。",
      "3. 按 key 打开 items/<key>.json：看元数据、译文、标签、归属分组、各层材料与 chunks[]。",
      "4. 找关键词：在 chunks.jsonl 逐行匹配 text（JSONL，一行一块）；或直接读对应条目文件的 chunks[]。",
      "5. 顶层综述/跨篇笔记：读 notes.jsonl，或 notes/<noteKey>.json。",
      "6. 引用出处：条目用 [key § section]，笔记用 [noteKey]。",
      "",
      "## 文件清单",
      "- manifest.json：全库花名册与增量指纹；items[]/notes[] 列每条 key、标题、作者、年份、DOI、分组路径、状态、块数、版本与哈希。",
      "- items/<key>.json：单条目原料（元数据、译文、标签、归属分组、各层材料、切块）。",
      "- chunks.jsonl：集中切块，一行一块（chunkId/key/layer/section/noteKey/chars/text），可直接逐行过滤。",
      "- notes/<noteKey>.json：顶层独立笔记原料。",
      "- notes.jsonl：顶层笔记一行一条精简记录（noteKey/parentKey/kind/nodePath/collections/chars/text）；kind=nodeSummary 为节点综述。",
      "- index-tags.json：标签入口，tags[标签] = { count, keys:[条目 key] }。",
      "- index-trees.json：分组树入口，views[] 每个节点含 path/name/parentPath/children/depth/description/keywords/summary/noteKey/keys/descendantKeys；descendantKeys 为含自身及全部后代的条目并集。",
      "- rules.json：本机同义词表、研究树规则、期刊源与方向画像副本（个人配置，属私有，不随插件分发包外发）。",
      "- catalog.json：机器可读的目录、字段名与入口索引，供程序快速理解本数据集结构。",
      "- _orphan/items、_orphan/notes：已从库中消失（删除 / 被合并吞并）条目的旧副本归档，仅留痕，不参与检索。",
      "",
      "## 材料层与缺料标注",
      "- materials.abstract：摘要；digest：AI 提炼稿；humanNotes：人的子笔记列表；fulltext：PDF 抽取正文（材料层只记来源与字数，正文见 chunks fulltext 层）。",
      "- 各层对象带 chars；chars=0 表示该层无材料。status=empty 表示除标题外没有任何材料层，属如实标注缺料。chars 为 UTF-16 码元长度，仅作粗估，精确字数以正文实测为准。",
      "",
      "## 切块约定",
      "- chunks[].layer 取值 abstract / digest / humanNote / fulltext；section 为标题层级路径，为空表示无层级。",
      "- chunkId 格式为 <key>::<序号>，可回指所属条目 key。",
      "- 切块按段落聚合，单块上限 600 字符、尾部不足 120 字并入上一块；参考文献 / 致谢 / 附录等背面材料不进块。",
      "",
      "## 规则文件 rules.json",
      "- synonyms：{ 规范词: [变体, 近义词] }；检索时可把变体归并到规范词。",
      "- treeSpec：研究树规则；feeds：期刊 / 预印本订阅源；directions：研究方向画像。",
      "- 以上均为本机个人配置，分享数据集时注意其中可能含私人关注方向。",
      "",
      "## 同步与对账",
      "- 以条目 key 为主键；版本号与 metaHash 一致且文件在则跳过材料层读取，任一变化只重写该条。",
      "- metaHash 为元数据与归属指纹；contentHash 为材料正文指纹；version 为库内修订号。",
      "- 孤儿条目优先按关联关系、其次 DOI、再次标题+年份+第一作者唯一命中迁移；多命中 / 零命中保留归档。",
      "",
      "## 使用约束",
      "- 本目录为只读派生副本，不要据此回写 Zotero；_orphan 不参与检索。",
      "- 证据不足时应写明「库中未检到明确依据」，区分事实与推断，不要编造出处。",
      ""
    ].join("\n");

    var schema = [
      "# 数据集字段字典",
      "",
      "## 条目 items/<key>.json",
      "- schema：数据集结构版本；key：条目主键；itemID：库内数字 id；version：库内修订号；generatedAt：导出时间。",
      "- title：标题；itemType：条目类型；authors：作者数组（姓, 名）；publicationTitle：期刊 / 出版物；year：年份；DOI；url。",
      "- abstract：摘要原文；extra：Zotero extra 字段；translations.title / translations.abstract：译文。",
      "- tags[]：标签；collections[]：归属分组，每项含 id/key/name/path（根在前的名字链）；relations[]：关联条目 key。",
      "- materials.abstract / digest：{ text, noteKey?, chars }；materials.humanNotes：[{ noteKey, text }]；materials.fulltext：{ source, chars }（正文仅存 chunks fulltext 层，材料层不重复副本）。",
      "- chunks[]：切块，字段见下；metaHash / contentHash / hash：指纹；status：ok / empty。",
      "",
      "## 切块（chunks.jsonl 一行一条，或条目内 chunks[]）",
      "- chunkId：<key>::<序号>；key：所属条目（综述/普通笔记块 key 留空，用 noteKey 定位）；layer：abstract/digest/humanNote/fulltext/nodeSummary/note；section：标题层级路径；noteKey：来源子笔记/笔记 key（可空）；chars：正文 UTF-16 码元长度（粗估，非精确字数）；text：块正文。",
      "",
      "## 笔记 notes/<noteKey>.json 与 notes.jsonl",
      "- noteKey：笔记主键；version；text：笔记正文；collections[]：归属分组；parentKey：父条目 key（顶层笔记为空）；kind：nodeSummary=节点综述 / note=普通笔记；nodePath：所属分组路径；hash：指纹；chars：正文 UTF-16 码元长度（粗估）。",
      "",
      "## 索引",
      "- index-tags.json：{ count, tags:{ <标签>: { count, keys:[key] } } }。",
      "- index-trees.json：{ views:[{ path, pathStr, name, parentPath, children, depth, description, keywords, summary, noteKey, count, keys, descendantKeys, descendantCount }] }；descendantKeys 为含自身及所有后代分组的条目并集。",
      "",
      "## 指纹口径",
      "- metaHash：标题 / 类型 / 作者 / 期刊 / 年份 / DOI / URL / 标签 / 分组路径的指纹。",
      "- contentHash：摘要 / 提炼稿 / 笔记 / 全文正文的指纹。",
      ""
    ].join("\n");

    await this._writeTextAtomic(__LB_joinPath(root, "README.md"), readme);
    await this._writeTextAtomic(__LB_joinPath(root, "schema.md"), schema);

    var catalog = {
      schema: "litbridge-catalog/1",
      generatedAt: new Date().toISOString(),
      readme: "README.md",
      files: {
        "manifest.json": { format: "json", role: "全库花名册与增量指纹" },
        "items/": { format: "json-dir", pattern: "items/<key>.json", role: "单条目原料" },
        "chunks.jsonl": { format: "jsonl", row: "chunk", role: "集中切块，一行一块" },
        "notes/": { format: "json-dir", pattern: "notes/<noteKey>.json", role: "顶层笔记原料" },
        "notes.jsonl": { format: "jsonl", row: "note", role: "顶层笔记精简记录" },
        "index-tags.json": { format: "json", role: "标签入口" },
        "index-trees.json": { format: "json", role: "分组树入口" },
        "rules.json": { format: "json", role: "本机规则副本（私有配置）" },
        "_orphan/": { role: "归档留痕，不参与检索" }
      },
      entrypoints: {
        browse: "manifest.json",
        byTag: "index-tags.json",
        byTree: "index-trees.json",
        fulltext: "chunks.jsonl"
      },
      itemFields: ["key", "itemID", "version", "title", "itemType", "authors",
        "publicationTitle", "year", "DOI", "url", "abstract", "extra", "translations",
        "tags", "collections", "relations", "materials", "chunks", "metaHash",
        "contentHash", "hasDigest", "hasHuman", "hasFulltext", "status"],
      chunkFields: ["chunkId", "key", "layer", "section", "noteKey", "chars", "text"],
      noteFields: ["noteKey", "version", "text", "chunks", "collections", "parentKey", "kind", "nodePath", "hash", "chars"],
      treeNodeFields: ["path", "pathStr", "name", "parentPath", "children", "depth",
        "description", "keywords", "summary", "noteKey", "count", "keys",
        "descendantKeys", "descendantCount"],
      layers: ["abstract", "digest", "humanNote", "fulltext", "nodeSummary", "note"],
      citation: { item: "[key § section]", note: "[noteKey]" }
    };
    await this._writeJsonAtomic(__LB_joinPath(root, "catalog.json"), catalog);
  },



  _runDatasetBuild: function (scope) {
    var self = this;
    scope = scope || "library";
    var state = this._safeState();

    this._enqueueWrite(state, "dataset", "维护知识库数据集", async function (task) {
      var fullSync = scope === "library";
      var rebuildMode = self._pref("datasetRebuildMode", "full");
      var items = await self._scopeItems(scope);
      var libID = Zotero.Libraries.userLibraryID;
      var allItems = [];
      try { allItems = await Zotero.Items.getAll(libID, true); } catch (e) {}
      var topNotes = allItems.filter(function (n) {
        return n && n.isNote() && !n.deleted && !n.parentItemID;
      });

      // 回收站条目：还原后 key 仍在，单列不计孤儿（仅全库同步识别）。
      var trashedKeys = [];
      if (fullSync) {
        allItems.forEach(function (it) {
          if (it && it.isRegularItem && it.isRegularItem() && it.deleted && it.key) trashedKeys.push(it.key);
        });
      }

      var withFt = 0;
      for (var i = 0; i < items.length; i++) {
        var atts = items[i].getAttachments(false) || [];
        for (var a = 0; a < atts.length; a++) {
          var att = Zotero.Items.get(atts[a]);
          var hasFt = false;
          try {
            var cache = Zotero.FullText.getItemCacheFile(att);
            hasFt = !!(cache && cache.path && await IOUtils.exists(cache.path));
          } catch (e) {}
          if (hasFt) { withFt++; break; }
        }
      }

      var oldManifest = await self._readDatasetManifest();
      var oldByKey = {};
      (oldManifest.items || []).forEach(function (r) { oldByKey[r.key] = r; });
      var oldNoteByKey = {};
      (oldManifest.notes || []).forEach(function (r) { oldNoteByKey[r.noteKey] = r; });

      var add = 0, upd = 0, skip = 0, fail = 0;
      var noteAdd = 0, noteUpd = 0, noteSkip = 0;

      var proceed = Services.prompt.confirm(null, "ScholarRead Assist",
        "导出知识库数据集（" + self._scopeName(scope) + "）：\n条目 " + items.length +
        " 篇（有全文缓存 " + withFt + "），顶层笔记 " + topNotes.length +
        " 条（顶层独立笔记始终全库导出，不受分组范围限制）。\n将写入数据集原料层（JSON + 切块），不修改 Zotero 库数据。\n是否继续？");
      if (!proceed) { self._taskFinish(state, task, false, "已取消"); return; }

      self._taskLine(state, task, "范围：" + self._scopeName(scope) + "（" + (fullSync ? "全库同步" : "分组范围") + "）；条目 " + items.length +
        " 篇（有全文缓存 " + withFt + "），顶层笔记 " + topNotes.length + " 条。", "info");
      self._taskLine(state, task, "开始对账并导出条目原料（JSON + 规则切块）…", "run");

      var itemsDir = self._datasetSub("items");
      var notesDir = self._datasetSub("notes");
      var orphanItemsDir = self._datasetSub(__LB_joinPath("_orphan", "items"));
      var orphanNotesDir = self._datasetSub(__LB_joinPath("_orphan", "notes"));
      var newItems = [], newNotes = [];
      var seenKeys = {}, seenNoteKeys = {};
      var liveList = [];

      if (rebuildMode === "full") {
        self._taskLine(state, task, "全量重建模式：清空原料条目 / 笔记与派生文件（保留 _orphan 归档）…", "run");
        var _wipeDir = async function (dir) {
          try {
            var entries = await IOUtils.getChildren(dir);
            for (var ei = 0; ei < entries.length; ei++) {
              var en = entries[ei];
              if (en.type === "file" && en.name.endsWith(".json")) {
                try { await IOUtils.remove(en.path); } catch (e) {}
              }
            }
          } catch (e) {}
        };
        await _wipeDir(itemsDir);
        await _wipeDir(notesDir);
        var _der = ["chunks.jsonl", "notes.jsonl", "index-tags.json", "index-trees.json", "rules.json", "manifest.json"];
        for (var _di = 0; _di < _der.length; _di++) {
          try { var _dp = __LB_joinPath(self._datasetRoot(), _der[_di]); if (await IOUtils.exists(_dp)) await IOUtils.remove(_dp); } catch (e) {}
        }
        oldByKey = {}; oldNoteByKey = {}; oldManifest = { items: [], notes: [] };
      }

      // 条目对账：先轻量快照粗筛，版本与元数据指纹一致且文件在则跳过材料层读取。
      for (var k = 0; k < items.length; k++) {
        if (self._cancelled) { self._taskFinish(state, task, false, "插件已停止"); return; }
        var it = items[k];
        seenKeys[it.key] = true;
        try {
          var meta = self._itemMeta(it);
          var relKeys = self._dsRelKeys(it);
          var old = oldByKey[it.key];
          var file = __LB_joinPath(itemsDir, it.key + ".json");
          var exists = false;
          try { exists = await IOUtils.exists(file); } catch (e) {}
          var oldRecObj = null;
          if (exists) { try { oldRecObj = JSON.parse(await IOUtils.readUTF8(file)); } catch (e) {} }
          var oldParsable = !!oldRecObj;
          var oldHealthy = oldParsable && Array.isArray(oldRecObj.chunks) && typeof oldRecObj.title === "string";
          var skipOk = rebuildMode === "verify" ? oldHealthy : oldParsable;
          var rec = null;
          var hitSkip = old && old.version === meta.version &&
            old.metaHash === meta.metaHash && skipOk;
          if (hitSkip) {
            skip++;
            rec = { key: it.key, title: old.title, authors: meta.authors, year: meta.year,
              DOI: meta.DOI, relations: relKeys, chunks: Array.isArray(old.chunks) ? old.chunks.length : (Number(old.chunks) || 0),
              collections: old.collections || [], status: old.status || "ok",
              tags: meta.tags, itemType: meta.itemType, publicationTitle: meta.publicationTitle,
              hash: old.hash, metaHash: meta.metaHash, version: meta.version };
          } else {
            rec = await self._assembleItemRecord(it);
            await self._writeJsonAtomic(file, rec);
            if (old) upd++; else add++;
          }
          liveList.push({ key: rec.key, title: rec.title, authors: rec.authors,
            year: rec.year, DOI: rec.DOI, relations: rec.relations || relKeys });
          newItems.push({ key: rec.key, title: rec.title, authors: rec.authors || [], year: rec.year || "", DOI: rec.DOI || "", hash: rec.hash,
            metaHash: rec.metaHash, version: rec.version,
            tags: rec.tags || [], itemType: rec.itemType || "", publicationTitle: rec.publicationTitle || "",
            chunks: Array.isArray(rec.chunks) ? rec.chunks.length : (Number(rec.chunks) || 0),
            collections: (rec.collections || []).map(function (c) {
              return typeof c === "string" ? c : c.path.join(" / ");
            }),
            hasDigest: !!(rec.materials && rec.materials.digest && rec.materials.digest.chars > 0),
            hasHuman: !!(rec.materials && rec.materials.humanNotes && rec.materials.humanNotes.length),
            hasFulltext: !!(rec.materials && rec.materials.fulltext && rec.materials.fulltext.chars > 0),
            status: rec.status });
        } catch (e) {
          fail++;
          self._taskLine(state, task, "条目 " + (it.key || it.id) + " 导出失败：" + self._errMsg(e), "fail");
        }
        if (k % 20 === 19) {
          self._taskProgress(state, task, k + 1, items.length, "条目");
          self._taskLine(state, task, "条目进度 " + (k + 1) + " / " + items.length +
            "（新增 " + add + "，更新 " + upd + "，跳过 " + skip + "，失败 " + fail + "）", "info");
        }
      }
      self._taskProgress(state, task, items.length, items.length, "条目");
      self._taskLine(state, task, "条目对账完成：新增 " + add + "，更新 " + upd + "，跳过 " + skip + "，失败 " + fail + "。", "done");

      // 顶层笔记对账：归属分组 / 父条目纳入指纹。
      self._taskLine(state, task, "开始对账并导出顶层笔记 " + topNotes.length + " 条…", "run");
      for (var n = 0; n < topNotes.length; n++) {
        if (self._cancelled) { self._taskFinish(state, task, false, "插件已停止"); return; }
        var note = topNotes[n];
        var nk = note.key || String(note.id);
        seenNoteKeys[nk] = true;
        try {
          var nrec = self._assembleNoteRecord(note);
          var oldN = oldNoteByKey[nk];
          var nfile = __LB_joinPath(notesDir, nk + ".json");
          var nexists = false;
          try { nexists = await IOUtils.exists(nfile); } catch (e) {}
          var oldNObj = null;
          if (nexists) { try { oldNObj = JSON.parse(await IOUtils.readUTF8(nfile)); } catch (e) {} }
          var oldNParsable = !!oldNObj;
          var oldNHealthy = oldNParsable && typeof oldNObj.text === "string";
          var noteSkipOk = rebuildMode === "verify" ? oldNHealthy : oldNParsable;
          var noteHit = oldN && oldN.version === nrec.version &&
            oldN.hash === nrec.hash && noteSkipOk;
          if (noteHit) { noteSkip++; }
          else {
            await self._writeJsonAtomic(nfile, nrec);
            if (oldN) noteUpd++; else noteAdd++;
          }
          newNotes.push({ noteKey: nk, hash: nrec.hash, version: nrec.version, chars: nrec.chars,
            collections: nrec.collections.map(function (c) { return c.path.join(" / "); }) });
        } catch (e) {
          fail++;
          self._taskLine(state, task, "笔记 " + nk + " 导出失败：" + self._errMsg(e), "fail");
        }
        if (n % 20 === 19) {
          self._taskProgress(state, task, n + 1, topNotes.length, "笔记");
          self._taskLine(state, task, "笔记进度 " + (n + 1) + " / " + topNotes.length +
            "（新增 " + noteAdd + "，更新 " + noteUpd + "，跳过 " + noteSkip + "）", "info");
        }
      }
      self._taskProgress(state, task, topNotes.length, topNotes.length, "笔记");
      self._taskLine(state, task, "笔记对账完成：新增 " + noteAdd + "，更新 " + noteUpd + "，跳过 " + noteSkip + "。", "done");

      // 孤儿适配与归档（仅全库同步）；分组范围不裁剪旧台账、不动旧文件。
      var orphanMatches = [], orphanItemKeys = [], orphanNoteKeys = [];
      if (fullSync) {
        self._taskLine(state, task, "开始孤儿适配与归档（relations / DOI / 标题指纹，唯一命中才迁移）…", "run");
        var relMap = {}, doiMap = {}, titleMap = {};
        liveList.forEach(function (live) {
          (live.relations || []).forEach(function (rk) { relMap[rk] = live.key; });
          var doi = self._dsNormDoi(live.DOI || "");
          if (doi) { (doiMap[doi] = doiMap[doi] || []).push(live.key); }
          var firstAuthor = (live.authors && live.authors[0] ? live.authors[0].split(",")[0] : "").trim();
          var tkey = self._dsNormTitle(live.title) + "|" + (live.year || "") + "|" + self._dsNormTitle(firstAuthor);
          if (tkey.replace(/\|/g, "").trim()) { (titleMap[tkey] = titleMap[tkey] || []).push(live.key); }
        });

        var candidateKeys = Object.keys(oldByKey).filter(function (ok) {
          return !seenKeys[ok] && trashedKeys.indexOf(ok) < 0;
        });

        for (var ci = 0; ci < candidateKeys.length; ci++) {
          var ok = candidateKeys[ci];
          var oldRec = null;
          var oldFile = __LB_joinPath(itemsDir, ok + ".json");
          try { if (await IOUtils.exists(oldFile)) oldRec = JSON.parse(await IOUtils.readUTF8(oldFile)); } catch (e) {}
          var oDoi = self._dsNormDoi(oldRec ? oldRec.DOI : (oldByKey[ok].DOI || ""));
          var oTitle = self._dsNormTitle(oldRec ? oldRec.title : oldByKey[ok].title);
          var oYear = oldRec ? oldRec.year : "";
          var oAuthor = oldRec && oldRec.authors && oldRec.authors[0] ? oldRec.authors[0].split(",")[0] : "";
          var oTkey = oTitle + "|" + oYear + "|" + self._dsNormTitle(oAuthor);

          var newKey = null, basis = null;
          if (relMap[ok]) { newKey = relMap[ok]; basis = "relation"; }
          else if (oDoi && doiMap[oDoi] && doiMap[oDoi].length === 1) { newKey = doiMap[oDoi][0]; basis = "doi"; }
          else if (oTitle && titleMap[oTkey] && titleMap[oTkey].length === 1) { newKey = titleMap[oTkey][0]; basis = "title"; }

          if (newKey) {
            orphanMatches.push({ oldKey: ok, newKey: newKey, basis: basis });
            self._taskLine(state, task, "适配命中：" + ok + " → " + newKey + "（" +
              ({ relation: "关联", doi: "DOI", title: "标题" }[basis] || basis) + "）", "done");
          } else {
            orphanItemKeys.push(ok);
            self._taskLine(state, task, "未适配，归档留痕：" + ok, "info");
          }
          await self._dsArchiveFile(itemsDir, ok, orphanItemsDir);
        }

        Object.keys(oldNoteByKey).forEach(function (nk) {
          if (!seenNoteKeys[nk]) orphanNoteKeys.push(nk);
        });
        for (var ni = 0; ni < orphanNoteKeys.length; ni++) {
          await self._dsArchiveFile(notesDir, orphanNoteKeys[ni], orphanNotesDir);
        }
        self._taskLine(state, task, "孤儿处理完成：适配 " + orphanMatches.length + "，归档孤儿条目 " +
          orphanItemKeys.length + "，归档孤儿笔记 " + orphanNoteKeys.length + "，回收站单列 " + trashedKeys.length + "。", "done");
      } else {
        self._taskLine(state, task, "分组范围同步：保留旧台账中不在本次范围的条目与笔记，不裁剪、不归档。", "info");
        Object.keys(oldByKey).forEach(function (ok) {
          if (!seenKeys[ok]) newItems.push(oldByKey[ok]);
        });
        Object.keys(oldNoteByKey).forEach(function (nk) {
          if (!seenNoteKeys[nk]) newNotes.push(oldNoteByKey[nk]);
        });
      }

      var manifest = {
        schema: "litbridge-dataset-manifest/1",
        generatedAt: new Date().toISOString(),
        pluginVersion: self.version,
        scope: scope,
        counts: {
          items: newItems.length, notes: newNotes.length,
          chunks: newItems.reduce(function (s, r) { return s + (Number(r.chunks) || 0); }, 0),
          added: add, updated: upd, skipped: skip, failed: fail,
          notesAdded: noteAdd, notesUpdated: noteUpd, notesSkipped: noteSkip,
          orphanItems: orphanItemKeys.length, orphanNotes: orphanNoteKeys.length,
          orphanMatches: orphanMatches.length, trashed: trashedKeys.length
        },
        items: newItems,
        notes: newNotes,
        orphanItemKeys: orphanItemKeys,
        orphanNoteKeys: orphanNoteKeys,
        orphanMatches: orphanMatches,
        trashedKeys: trashedKeys
      };
      await self._writeJsonAtomic(__LB_joinPath(self._datasetRoot(), "manifest.json"), manifest);
      await self._writeDatasetSchema();
      await self._writeDatasetDerived(newItems, newNotes, itemsDir, notesDir, task, state);

      self._taskFinish(state, task, true,
        "条目 " + newItems.length + "（新增 " + add + "，更新 " + upd + "，跳过 " + skip +
        "，失败 " + fail + "）；笔记 " + newNotes.length +
        "（新增 " + noteAdd + "，更新 " + noteUpd + "，跳过 " + noteSkip + "）；孤儿 " +
        orphanItemKeys.length + "（适配 " + orphanMatches.length + "），回收站 " + trashedKeys.length + "。");
      self.appendOutbox("dataset_build", newItems.map(function (r) { return r.key; }));
    });
  },

  _panelCss: function () {
    return "" +
      ":root{--lb-border:#d9d9d9;--lb-text:#1a1a1a;--lb-muted:#888;--lb-accent:#2f6fed;" +
      "--lb-user:#e8f0fe;--lb-assistant:#f3f3f3;--lb-input:#fff;}" +
      "@media (prefers-color-scheme: dark){:root{--lb-border:#3a3a3a;--lb-text:#eee;--lb-muted:#999;" +
      "--lb-accent:#4c8dff;--lb-user:#1e3a5f;--lb-assistant:#2a2a2a;--lb-input:#262626;}}" +
      ".lb-root{display:flex;flex-direction:column;gap:8px;min-height:140px;font-size:12px;color:var(--lb-text)}.lb-root [hidden]{display:none !important;}" +
      ".lb-topbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}" +
      ".lb-modes{display:flex;border:1px solid var(--lb-border);border-radius:8px;overflow:hidden}" +
      ".lb-modes button{border:0;background:transparent;padding:3px 10px;cursor:pointer;color:var(--lb-text)}" +
      ".lb-modes button[aria-pressed=true]{background:var(--lb-accent);color:#fff}" +
      ".lb-llm{max-width:150px;background:var(--lb-input);color:var(--lb-text);border:1px solid var(--lb-border);border-radius:6px;padding:2px 4px}" +
      ".lb-llm-tag{font-size:11px;color:var(--lb-muted)}" +
      ".lb-newchat{border:1px solid var(--lb-border);background:transparent;border-radius:8px;padding:3px 10px;cursor:pointer;color:var(--lb-text)}" +
      ".lb-actions{display:flex;flex-wrap:wrap;gap:6px}" +
      ".lb-act{border:1px solid var(--lb-border);background:transparent;border-radius:8px;padding:3px 10px;cursor:pointer;color:var(--lb-text);font-size:11px}" +
      ".lb-act:hover{border-color:var(--lb-accent);color:var(--lb-accent)}" +
      ".lb-msgs{flex:1;min-height:90px;max-height:320px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:2px}" +
      ".lb-bubble{padding:7px 10px;border-radius:10px;max-width:92%;white-space:pre-wrap;word-break:break-word;line-height:1.55}" +
      ".lb-user{align-self:flex-end;background:var(--lb-user)}" +
      ".lb-assistant{align-self:flex-start;background:var(--lb-assistant)}" +
      ".lb-hint{color:var(--lb-muted);font-style:italic;max-width:100%}" +
      ".lb-evidence{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}" +
      ".lb-chip{font-size:11px;border:1px solid var(--lb-border);border-radius:6px;padding:1px 6px;color:var(--lb-muted)}" +
      ".lb-reasoning{margin-bottom:6px;border:1px dashed var(--lb-border);border-radius:8px;padding:4px 6px}" +
      ".lb-reasoning-toggle{border:0;background:transparent;color:var(--lb-muted);cursor:pointer;font-size:11px;padding:2px 4px}" +
      ".lb-reasoning-body{margin-top:6px;color:var(--lb-muted);font-size:11px;white-space:pre-wrap;word-break:break-word;line-height:1.5;max-height:180px;overflow-y:auto}" +
      ".lb-answer{white-space:pre-wrap}" +
      ".lb-msgs,.lb-bubble,.lb-answer,.lb-reasoning-body,.lb-task-line,.lb-task-summary,.lb-chip{-moz-user-select:text;user-select:text}" +
      ".lb-templates{display:flex;flex-wrap:wrap;gap:6px}" +
      ".lb-tpl{border:1px solid var(--lb-border);background:transparent;border-radius:8px;padding:4px 8px;cursor:pointer;color:var(--lb-text)}" +
      ".lb-savenote{margin-top:6px;border:1px solid var(--lb-border);background:transparent;border-radius:6px;padding:2px 8px;cursor:pointer;color:var(--lb-muted);font-size:11px}" +
      ".lb-copy{margin-top:6px;margin-right:6px;border:1px solid var(--lb-border);background:transparent;border-radius:6px;padding:2px 8px;cursor:pointer;color:var(--lb-muted);font-size:11px}" +
      ".lb-copy:hover{border-color:var(--lb-accent);color:var(--lb-accent)}" +
      ".lb-savenote:hover{border-color:var(--lb-accent);color:var(--lb-accent)}" +
      ".lb-inputbar{display:flex;gap:6px;align-items:flex-end}" +
      ".lb-input{flex:1;resize:none;min-height:30px;max-height:120px;border:1px solid var(--lb-border);border-radius:8px;padding:6px 8px;background:var(--lb-input);color:var(--lb-text)}" +
      ".lb-send{border:0;border-radius:8px;padding:6px 12px;background:var(--lb-accent);color:#fff;cursor:pointer}" +
      ".lb-send:disabled{opacity:.5}" +
      ".lb-footer{color:var(--lb-muted);font-size:11px;display:flex;justify-content:space-between;gap:8px}" +
      ".lb-conv{display:flex;flex-direction:column;gap:8px}" +
      ".lb-progress{border-top:1px solid var(--lb-border);padding-top:8px;display:flex;flex-direction:column;gap:6px}" +
      ".lb-conv-head,.lb-progress-head{font-size:11px;color:var(--lb-muted);font-weight:600}" +
      ".lb-tasks{display:flex;flex-direction:column;gap:6px;max-height:180px;overflow-y:auto}" +
      ".lb-task{border:1px solid var(--lb-border);border-radius:8px;padding:6px 8px;background:var(--lb-assistant)}" +
      ".lb-task-head{font-weight:600;font-size:12px;margin-bottom:4px}" +
      ".lb-task-model{font-size:11px;color:var(--lb-muted);margin-bottom:2px}" +
      ".lb-task-line{font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-word}" +
      ".lb-task-summary{font-size:11px;margin-top:4px;color:var(--lb-text)}" +
      ".lb-task-running .lb-task-head{color:var(--lb-accent)}" +
      ".lb-task-done .lb-task-head{color:#2a7}" +
      ".lb-task-fail .lb-task-head{color:#c33}" +
      ".lb-task-waiting .lb-task-head{color:var(--lb-muted)}" +
      ".lb-task-head{display:flex;align-items:center;justify-content:space-between;gap:6px}" +
      ".lb-task-cancel{border:1px solid var(--lb-border);background:transparent;border-radius:6px;padding:1px 8px;cursor:pointer;color:var(--lb-muted);font-size:11px;margin-left:auto}" +
      ".lb-task-cancel:hover{border-color:#c33;color:#c33}" +
      ".lb-task-cancel-all{align-self:flex-start;border:1px solid var(--lb-border);background:transparent;border-radius:8px;padding:3px 10px;cursor:pointer;color:var(--lb-muted);font-size:11px}" +
      ".lb-task-cancel-all:hover{border-color:#c33;color:#c33}";
  }
};

// ---- AOM 顶层生命周期钩子 ----
async function startup(data, reason) {
  try { await LitBridge.startup(data, reason); } catch (e) {
    Zotero.debug("[LitBridge] startup-catch: " + String(e));
  }
}
function shutdown(data, reason) { try { LitBridge.shutdown(data, reason); } catch (e) {} }
function install(data, reason) { LitBridge.install(data, reason); }
function uninstall(data, reason) { LitBridge.uninstall(data, reason); }
function onMainWindowLoad(params) { try { LitBridge.onMainWindowLoad(params); } catch (e) {} }
function onMainWindowUnload(params) { LitBridge.onMainWindowUnload(params); }

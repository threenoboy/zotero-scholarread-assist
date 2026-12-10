// ScholarRead Assist 默认偏好（默认分支）。
// Zotero 7/10 标准位置：插件根目录 prefs.js，安装/启用及每次启动时读取。
// 对话默认模型 / 翻译提炼模型（对应内嵌注册表中的 provider 名）
pref("extensions.litbridge.defaultLlm", "deepseek");
pref("extensions.litbridge.translateLlm", "deepseek");
// 各场景单独默认模型；留空 = 回退到兜底模型 defaultLlm
pref("extensions.litbridge.chatLlm", "");
pref("extensions.litbridge.paperLlm", "");
pref("extensions.litbridge.libraryLlm", "");
pref("extensions.litbridge.digestLlm", "");
pref("extensions.litbridge.tagLlm", "");
// 期刊订阅判定模型；是否同时按刊名检索 arXiv
pref("extensions.litbridge.watchLlm", "");
pref("extensions.litbridge.judgeLlm", "");
pref("extensions.litbridge.wikiLlm", "");
pref("extensions.litbridge.wikiSearchApiUrl", "");
pref("extensions.litbridge.wikiSearchApiKey", "");
pref("extensions.litbridge.watchIncludeArxiv", true);
// Crossref 元数据通道：按 ISSN 拉取题录，覆盖无公开 RSS 的 SAGE / Wiley / IEEE 等刊
pref("extensions.litbridge.watchCrossrefEnabled", true);
// 「最近新增」模式 Crossref 回溯天数；「历史回填」模式回溯年数与每刊条数上限
pref("extensions.litbridge.watchRecentDays", 30);
pref("extensions.litbridge.watchRecentMaxPerFeed", 50);
pref("extensions.litbridge.watchBackfillYears", 5);
pref("extensions.litbridge.watchBackfillMaxPerFeed", 500);
pref("extensions.litbridge.watchArxivMax", 15);
pref("extensions.litbridge.watchTreeContextMaxChars", 3000);
pref("extensions.litbridge.watchAbstractMaxChars", 8000);
pref("extensions.litbridge.watchFetchTimeoutSec", 45);
// 订阅判定批量：每批条数上限；单批送入模型的字符预算（超出自动拆小批）
pref("extensions.litbridge.watchJudgeBatchSize", 50);
pref("extensions.litbridge.watchBatchMaxChars", 15000);
// 订阅 / 树 / 同义规则配置（JSON 或文本；留空回退随包种子）
pref("extensions.litbridge.synonymRulesJson", "");
pref("extensions.litbridge.journalTableJson", "");
pref("extensions.litbridge.journalDirections", "");
pref("extensions.litbridge.journalStateJson", "");
pref("extensions.litbridge.treeSpecJson", "");
pref("extensions.litbridge.treeExportCollections", "");
// 默认对话模式：chat=闲聊（无文献材料） / paper=单篇全文 / library=库级检索
pref("extensions.litbridge.defaultMode", "chat");
// 发送快捷键：enter=回车发送（Shift+Enter 换行） / ctrl=Ctrl+Enter 发送
pref("extensions.litbridge.sendKey", "enter");
pref("extensions.litbridge.autoScroll", true);
pref("extensions.litbridge.confirmWrite", true);
pref("extensions.litbridge.showCitations", true);
pref("extensions.litbridge.autoJumpOnDone", false);
// 笔记视图内嵌 AI 面板是否默认折叠（折叠后把面积让给笔记编辑器）
pref("extensions.litbridge.notePanelCollapsed", false);
// 会话历史是否追加写入本地日志文件（仅留痕，重启/新对话不自动续聊）
pref("extensions.litbridge.persistHistory", true);
pref("extensions.litbridge.historyLimit", 20);
// 提炼核对轮数（0=不核对，直接出初稿）；单次送入材料字符硬上限
pref("extensions.litbridge.rounds", 1);
pref("extensions.litbridge.maxChars", 120000);
// 翻译是否强制覆盖已有译文；库级检索每条词返回条数上限
pref("extensions.litbridge.translateForce", false);
pref("extensions.litbridge.libraryLimit", 8);
// 插件数据目录（历史/日志/临时）；相对路径相对 Profile 解析，填绝对路径直接使用
pref("extensions.litbridge.dataDir", "scholarread-assist");
// 关键词：策略 rule-first=规则优先 LLM 兜底 / rule-only=仅规则 / llm-only=仅模型；单篇上限
pref("extensions.litbridge.keywordStrategy", "rule-first");
pref("extensions.litbridge.keywordMax", 8);
// 提炼稿字数上限；对话温度（字符串存，运行时解析为浮点）
pref("extensions.litbridge.digestMaxChars", 2000);
// 已废弃：翻译固定为简体中文；保留该键仅兼容旧配置，插件不再读取。
pref("extensions.litbridge.translateTarget", "zh-CN");
pref("extensions.litbridge.chatTemperature", "0.2");
// 批量写条目间隔（毫秒）；思考过程默认展开；标签合并后规范名统一小写
pref("extensions.litbridge.batchDelay", 60);
pref("extensions.litbridge.reasoningExpanded", false);
pref("extensions.litbridge.mergeLowercase", false);
// 期刊分组门槛：范围内该期刊文章数达到该数量即在根分组下按期刊建组
pref("extensions.litbridge.journalMinCount", 10);
// 数据集切块：单块字符上限、尾部短块并入上一块的阈值；是否导出全文缓存层
pref("extensions.litbridge.chunkMaxChars", 600);
pref("extensions.litbridge.chunkMinChars", 120);
pref("extensions.litbridge.includeFulltext", true);
// 节点整理：范围模式 full=父节点全量 / incremental=仅上次判定后新增 / keyword=按节点关键词预筛
pref("extensions.litbridge.treeScopeMode", "full");
// 排除合集名名单（逗号 / 分号分隔）：名单内合集及其子合集的条目不进入判定域
pref("extensions.litbridge.treeExcludeCollections", "");
// 判定后是否自动生成节点综述；关闭后通过右键菜单手动触发
pref("extensions.litbridge.treeAutoSummary", true);
// 存疑条目是否读取全文后二次强制判定
pref("extensions.litbridge.treeFulltextUncertain", true);
// 归属写回后是否依据成员与标签自动刷新节点关键词
pref("extensions.litbridge.treeAutoRefreshKeywords", true);
// 研究树是否仅纳入学术类型条目（期刊/会议/学位论文/预印本/图书/章节/报告/专利）
pref("extensions.litbridge.treeAcademicOnly", true);
// 数据集重建方式：full=默认，清空原料与派生后全量重建；incremental=增量对账（坏/缺才重写）；verify=逐条校验健康度，坏或缺才重写
pref("extensions.litbridge.datasetRebuildMode", "full");
// 翻译前中文占比阈值（百分数 10–90）：标题/摘要任一中文占比超过该值即视为中文条目，跳过翻译
pref("extensions.litbridge.cnRatioThreshold", 50);
// 模型注册表覆盖 JSON（留空 = 使用插件内嵌注册表；格式同 llm_providers.json）
pref("extensions.litbridge.providersJson", "");
// 首启说明版本标记：与当前版本一致则不再重建
pref("extensions.litbridge.readmeVersion", "");
pref("extensions.litbridge.debug", false);
// 提示词定制：留空 = 使用内置默认；标 JSON 的判定类须保留约定的输出结构，改坏会导致结果解析失败
pref("extensions.litbridge.promptPaper", "");
pref("extensions.litbridge.promptFree", "");
pref("extensions.litbridge.promptLib", "");
pref("extensions.litbridge.promptGen", "");
pref("extensions.litbridge.promptCritic", "");
pref("extensions.litbridge.promptEdit", "");
pref("extensions.litbridge.promptTitleTranslate", "");
pref("extensions.litbridge.promptAbstractTranslate", "");
pref("extensions.litbridge.promptKeyword", "");
pref("extensions.litbridge.promptMerge", "");
pref("extensions.litbridge.promptWatchTitle", "");
pref("extensions.litbridge.promptWatchAbs", "");
pref("extensions.litbridge.promptTreeJudge", "");
pref("extensions.litbridge.promptTreeSummary", "");
pref("extensions.litbridge.promptTreeKeywords", "");
pref("extensions.litbridge.promptWiki", "");
// 各动作温度（字符串存，运行时解析浮点）
pref("extensions.litbridge.digestTemperature", "0.2");
pref("extensions.litbridge.translateTemperature", "0");
pref("extensions.litbridge.tagJudgeTemperature", "0.1");
pref("extensions.litbridge.summaryTemperature", "0.2");
// 树判定每批条数；综述字数上限；打标送入正文长度；模型请求超时秒数
pref("extensions.litbridge.judgeBatchSize", 5);
pref("extensions.litbridge.summaryMaxChars", 500);
pref("extensions.litbridge.wikiEvidenceLimit", 5);
pref("extensions.litbridge.wikiMaxChars", 3000);
pref("extensions.litbridge.keywordBodyChars", 6000);
pref("extensions.litbridge.requestTimeoutSec", 180);

/**
 * 随包内置的“种子”配置（同义词 / 期刊源 / 研究方向 / 研究树）。
 *
 * 这些都属于个人课题配置，不应作为分发包的默认内容，因此这里默认全部留空。
 * 本机已有的配置保存在偏好中，首次启动之后不再回写种子，升级或重装都不会覆盖。
 * 各字段结构与填写示例，见 Zotero 设置页对应区块的格式说明。
 */

this.LIT_SEED = {
  // 同义词规则：{ 规范词: [别名, 近义词, ...] }
  synonyms: {},
  // 期刊 / 预印本订阅源：[{ query, name, journal, url }]
  feeds: [],
  // 研究方向画像（自由文本，一行一个方向）
  directions: "",
  // 分层关键词（预留字段，当前版本未使用）
  layerKeywords: {},
  // 研究树规格（任意深度嵌套，root.children 可递归）：
  // {
  //   "view": "视图名",
  //   "root": { "name": "根节点名", "description": "描述", "include": ["根关键词"],
  //     "children": [ { "name": "子节点", "description": "…", "include": ["关键词"], "children": [] } ] }
  // }
  treeSpec: {}
};
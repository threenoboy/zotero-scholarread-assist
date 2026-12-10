# ScholarRead Assist 本地化（中文）
# 契约：区块标题 / 菜单项标签均用 .label 属性形式（XUL menu/menuitem 的标签读 label 属性，
#       不读 textContent）；占位符用 .placeholder。两类不可混改。
lit-explain-header =
    .label = ScholarRead Assist
# 插件子菜单顶层标签（工具菜单 / 右键菜单聚合入口）
lit-menu-root =
    .label = ScholarRead Assist
# 右键菜单：只挂单条目动作
lit-menu-summarize =
    .label = 获取 AI 提炼
lit-menu-translate =
    .label = 翻译标题/摘要
lit-menu-tag =
    .label = 关键词打标
lit-menu-batch-tag =
    .label = 批量关键词打标（未处理条目）
lit-menu-group-tag =
    .label = 分组：未打关键词
lit-menu-group-translate =
    .label = 分组：未翻译标题/摘要
lit-menu-group-digest =
    .label = 分组：未 AI 提炼
lit-menu-group-human-note =
    .label = 分组：无人类笔记
lit-menu-group-all =
    .label = 分组：对账全部特殊分组
lit-menu-group-journal =
    .label = 分组：按期刊（达门槛篇数）
lit-menu-tag-merge =
    .label = 标签合并（LLM 归并同义标签）
lit-menu-watch =
    .label = 期刊订阅导入（RSS + arXiv）
lit-menu-watch-recent =
    .label = 期刊订阅导入 · 最近新增
lit-menu-watch-full =
    .label = 期刊订阅导入 · 历史回填（Crossref）
lit-menu-tree-build =
    .label = 按规则建研究树
lit-menu-tree-judge =
    .label = AI 判定节点归属
lit-menu-tree-summary =
    .label = 手动生成节点综述
lit-menu-tree-keywords =
    .label = 刷新节点关键词
lit-menu-tree-judge-all =
    .label = AI 判定整树归属（全局）
lit-menu-tree-summary-all =
    .label = 整树生成节点综述（全局）
lit-menu-tree-keywords-all =
    .label = 整树刷新节点关键词（全局）
lit-menu-dataset-build =
    .label = 维护知识库数据集（导出原料与切块）
lit-area-chat = ScholarRead Assist · AI 对话区
lit-area-progress = ScholarRead Assist · 进度区

# 面板模式与控件
lit-mode-chat = 闲聊
lit-mode-paper = 单篇
lit-mode-library = 库级
lit-mode-wiki = 百科
lit-new-chat = 新对话
lit-send = 发送
lit-placeholder =
    .placeholder = 问点什么…
lit-thinking = 思考中…
lit-offline = 云端模型连接失败：请检查网络，或在设置页核对模型端点与密钥
lit-hint-chat = 通用对话：不附带文献材料，模型按自身知识回答。
lit-hint-paper = 选中一篇文献，基于本篇摘要、提炼稿与完整全文作答。
lit-hint-library = 基于全库（或当前分组）检索相关段落，带出处作答。
lit-hint-wiki = 输入名词 / 概念 / 原理，检索外部公开资料后撰写百科式介绍。
lit-evidence = 出处
lit-act-summarize = 提炼本篇
lit-act-translate = 翻译本篇
lit-act-tag-kw = 关键词打标

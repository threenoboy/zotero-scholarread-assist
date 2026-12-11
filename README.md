# ScholarRead Assist · Zotero AI 文献阅读助手

一个跑在 Zotero 内部的 AI 文献助手插件：侧栏对话、单篇提炼 / 翻译 / 打标、批量整理、期刊订阅导入、研究主题树与知识库数据集导出；另附一个可选的只读文献库 MCP server，供外部 AI 客户端检索你的文献库。

- 插件版本：**1.0.0**
- 插件 ID：`zotero-scholarread-assist@threenoboy.github.io`
- 兼容性：Zotero `7.0.0` – `10.0.*`（10.x 实测）
- 插件本体不依赖 Python / Node / 本地模型；外接 MCP server 时需要本机 Python 3（纯标准库，无第三方依赖）

## 功能概览

| 类别 | 能力 |
| --- | --- |
| 对话 | 闲聊 / 单篇 / 库级 / 百科 四种模式；库级回答带条目出处引用 |
| 单条目 | AI 提炼稿（存为子笔记）、标题与摘要翻译写回、关键词打标 |
| 批量 | 全库或当前分组批量打标；状态分组、期刊分组；标签同义合并 |
| 整理 | RSS / arXiv / Crossref 订阅导入；研究主题树归属判定与节点综述 |
| 数据集 | 导出分层切块的文献原料到本地 `dataset/`，供 MCP 只读检索 |

更完整的入口、设置项对照与故障排查见 [`docs/使用说明.md`](docs/使用说明.md)；作者对 AI 辅助科研文献阅读的思考附记见 [`docs/附-AI文献辅助思考.md`](docs/附-AI文献辅助思考.md)。

## 普通用户：从 Release 安装

1. 在右侧 Releases 下载最新版 `zotero-scholarread-assist@threenoboy.github.io.xpi`。
2. Zotero 中打开 **工具 → 附加组件**，右上角齿轮 → **从文件安装插件…**，选中该 `.xpi`，按提示重启。
3. 在插件设置页填入你自己的 OpenAI 兼容模型 API Key（包内只内置 DeepSeek 骨架，**不带密钥**）。

> Zotero 默认不强制校验插件签名，未签名 `.xpi` 可直接从文件安装；常规方式报不兼容时，可按使用说明 3.3 节兜底放入 Profile 的 `extensions` 目录。

## 目录结构

```
zotero-scholarread-assist/
├── src/                  # 插件源码（xpi 由此目录打包）
│   ├── manifest.json      # 插件清单（版本、兼容性、ID）
│   ├── bootstrap.js      # 插件主体逻辑
│   ├── prefs.js
│   ├── chrome.manifest
│   ├── content/          # 设置页、进度页、课题配置种子
│   ├── defaults/preferences/
│   └── locale/            # en-US / zh-CN 文案
├── mcp/
│   ├── server.py         # 只读文献库 MCP server（stdio，纯标准库）
│   └── README.md         # MCP 接入配置与工具说明
├── docs/
│   ├── 使用说明.md
│   └── 附-AI文献辅助思考.md
├── pack-xpi.ps1          # 从 src/ 打包 xpi 到 release/
├── update.json            # 更新清单（manifest 的 update_url 指向它，Mozilla 风格）
├── .gitignore
└── README.md
```

## 从源码打包

Windows PowerShell 7：

```powershell
pwsh -NoProfile -File pack-xpi.ps1
```

产物输出到 `release/zotero-scholarread-assist@threenoboy.github.io.xpi`（`release/` 与 `*.xpi` 已被 `.gitignore` 排除，二进制随 Release 附件分发，不进版本库）。

## MCP server

`mcp/server.py` 不直连 `zotero.sqlite`，只读插件导出的 `dataset/` 目录；可用环境变量 `LIT_DATASET_DIR`、`ZOTERO_PROFILE_DIR` 指定数据位置。接入步骤与 10 个检索工具见 [`mcp/README.md`](mcp/README.md)。

## 隐私与数据边界

- 仓库与发布包**不含任何模型 API Key**；密钥只保存在使用者本机的 Zotero 偏好中。
- **不含个人课题配置**：订阅源表、研究方向画像、研究树规格、同义词规则、本地数据集、手写笔记均不随包分发，由使用者首次使用后在本机自行配置。
- 本机个人数据、备份文件、密钥留档已在 `.gitignore` 中排除。

## 更新清单

`src/manifest.json` 里的 `update_url` 指向仓库根目录的 `update.json`。Zotero 解析插件清单时**要求该字段存在**，即使暂时不推送自动更新也要保留这个链接；是否真正提示更新，取决于清单里有没有对应版本的条目。发布新版时：

1. 重新计算新 xpi 的 SHA-256，替换 `update_hash`；
2. 把 `update_link` 换成 Release 附件直链；
3. 确认 `update_url` 的 raw 路径分支名（`main`/`master`）与仓库默认分支一致。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
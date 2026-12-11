# 发布指引（维护者）

本仓库源码即插件与 MCP 的唯一发布基准；`release/` 与 `*.xpi` 不进版本库，二进制走 GitHub Release 附件。

## 发版前自检

1. `src/manifest.json` 版本号、`strict_min_version` / `strict_max_version` 与实际测试版本一致，不虚标更高的大版本上限。
2. 全库搜索无残留：`sk-` 密钥、本机绝对路径、`localhost`、个人源表 / 数据集 / 手写笔记、`*.bak`。
3. `src/content/seeds.js` 课题配置为空；模型注册表 `api_key` 为空。
4. 文档（`docs/使用说明.md`、`mcp/README.md`）与代码设置项、工具名、默认值一致。
5. 打包并校验：

```powershell
pwsh -NoProfile -File pack-xpi.ps1
(Get-FileHash release\zotero-scholarread-assist@threenoboy.github.io.xpi -Algorithm SHA256).Hash
```

## 方式一：网页直接上传（本机不装 git）

1. 打开空仓库页面 → **Add file → Upload files**。
2. 把本目录（`github-repo`）里的**全部内容**拖入上传区（含 `src/`、`mcp/`、`docs/`、`.gitignore`、`LICENSE`、`README.md` 等；子目录结构会保留）。
3. 底部填写提交信息 `chore: ScholarRead Assist 1.0.0`，点 **Commit changes**。

> 网页上传时 `.gitignore` 等点开头文件也会随文件夹一起上传；若漏传，单独用 **Add file → Create new file** 建同名文件贴入内容。

## 方式二：Git CLI（以后装了 git 可用）

```bash
cd E:/ZoteroPortable/github-repo
git init
git add .
git commit -m "chore: ScholarRead Assist 1.0.0"
git branch -M main
git remote add origin https://github.com/<OWNER>/zotero-scholarread-assist.git
git push -u origin main
```

## 打 Release 挂 xpi

1. 仓库页 → **Releases → Draft a new release**；Tag 填 `v1.0.0`，标题 `v1.0.0`。
2. 把打包出的 `.xpi` 拖入附件；说明写清兼容性 `7.0.0 – 10.0.*`、需要自备模型 Key。
3. 发布后复制附件直链，回填 `update.json`：
   - `update_link` 改为该 Release 附件直链；
   - `update_hash` 填本次 xpi 的 `sha256:<哈希>`；
   - `manifest.json` 的 `update_url` 已指向该 JSON 的 raw 直链；若默认分支不是 `main`，同步改分支名。

## 后续发版

重复「发版前自检 → 打包 → 改版本号与 `update.json` → 打新 Tag Release」。
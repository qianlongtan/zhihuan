# 知幻 · PDF 划词翻译

左边读 PDF，鼠标选中就翻译，右边出译文；也可以切到右侧「输入」标签页直接输入文字翻译。可同时接入多家翻译服务，密钥只存在本机。

> 当前版本 **v2027-01-01.2** · [更新日志](CHANGELOG.md)

> **完全免费，下载即用。** 内置 **B站 Index-Translate** 公共翻译接口——不用注册、不用申请 API Key、不花一分钱，装好打开就能翻译。想换更强的模型时，再填自己的密钥。

![界面](docs/screenshot.png)

## 本次更新（2027-01-01）

- **输入翻译独立成「输入」标签页**：与「翻译 / 笔记 / 问答」并列，不再和划词翻译挤在一个面板里。输入英文或其他文字后稍作停顿（约 0.45 秒）会自动翻译，也保留「翻译」按钮和 `Enter` 立即翻译（`Shift+Enter` 换行）；流式译文、复制、清译文、重译齐全；划词与输入各自保留结果，切换服务商/语言只重译当前标签页的内容；空输入或超过 20000 字符会有提示。
- **输入框高度减半**：「输入」页的输入框从 4 行改为 2 行（约 56px），给译文留出更多空间。
- **换文献自动清空问答**：打开新 PDF 时重置对话历史、输入框和全文缓存，不再串上一篇的记录。
- **问答支持三档上下文**：选中 / 当前页 / 全文，默认自动，没选中就退到当前页。
- **新增「清译文」按钮**：换服务商时只清右侧译文、保留原文，从空白处重新翻译。
- **体积减半**：后端改用 Starlette，依赖 19 → 11；pdf.js 删掉无用文件，16MB → 4.4MB。压缩包 **2.7MB**。
- **修复切换服务商后译文追加**：旧流式响应不会再写进结果框。
- **修复 Edge 缓存**：前端资源带版本号，服务端不再回 304，旧模块不可能被复用。
- **顶栏版本号**：`v2027-01-01.2 · p2027-01-01.2`，`pOLD` 表示面板文件是旧的。

## 快速开始

```bash
git clone https://github.com/qianlongtan/zhihuan.git
cd zhihuan
./start.sh          # 首次运行会自动建虚拟环境并装依赖
```

浏览器会自动打开 `http://127.0.0.1:8765`。拖入一个 PDF 即可。

首次打开默认就是 **B站 Index-Translate**：完全免费、无需任何密钥，选一个 PDF 就能开始划词翻译。想换智谱、火山、小牛、百度等服务商，进右上角「设置」填自己的密钥即可，顶栏随时切换。

## Windows 上运行

1. 装 [Python 3.10+](https://www.python.org/downloads/)，安装时勾选 **Add python.exe to PATH**。
2. 双击 **`start.bat`**。
3. 首次会自动建环境、装依赖（约 10MB，一两分钟），之后每次双击直接启动并打开浏览器。

不需要 Node/npm，PDF.js 已随包附带；也不用开命令行，双击即可。启动后黑窗口别关，关掉就等于退出程序。

如果把整个文件夹从 Linux 拷到 Windows，`start.bat` 会发现 `.venv` 是 Linux 的，自动改用 `.venv-win`，不会冲突。

复制后如果界面还是旧版（没有「输入 / 问答」标签、切换服务商后译文接在旧译文后面、问答点不开），先看顶栏产品名后面那行小版本号：**不是 `v2027-01-01.2 · p2027-01-01.2` 就说明浏览器加载的还是旧文件**（`p` 后面的数字由 `panel.js` 自己打印，显示 `pOLD` 就是译文面板还是旧版，会变红提示）。修复方式是先把 Windows 上的旧 `zhihuan` 文件夹整个删掉，再把最新文件夹整个复制过去（复制时选「全部替换」），最后关掉黑窗口重新双击 `start.bat`。

Edge 有时会把旧的 ES module 一直留在缓存里，连 Ctrl+F5 都不换。新版本给所有前端脚本的 URL 加了 `?v=版本号`，并让服务端对静态文件忽略条件请求（不再回 304），旧缓存因此不可能再被复用；换版本后正常刷新即可。

如果你用的是打包好的 `知幻.exe`：exe 把前端文件打进了自己内部，替换外面的 `static` 文件夹**不会生效**，必须用新版重新打包（见下）。

不想装 Python 的话，可以再打包成单文件 `知幻.exe`（需要额外做一次构建，见下）。

### 打包成 exe（可选）

先按上面的方式成功启动过一次（依赖已装好），然后任选一种：

- **双击 `build.bat`**（推荐，不用敲命令）
- PowerShell：`.\start.bat --build`
- cmd：`start.bat --build`

> PowerShell 不会从当前目录加载命令，必须写 `.\start.bat`；直接输入 `start.bat` 会报「无法将 start.bat 项识别为 cmdlet」。双击文件、或在 cmd 里执行则不需要这个前缀。

会生成 `dist\Zhihuan\Zhihuan.exe`，之后不再需要 Python，直接把 `dist\Zhihuan` 整个文件夹拷走即可（首次运行会在旁边生成 `data\` 存配置和缓存）。

注意：exe 会把 `static` 前端打进自己内部，之后单独替换外面的 `static` 文件夹不会生效，改了前端必须重新打包。


## 支持的翻译服务

| 服务 | 需要 | 说明 |
|---|---|---|
| **B站 Index-Translate** | **无需密钥** | **完全免费、无需注册，下载即用**；2B/9B/35B 三档可选，约 0.6–2s |
| 硅基流动 SiliconFlow | API Key | 聚合平台，混元 MT 翻译模型约 0.6s；Qwen 系有免费额度 |
| 书生端砚 | API Key | `discovery-api.intern-ai.org.cn`，Sage-A1.5 翻译模型，约 0.9s |
| 智谱 GLM | API Key | OpenAI 兼容，`glm-4-flash` 有免费额度 |
| 讯飞星辰 MaaS | APIKey | OpenAI 兼容，模型 ID 见控制台模型广场 |
| 小牛翻译 | API Key（可选 AppId） | 有 AppId 走新版 v2 签名接口，否则走旧版 |
| 火山翻译 | AccessKey + SecretKey | 需先在控制台开通机器翻译 |
| 讯飞星火 HTTP | APIKey + APISecret | `spark-api-open.xf-yun.com`，无需 APPID，Lite 免费 |
| 讯飞星火（WebSocket） | APPID + APIKey + APISecret | 控制台三件套齐全时可用，流式 |
| 百度翻译 | APP ID + 密钥 | `fanyi-api.baidu.com`，免费版 1 QPS，超长自动按句切块 |
| 自定义 OpenAI 兼容 | Base URL + Key + 模型 | DeepSeek、Kimi、硅基流动、OneAPI、本地 Ollama / vLLM |

多个服务可以同时填好密钥，顶栏随时切换，不用重复输入。

## 功能

- 连续滚动阅读，长文档按需渲染（不会一次画几百页）
- 划词即译，流式输出；支持整页翻译
- **输入翻译**：右侧独立的「输入」标签页，直接输入文字翻译（Enter 提交，Shift+Enter 换行），不打开 PDF 也能用
- 「清译文」只清空右侧译文、保留上面的原文，换服务商后从空白处重新翻译；垃圾桶才是全清
- **AI 问答**：右侧「问答」tab，可切换「选中 / 当前页 / 全文」三种上下文，回答流式输出
- **划词高亮 + 备忘录**：4 种荧光笔颜色，可给任意高亮写笔记，右侧「笔记」tab 汇总全文标注
- **Ctrl+S 保存回 PDF**：把高亮/便签写成真实的 PDF 注释（`/Highlight`、`/Text`），Acrobat、Edge、macOS 预览都能看到
- PDF 断行、断词连字符自动合并（`inter-\nnational` → `international`），中文之间不会留空格
- 翻译结果本地缓存（SQLite），同一句不重复计费
- 设置页每家服务可单独「测试连接」，直接看到耗时和返回样例
- 面板宽度、缩放、自动翻译开关会记住
- 顶栏显示 `v… · p…` 版本号，一眼看出浏览器加载的是不是最新前端

## 密钥与隐私

- 配置保存在 `data/config.json`，文件权限 `600`，只在本机。
- 翻译时文本会发给你选中的那家服务商，不经过任何第三方服务器。
- 本程序没有账号体系，也不联网上报任何数据。

## 标注与备忘录

划选文字后，选区旁会出现小工具条：4 个颜色圆点 = 直接高亮，「笔记」= 高亮并写备忘录。点击已有高亮可以改色、改笔记或删除。

- **自动存本地**：标注实时写进浏览器 IndexedDB，关掉再打开同一个 PDF 会自动恢复（即使你从不按 Ctrl+S）。
- **Ctrl+S 保存**：
  - Chrome / Edge：通过文件句柄**直接覆盖原 PDF**（第一次打开文件时浏览器会请求一次写入授权）。
  - Firefox / 其他浏览器：浏览器不允许网页写磁盘，Ctrl+S 会导出 `原名-标注.pdf` 副本。
  - 拖拽进来的文件没有写入句柄，也走导出。
- 写回时会保留 PDF 原有内容与链接，注释是可编辑的真实注释（不是图片），不会破坏原文。
- 保存始终基于「打开时的原始字节」重建，**反复保存不会让高亮叠加**；删掉标注再保存，文件里也会一并清除。

## AI 问答

右侧第三个 tab。选中一段文字后直接提问（「这段话是什么意思」「作者用了什么方法」「术语 attention 是什么」），回答流式输出。

- 上下文有三种范围，问答面板顶部可切换：**选中**（默认，自动：有选中用选中，没选中退回当前页）、**当前页**（强制整页）、**全文**（整篇，超过 3 万字截断）。
- 支持问答的服务商：讯飞星火（HTTP / WebSocket）、智谱 GLM、硅基流动、书生端砚、B站 Index-Translate、讯飞星辰 MaaS、自定义 OpenAI 兼容。
- 小牛 / 火山 / 百度是传统机翻接口，不支持问答，切到它们时面板会提示你换服务商。
- 单条回答上限约 300 字；历史不持久化，刷新页面即清空。

## 一些坑

**扫描件翻不了。** PDF 里必须有文字层（能在网页上选中文字）。纯图片扫描的 PDF 需要先 OCR（比如 `ocrmypdf`），本项目不含 OCR。

**返回 401 / 100009 InvalidAccessKey。** 密钥不对，或火山账号没开通机器翻译服务。火山需要在「机器翻译」控制台开通后再用。

**企业代理。** 本程序直连各服务商，不读取系统代理环境变量。如果你在内网必须走代理，需要在 `backend/adapters/*.py` 里把 `trust_env=False` 改成 `True`。

**长文本超出限制。** 单次请求文本上限 20000 字符，划词场景足够；整页翻译会自动拼成一段。

## 目录结构

> 前端依赖（PDF.js / pdf-lib）已全部内置在 `static/vendor/`，运行时不需要 `node_modules`。
> `package.json` 仅记录版本，想重新下载依赖时执行 `npm i` 即可。

```
zhihuan/
├── start.sh / start.bat   # 一键启动（Windows 用 start.bat）
├── build.bat              # 一键打包 exe
├── run.py                 # 起服务 + 开浏览器
├── requirements.txt       # 4 个直接依赖，共 11 个包
├── backend/
│   ├── main.py            # HTTP 接口（Starlette）
│   ├── config.py          # 设置与厂商字段定义
│   ├── cache.py           # SQLite 翻译缓存
│   ├── textprep.py        # PDF 文本清洗
│   └── adapters/          # 每家一个适配器
│       ├── base.py        # BaseAdapter / 翻译提示词
│       ├── openai_compat.py
│       ├── niutrans.py  volc.py  baidu.py
│       ├── spark.py  spark_http / duanyan.py
│       ├── siliconflow.py  index_translate.py
│       └── mock.py
├── tools/stamp.py         # 发版时给资源地址打版本号
├── data/                  # config.json / cache.db（运行时生成）
└── static/                # 前端 + 本地化 PDF.js（已精简到 4.4MB）
```

体积：压缩包 2.7MB；解压后程序本体约 7MB，首次启动自动下载依赖约 10MB。`.venv` / `.venv-win` 是自动生成的环境，传输或备份时不用拷。

## 发版

改完前端后把 `static/common.js` 里的 `APP_VERSION` 加一，然后运行：

```bash
python tools/stamp.py
```

它会给所有模块引用和 `index.html` 的资源地址统一打上 `?v=<版本号>`。忘了跑也不影响功能，只是浏览器可能还拿着上一个版本的缓存。

## 加一家新服务

1. 在 `backend/adapters/` 新建文件，继承 `BaseAdapter`，实现 `async def translate(self, text, src, tgt) -> str`（想流式再实现 `stream`）。
2. 在 `backend/adapters/__init__.py` 的 `REGISTRY` 里注册。
3. 在 `backend/config.py` 的 `PROVIDERS` 里加一条字段定义，设置页会自动出现这张卡片。

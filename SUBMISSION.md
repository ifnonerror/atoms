# Forma — ROOT AI Native 全栈工程师笔试（刘泽凯）

候选人：刘泽凯

## 在线体验

- Demo：https://revolution-firefox-medicaid-relocation.trycloudflare.com
- 源代码：https://github.com/ifnonerror/atoms

无需注册。首次访问会创建 30 天有效的匿名私有工作空间；清除 Cookie
后无法恢复匿名项目。

## 产品定位

Forma 是一个由 Agent 驱动的应用与演示文稿工作台。用户输入自然语言需求，
Agent 在隔离工作区内创建文件、运行确定性检查并提交版本，工作台随后执行
真实浏览器验收，将可交互结果嵌入独立预览来源。

Atoms 官方帮助中心说明，`Publish` 支持稳定公开链接或自定义域名，`Share`
支持导出文件、管理权限和分享链接。因此，本 Demo 不把“文件导出”描述为
Atoms 不具备的能力；本项目的差异化重点是 Agent 工具循环、宿主验收、版本
恢复和原生 PPTX 的定向编辑与可编辑导出。Atoms 是否支持同类原生 PPT 编辑
不作未经核验的推断。参考：<https://support.mgx.dev/en>。

完整主流程：

`需求输入 -> DSH Agent 工具循环 -> 生成源码 -> 浏览器验收 -> 保存版本 -> 隔离预览 -> 继续修改`

核心能力：

- 网页、工具和小游戏生成，支持真实交互、刷新恢复、源码查看和 ZIP 下载。
- 原生 PPTX 生成与修改，支持页面预览、选中内容后 AI 批注修改、版本恢复和可编辑 PPTX 下载。
- 版本化交付验收报告，可一键导出结构检查、浏览器证据、研究来源和 PPTX 交付信息。
- 深度研究模式，检索公开来源、抓取正文并把可引用证据注入后续产物。
- 不可变版本、失败保留旧版本、显式重试和匿名访客数据隔离。

## 实现思路与关键取舍

选择模块化单体而不是一开始拆分微服务，优先保证面试时间内主流程完整、
状态一致且容易复现。Fastify API、持久任务和 Agent Worker 共用一个代码库，
但通过 lease、claim、revision 和幂等键约束并发与重复提交。

Agent 使用官方 DSH SDK，模型自行决定文件工具和提交工具调用。宿主不把
“模型声称完成”当成成功：网页必须通过真实 Chromium 加载和交互检查，PPTX
必须通过结构、几何和导出检查，版本保存前还需要校验评论修改范围。

当前公网候选已切回官方 DeepSeek Anthropic Messages API，以保留火山免费
额度恢复后的可切换能力。DSH 与本机凭据代理之间保持 Anthropic Messages
协议；可选的火山接入会在代理层完成 Responses API 的文本、图片、工具调用、
工具结果和流式事件转换。真实 API Key 只存在于服务端进程环境，DSH 子进程
只拿到一次性代理 Token。

浏览器预览使用独立来源和 opaque iframe。生成的代码不能直接访问平台 API；
它只能通过带项目约束和限流的 `window.projectData` 能力完成 JSON 持久化。

## 技术栈

- Node.js 24、TypeScript、Fastify、React、Vite
- DSH Agent SDK、官方 DeepSeek Messages API、可选 Volcengine Ark Responses
- PostgreSQL 兼容存储（本地使用 PGlite，生产目标为 PostgreSQL）
- 本地文件对象存储（生产目标为私有 S3）
- Docker 命令隔离、Playwright/Chromium 浏览器验收
- `pptxgenjs` / `python-pptx` 和 OOXML 校验

## 已完成的验证

- `npm test`：170 个测试全部通过，零失败、零跳过。
- `npm run build`：TypeScript 与前端生产构建通过。
- 火山 Responses 真实工具调用通过，确认 `/api/v3/responses` 请求、
  `function_call` 流式事件和 DSH `tool_use` 映射可用。
- 使用火山模型完成一次真实网页生成并保存版本：
  - 项目：`7e542430-8a9b-4b9c-8402-acd22ada0248`
  - 版本：`666428f7-0dc4-4d76-8054-2e1a4cee4e73`
  - 产物：`index.html`、`app.js`、`styles.css`
  - 宿主 Chromium 主流程、刷新恢复和 390px 移动端检查通过。
- 生成应用独立预览可加载，按钮交互和页面控制台检查通过。
- 已保存项目连续 3 轮公网浏览器回归通过：按钮交互、刷新后持久化、
  源码读取、ZIP 下载、代码/检查记录切换、390px 移动端和访客隔离。
- 公网主站、健康检查和独立预览连续 5 轮探测均返回 HTTP 200。
- 火山额度不足时，界面会在约 3 秒内显示 HTTP 429 诊断、停止“任务进行中”
  状态、恢复输入框并提供“恢复需求以重试”。
- 切回官方 DeepSeek 后再次完成公网真实生成：
  - 项目：`4eb358ef-7e4b-405c-9f11-c98c29e8cc03`
  - 版本：`61b9983c-3db7-4dd8-adca-3d4af9abc9ee`
  - 浏览器控制台：无错误

## 当前范围与限制

- 当前公网 Demo 使用 Cloudflare Quick Tunnel 连接本机服务；机器离线或
  Tunnel 重启后地址可能变化。稳定域名需开通 Tailscale Funnel 后替换。
- 当前运行使用官方 DeepSeek；火山接入保留，但其面试免费额度已经返回
  HTTP 429。应用侧当前使用显式不计费预算模式，不能把未计量记录理解为
  零成本。
- 当前公开候选部署使用本地 PGlite 和文件存储。正式生产应切换到
  PostgreSQL、私有 S3 与独立解析服务，并配置持久备份和监控。
- 生成任意复杂全栈后端、外部网络运行、视频和多人协作不在当前范围内。
- 匿名项目绑定当前浏览器 Cookie，不提供注册、跨设备找回或团队权限。

## 继续投入时的优先级

1. 将运行状态、模型调用和错误率接入可观测性，并为免费额度增加硬预算。
2. 迁移到托管 PostgreSQL、私有对象存储和独立解析服务，消除单机依赖。
3. 扩大模板与一键起点，优先补产品落地页、看板、表单和教学演示模板。
4. 增加真实用户测试与视觉回归，重点验证 PPTX 在 PowerPoint 中的编辑一致性。
5. 再评估多人协作、分享权限和模板市场；这些能力不应先于核心生成稳定性。

## 本地运行

```powershell
npm ci
Copy-Item .env.example .env
docker build -t forma-agent-sandbox:local -f Dockerfile.sandbox .
npm run build
npm test
npm start
```

详细部署和模型配置见 [README.md](README.md) 与
[docs/model-integration.md](docs/model-integration.md)。

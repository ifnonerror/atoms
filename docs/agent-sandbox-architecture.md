# Agent 工作区与沙箱架构

本文描述当前实现，不把“接口存在”当成“能力已经验收”。真实证据与仍然缺失的部分分别列出。

## 目标边界

产品不是让浏览器根据模型 JSON 重建作品。每一次生成和修改都遵守同一条链路：

```text
客户端
  -> 输入需求 / 上传资料 / 查看进度
后端
  -> 保存附件和任务
  -> 创建带执行权 fencing 的异步任务
  -> 为任务准备独立工作区
  -> 分配容器沙箱
  -> 运行官方 DSH Agent
  -> 验收、打包、保存不可变版本
  -> 提供隔离预览、源码、选中内容修改上下文、下载
Agent 沙箱
  -> 查看任务和输入文件
  -> 创建/修改项目文件
  -> 安装显式 npm 依赖
  -> 运行构建
  -> 调用 host 浏览器检查
  -> 根据截图和运行错误修复
  -> workspace_submit 提交真实产物
```

## 两种真实工作区

### 网页、工具与游戏

```text
workspace/
  task.md
  inputs/
  project/
    index.html
    app.js
    styles.css
    package.json         # 可选
    dist/                # 可选，Vite 等构建结果
```

- 默认生成无需构建的原生 HTML/CSS/JS。
- 需要框架时，只能通过 `workspace_install` 安装模型明确列出的 npm 包；安装阶段禁用 lifecycle scripts。
- `workspace_build` 在无网络容器中执行 `npm run <script>`。
- 最终预览使用 `dist/index.html`，否则使用根目录 `index.html`。
- 源码 ZIP 同时保存源代码和构建产物；代码面板可读取、编辑并保存为新版本。
- `workspace_submit` 只在真实入口存在时成功。

### 演示文稿

```text
workspace-ppt/
  task.md
  sources.json
  template.pptx
  working.pptx
  inputs/
  assets/
  scripts/pptx_native.py
  final.pptx             # Agent 必须实际生成
```

- Agent 使用 `python-pptx` 直接克隆、创建和修改 PPTX。
- 有模板时保留母版、主题、版式；有历史 PPTX 时基于当前版本继续修改。
- PDF 原图和上传图片以真实文件放入 `assets/`，用户要求复用原始图表时必须嵌入这些文件。
- 保存前检查 OOXML 包、页数、外部引用、图形越界和明显的文字容量溢出。
- PowerPoint/LibreOffice 渲染逐页 PNG 作为页面预览和字段定位基础。
- 导出直接返回该不可变版本的原生 PPTX，不重新在客户端绘制。

## DSH Skill

演示任务挂载 `forma-presentation` DSH Skill。它参考官方 Presentations Skill 的模板遵循、写作质量、源图表、可编辑性和视觉检查原则，并适配 Forma 的持久文件工作区与 `python-pptx` 工具链。

- Skill 文件：`skills/forma-presentation/SKILL.md`
- DSH 插件：`dsh-skill`、`dsh-skill-filesystem`、`dsh-tool-skill`
- PPT 系统提示要求 Agent 首先调用 `skill` 工具加载 `forma-presentation`
- `dsh-repeat-tool-reminder` 会在 `workspace_run` 连续重复相同调用时注入纠偏提示

真实 SDK 冒烟测试已验证：Agent 调用 Skill 工具、读取指令、创建项目文件并成功 `workspace_submit`。

## 真实浏览器验收

host 在保存网页版本前运行 headless Chromium：

1. 启动静态服务器。
2. 注入受限的 `projectData` 测试桥。
3. 加载页面并收集 console、page error 和资源 404。
4. 对文本输入型应用执行填写、提交、可见结果和刷新恢复断言。
5. 对游戏识别开始/暂停控件，验证界面产生可观察变化。
6. 在 390×844 视口重新加载并截图，检查横向溢出。
7. 截图作为私有版本证据保存，可在“检查记录”中打开。
8. 保存失败时，把真实错误和桌面/移动截图重新交给 DSH 修复，最多两轮宿主修复。

检查记录只展示实际运行的检查。`checksFor` 的“未执行”占位不会和真实浏览器通过结果混在一起。

## 版本与数据

- 每次成功生成或手工保存都产生新的 version 和新的对象键。
- 网页版本保存源码 ZIP、入口、文件清单和预览 token。
- PPT 版本保存内容索引 JSON、原生 PPTX 和逐页预览图。
- 生成任务绑定 `base_version` 与 `base_revision`；提交时重新检查 fencing。
- 浏览器业务数据 `project_data` 不随代码版本回滚。
- `projectData` key 允许字母、数字、下划线、点、冒号和短横线，以支持生成应用常见的命名空间 key。

## OS 隔离

`FORMA_SANDBOX_MODE=process` 只用于本地开发，会继承 worker 的主机身份，不构成安全边界。

正式和当前本地验收使用：

```text
FORMA_SANDBOX_MODE=docker
FORMA_SANDBOX_IMAGE=forma-agent-sandbox:local
```

每次 Agent 命令启动临时容器：

- `--network none`（依赖安装阶段除外，见下）
- `--read-only` 根文件系统
- 仅把当前任务工作区挂载到 `/workspace`
- 非 root UID/GID `1000:1000`
- `--cap-drop ALL`
- `--security-opt no-new-privileges`
- 768MB 内存、1 CPU、128 PID
- 256MB `noexec` 临时目录

依赖安装使用独立工具，只允许显式 package spec，使用 `--ignore-scripts`；完成安装后，构建和 Agent 执行恢复无网络模式。

这不等于完整 microVM 或敌对多租户认证。正式部署仍需审查 Docker daemon 暴露面、宿主机加固、镜像供应链、网络策略、磁盘配额和滥用成本。

Windows 下官方 DSH runtime 通过一个仅代理 stdio 的启动器进入独立进程组。该启动器不参与 Agent 推理或工具调用，只避免用户在终端、测试进程或父服务生命周期中产生的 `CTRL_C_EVENT` 同时终止正在执行的 DSH 子进程。

## 已验证样本

- 真实 DSH + DeepSeek Flash 在 Docker 中创建文件、运行 Python 并读回结果。
- 真实 Agent 生成贪吃蛇页面，并在容器中完成初始版本。
- 浏览器验收真实执行开始/暂停、刷新、移动端截图和持久化 key。
- 真实 Agent 直接完成 3 页原生 PPTX，文字可编辑，图形和文字容量检查无错误。
- PPT 直接编辑保存为版本 2；导出后可用 `python-pptx` 重新打开。
- 网页源码面板可读取文件、保存为新版本并下载 ZIP；下载 ZIP 中的修改标记已核对。
- 完整测试套件：133 项通过，0 失败。

## 仍未声称完成

- 任意全栈应用、需要持久服务器的应用或任意 npm 包生态。
- 任意 PowerPoint 的像素级专业设计验收；当前是结构、容量和渲染证据，不等于设计评审。
- Docker 不可用时的生产级同等隔离。
- 公网正式部署、独立访客验收和 GitHub 源码发布。
- 视频、MCP、多人实时协作和复杂团队模式。

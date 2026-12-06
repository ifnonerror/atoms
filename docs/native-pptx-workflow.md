# 原生 PPTX Agent 工作流

演示文稿不再由模型提交页面 JSON、再由客户端统一重建。Agent 在真实文件中工作：

```text
上传 PPTX / PDF / 图片 / 文档
  -> 宿主复制模板、当前 PPTX、原件和可引用图片到一次性 workspace-ppt
  -> 官方 DSH 在 Docker 沙箱中读取 task.md / sources.json
  -> Agent 编写 Python 脚本并使用 python-pptx 修改 working.pptx
  -> Agent 保存 final.pptx
  -> 运行 OOXML、几何和文字容量检查
  -> workspace_submit
  -> 宿主用 PowerPoint/LibreOffice 渲染逐页 PNG
  -> PPTX、预览图和内容索引保存为新的不可变版本
```

## 输入

- `template.pptx`：选中的 PPTX 模板，或宿主创建的空白模板。
- `working.pptx`：当前版本；有历史版本时复制已保存的原生 PPTX。
- `inputs/`：原始附件和解析文本。
- `assets/`：PDF 页面图像、上传图片，以及 `sources.json` 中的稳定别名。
- `scripts/pptx_native.py`：宿主提供的检查/辅助脚本。

Agent 必须保留明确要求保留的母版、主题、版式和非目标页面。用户要求复用论文原图时，必须嵌入 `assets/` 中的原始文件，不能用形状或文字仿画。

## 验收

`validate` 检查：

- 1–30 页；
- 所有图形位于画布边界内；
- 文字容器容量，明显溢出会失败，临界拥挤会记录警告；
- OOXML 包结构、页数和关系；
- 不允许的活动内容、宏和外部引用；
- 逐页渲染数量与 PPTX 页数一致。

评论任务额外执行字段范围检查：

- 非目标页面、主题、顺序和字段不得变化；
- 至少一个目标字段必须实际变化；
- “只调整格式”或“只回复说明”不会保存为新版本。

## 手工编辑

网页中的“编辑与评论”可直接修改标题、正文、双栏正文、表格文字和演讲者备注。保存不调用模型，仍产生新的不可变 PPTX 版本。评论绑定当前版本和目标字段，可勾选后交给 Agent 定向修改。

当前不支持 PowerPoint 式任意拖拽/缩放/字体排版，也不导出为原生 PPTX 批注。复杂版式修改应通过普通需求交给 Agent。

# Blog 插件包

本组使用 DeepSeek Harness 的 `packages/<domain>/<package>` 布局，将 go
blog-agent 的博客主功能实现为可组合 Cordis packages：

- `blog`：领域模型、权限、标签、分页搜索、统计和 Hook；
- `blog-store-filesystem`：向后兼容的 Markdown 文件存储；
- `blog-store-memory`：测试与临时存储；
- `blog-web-ui`：登录、HTML、JSON API、Markdown 预览、分享和媒体；
- `blog-ai-summary`：可选 LLM 事件订阅者。

应用配置、启动入口、运行数据和端到端测试位于 `examples/08-blog`。

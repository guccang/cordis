# 08 - 博客系统：服务、事件与可插拔存储

## 1. 问题

一个博客系统需要 CRUD、搜索、持久化和 Web 页面，还要给 AI 摘要、统计、审计等后续能力留接入点。如果存储写死在业务服务里、AI 模块直接反向调用 HTTP 层，换存储会修改所有调用点，每增加一个观察者功能也会侵入核心模块。

原来的平铺目录把领域服务、存储实现、外围 consumer、运行入口和测试场景放在同一层。文件数量少时可以工作，但读者无法快速判断依赖方向，也很容易让 start 脚本直接依赖实现细节。

## 2. 方案

参考 `deepseek-harness` 的两个组织原则整理本案例：

1. 可复用逻辑进入 `src/`，按 Service / Provider / Consumer 职责分组。
2. 示例根目录只保留组合入口和文档；可执行验收场景进入 `tests/`；运行数据与源码分离。

```text
08-blog/
├── src/
│   ├── service/
│   │   ├── blog-store.ts    # BlogStore 存储能力定义
│   │   └── blog.ts          # 领域模型、事件与 BlogService
│   ├── providers/
│   │   ├── memory.ts        # 测试/演示存储
│   │   └── filesystem.ts    # Markdown 文件持久化
│   ├── consumers/
│   │   ├── web-ui.ts        # HTTP UI consumer
│   │   └── ai-summary.ts    # LLM 摘要 consumer
│   └── index.ts             # 08-blog 的公开导出面
├── tests/
│   └── scenario.ts          # 七幕可执行验收场景
├── data/
│   └── blogs/               # start.ts 使用的持久化数据
├── index.ts                 # run-all 兼容入口
├── start.ts                 # 浏览器应用组合入口
└── README.md
```

依赖方向保持单向：

- `service/blog-store.ts` 只定义存储能力，不包含任何存储策略。
- `service/blog.ts` 实现博客领域逻辑，只依赖 BlogStore 抽象。
- providers 只实现 `BlogStore`，可以独立替换为 SQLite、S3 或远程 API。
- consumers 只调用 `BlogService` 的公开 API，不知道存储实现。
- `src/index.ts` 是公开导出面，入口文件不跨目录抓取内部文件。
- `index.ts` 与 `start.ts` 负责组合插件，不承载领域逻辑。

具体能力采用 Cordis 插件机制实现：

1. `BlogStore` 单独定义 provider 接口；`BlogService` 通过 `static inject = ['blog-store']` 声明依赖，自身不缓存正文，存储是唯一事实来源。
2. `MemoryBlogStore` 和 `FsBlogStore` 实现同一个 `BlogStore` 抽象。provider dispose 时 blog 服务自动下线，新 provider 就绪后自动恢复。
3. `blog/created`、`blog/updated`、`blog/opened`、`blog/deleted` 事件只携带元数据。AI、统计和审计通过订阅接入，不反向侵入核心服务。
4. `BlogService` 为每个标题维护独立 Promise 队列，使同标题 create/update/remove 串行，不同标题仍可并行。
5. `FsBlogStore` 先写临时文件再 rename，读者不会看到只写了一半的正文。
6. Web UI 的 HTTP server 由 effect 托管，插件 Fiber 销毁时立即释放端口。

## 3. 案例

`tests/scenario.ts` 分七幕验证完整应用：

1. `BlogService` 先于存储注册并保持等待；`MemoryBlogStore` 就绪后服务才可用。
2. 观察者订阅四个 hook 事件并记录事件流。
3. 执行 CRUD 与搜索，验证事件顺序和元数据约束。
4. 验证并发 create 只有一个成功，update/remove 并发不会让已删除博客复活。
5. dispose 内存存储后 blog 服务下线；加载文件系统 provider 后服务恢复并持久化 Markdown。
6. Web UI 完成列表、阅读、搜索、新建、编辑和删除；dispose 后端口立即关闭。
7. 设置 `DEEPSEEK_API_KEY` 时，AI consumer 复用案例 07 的 llm 服务生成摘要。

根目录 `index.ts` 是 `run-all.ts` 的稳定入口，内部只加载验收场景：

```powershell
# 无密钥：前六幕全部通过
node --import tsx examples/08-blog/index.ts

# 有密钥：追加真实 AI 摘要
$env:DEEPSEEK_API_KEY="sk-..."
node --import tsx examples/08-blog/index.ts
```

`start.ts` 是持续运行的应用组合入口，数据写入 `data/blogs/`，按 Ctrl+C 会销毁根 Fiber 并释放端口：

```powershell
node --import tsx examples/08-blog/start.ts
$env:PORT=3210; node --import tsx examples/08-blog/start.ts
```

默认地址为 `http://127.0.0.1:3000`。设置 `DEEPSEEK_API_KEY` 后，start 入口会额外挂载 AI 摘要 consumer，并在终端输出摘要。

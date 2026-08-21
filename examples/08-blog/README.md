# 08 - 博客系统：配置驱动、热更新与可插拔存储

## 1. 问题

一个博客系统需要 CRUD、搜索、持久化和 Web 页面，还要给 AI 摘要、统计、审计等后续能力留接入点。如果存储写死在业务服务里、AI 模块直接反向调用 HTTP 层，换存储会修改所有调用点，每增加一个观察者功能也会侵入核心模块。

除此之外，端口、数据目录等部署参数如果写死在 `start.ts`，开发、测试和生产必须修改源码。每次调整端口、切换存储目录或修复页面都要重启整个进程，正在提供服务的无关插件也会一起中断。

实际产品中常见的对应问题包括：同一份程序要部署到多套环境；运营期间需要切换某个 consumer；开发页面时希望保存即生效；配置错误时需要把影响限制在单个插件，而不是重启整套应用。

## 2. 方案

参考 `deepseek-harness` 的目录职责，并使用 Cordis Loader / Include / HMR 组成配置驱动的应用：

1. 可复用逻辑进入 `src/`，按 Service / Provider / Consumer 职责分组。
2. 示例根目录只保留组合入口和文档；可执行验收场景进入 `tests/`；运行数据与源码分离。
3. `cordis.yml` 是博客核心插件组合的唯一事实来源，`start.ts` 负责加载配置、可选凭据能力和进程生命周期。
4. 配置按稳定 `id` 比较，只重启变化的 Fiber；源码变化由 HMR 替换相关插件。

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
│   ├── scenario.ts          # 七幕领域能力验收场景
│   └── config-reload.ts     # 配置热更新集成测试
├── data/
│   └── blogs/               # start.ts 使用的持久化数据
├── cordis.yml               # 插件、端口、目录与 HMR 范围
├── index.ts                 # run-all 兼容入口
├── start.ts                 # 配置加载与进程生命周期入口
└── README.md
```

依赖方向保持单向：

- `service/blog-store.ts` 只定义存储能力，不包含任何存储策略。
- `service/blog.ts` 实现博客领域逻辑，只依赖 BlogStore 抽象。
- providers 只实现 `BlogStore`，可以独立替换为 SQLite、S3 或远程 API。
- consumers 只调用 `BlogService` 的公开 API，不知道存储实现。
- `src/index.ts` 是公开导出面，入口文件不跨目录抓取内部文件。
- `index.ts` 只组合测试；`start.ts` 启动 Loader 和凭据控制的可选 AI，不承载领域逻辑或部署参数。

具体能力采用 Cordis 插件机制实现：

1. `BlogStore` 单独定义 provider 接口；`BlogService` 通过 `static inject = ['blog-store']` 声明依赖，自身不缓存正文，存储是唯一事实来源。
2. `MemoryBlogStore` 和 `FsBlogStore` 实现同一个 `BlogStore` 抽象。provider dispose 时 blog 服务自动下线，新 provider 就绪后自动恢复。
3. `blog/created`、`blog/updated`、`blog/opened`、`blog/deleted` 事件只携带元数据。AI、统计和审计通过订阅接入，不反向侵入核心服务。
4. `BlogService` 为每个标题维护独立 Promise 队列，使同标题 create/update/remove 串行，不同标题仍可并行。
5. `FsBlogStore` 先写临时文件再 rename，读者不会看到只写了一半的正文。
6. Web UI 的 HTTP server 由 effect 托管，插件 Fiber 销毁时立即释放端口。
7. `Include` 读取 `cordis.yml`；HMR 监听配置与 `src/`，但排除 `data/`，写文章不会误触发代码更新。
8. 配置中的相对数据目录以 `cordis.yml` 为基准，启动命令位于哪个工作目录都不会改变落盘位置。

## 3. 案例

### 领域案例

`tests/scenario.ts` 分七幕验证完整应用：

1. `BlogService` 先于存储注册并保持等待；`MemoryBlogStore` 就绪后服务才可用。
2. 观察者订阅四个 hook 事件并记录事件流。
3. 执行 CRUD 与搜索，验证事件顺序和元数据约束。
4. 验证并发 create 只有一个成功，update/remove 并发不会让已删除博客复活。
5. dispose 内存存储后 blog 服务下线；加载文件系统 provider 后服务恢复并持久化 Markdown。
6. Web UI 完成列表、阅读、搜索、新建、编辑和删除；dispose 后端口立即关闭。
7. 设置 `DEEPSEEK_API_KEY` 时，AI consumer 复用案例 07 的 llm 服务生成摘要。

### 配置热更新案例

`tests/config-reload.ts` 模拟实际部署中的运维变更：应用启动后将存储目录从 A 切到 B，同时通过配置关闭 Web UI；随后再次修改配置恢复 Web UI。测试验证旧端口被释放、新目录开始持久化、恢复后的页面读取新 provider 数据，全程不重启 Node 进程。

运行全部验收场景：

```powershell
# 无密钥：领域场景 + 配置热更新场景
node --expose-internals --import tsx --import @cordisjs/unyaml examples/08-blog/index.ts

# 有密钥：追加真实 AI 摘要
$env:DEEPSEEK_API_KEY="sk-..."
node --expose-internals --import tsx --import @cordisjs/unyaml examples/08-blog/index.ts
```

### 应用到产品

启动持续运行的博客应用：

```powershell
corepack yarn example:blog

# 等价的直接启动命令；start.ts 会自行注册 YAML 模块加载器
node --expose-internals --import tsx examples/08-blog/start.ts
```

默认地址是 `http://127.0.0.1:3000`。应用运行期间直接保存 `cordis.yml` 即可改变部署行为，例如：

- 把 `web-ui.config.port` 从 `3000` 改为 `3210`：旧端口关闭，新端口启动，博客存储不重启。
- 给 `web-ui` 增加 `disabled: true`：临时下线页面，但领域服务和文件 provider 保持运行。
- 修改 `blog-store.config.dir`：旧文件 provider 销毁，新 provider 指向新的数据目录，依赖它的 `BlogService` 自动恢复。
- 保存 `src/consumers/web-ui.ts`：HMR 销毁旧 Web Fiber、加载新模块并重新绑定端口，不重启 Node 进程。

`data/` 被排除在监听范围外，所以新建或编辑博客只产生业务数据，不会触发 HMR。`DEEPSEEK_API_KEY` 仍通过环境变量注入，绝不放进配置文件；设置后 `start.ts` 会启用 AI 摘要 consumer。按 Ctrl+C 会销毁 Loader 和根 Fiber，释放 watcher、服务与端口。

这里的热更新适合本地开发、单进程工具和受控后台服务。多进程生产部署仍应让配置中心或发布系统统一分发版本，并配合健康检查、流量摘除和回滚，而不是让每个进程各自监听共享文件。

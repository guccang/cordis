# 08 - Blog 插件包组合、配置与热更新

## 1. 问题

博客需要业务服务、可替换存储、Web 页面和可选 AI 摘要。把这些代码放进
`examples/08-blog/src/service|providers|consumers` 会额外创造一套 DeepSeek
Harness 并不存在的目录规则，也会让“配置为什么加载同一目录中的某些文件、
却不加载另一些文件”变得难以解释。

DeepSeek Harness 的边界是 workspace package：一个可独立加载的 Cordis 插件
就是一个 package；examples 只保存配置、启动、数据、测试和说明。

## 2. 方案

本案例直接采用 DeepSeek Harness 的 `packages/<domain>/<package>` 结构：

```text
packages/blog/
├── README.md
├── blog/                       # @cordisjs/example-blog
│   └── src/
│       ├── index.ts            # ctx.blog 服务、事件与业务逻辑
│       └── store.ts            # BlogStore 存储契约
├── blog-store-filesystem/      # @cordisjs/example-blog-store-filesystem
│   └── src/index.ts            # Markdown 文件存储插件
├── blog-store-memory/          # @cordisjs/example-blog-store-memory
│   └── src/index.ts            # 测试用内存存储插件
├── blog-web-ui/                # @cordisjs/example-blog-web-ui
│   └── src/index.ts            # HTTP Web 插件
└── blog-ai-summary/            # @cordisjs/example-blog-ai-summary
    └── src/index.ts            # AI 摘要插件

examples/08-blog/
├── cordis.yml                  # 按 package 名组合插件
├── start.ts                    # Loader 与进程生命周期
├── index.ts                    # 测试组合入口
├── tests/
│   ├── scenario.ts
│   └── config-reload.ts
├── data/blogs/                 # 运行数据
└── README.md
```

根 `package.json` 同时声明 `packages/*` 和 `packages/*/*` workspace，后者对应
DeepSeek Harness 的 package 层级。配置只加载可运行的插件包：

```yaml
- id: blog
  name: '@cordisjs/example-blog'

- id: blog-store-filesystem
  name: '@cordisjs/example-blog-store-filesystem'
  config:
    dir: ./data/blogs

- id: blog-web-ui
  name: '@cordisjs/example-blog-web-ui'
  config:
    host: 127.0.0.1
    port: 3000
```

这里没有人为规定的 Service / Provider / Consumer 目录。`Service` 是 Cordis
运行时能力；“提供者”和“消费者”只描述插件之间的注入关系，不是文件夹：

```text
@cordisjs/example-blog-store-filesystem  提供 blog-store
                    ↓
@cordisjs/example-blog                   消费 blog-store，提供 blog
                    ↓
@cordisjs/example-blog-web-ui            消费 blog
```

## 3. 案例

运行全部领域与配置热更新场景：

```powershell
node --expose-internals --import tsx --import @cordisjs/unyaml examples/08-blog/index.ts
```

启动持续运行的博客应用：

```powershell
corepack yarn example:blog

# 等价命令；start.ts 会自行注册 YAML 模块加载器
node --expose-internals --import tsx examples/08-blog/start.ts
```

应用运行时可以直接保存 `cordis.yml`：

- 修改 `blog-web-ui.config.port` 会释放旧端口并以新端口启动 Web 插件。
- 给 `blog-web-ui` 增加 `disabled: true` 会下线页面，不销毁博客数据。
- 修改 `blog-store-filesystem.config.dir` 会替换文件存储插件。
- 修改 `packages/blog/` 中的源码会由 HMR 替换对应插件包。

`tests/scenario.ts` 验证延迟注入、CRUD、事件、并发写保护、存储替换、Web
操作和可选 AI 摘要。`tests/config-reload.ts` 在同一 Node 进程中修改临时配置，
验证存储目录切换、Web 插件下线和恢复以及旧端口释放。

`data/` 不在 HMR 监听范围中，写博客不会触发模块重载。DeepSeek API key 仍
只从 `DEEPSEEK_API_KEY` 环境变量读取，不进入可提交配置。

# Cordis 关键流程

## 1. 启动与插件加载

以 `packages/core/bin.js` 的最小入口为例，展示从创建上下文到插件被执行的完整链路：

```mermaid
sequenceDiagram
    participant CLI as bin.js
    participant Ctx as Context(root)
    participant Reg as RegistryService
    participant L as Loader
    participant Inc as Include
    participant Entry as Entry
    participant F as Fiber

    CLI->>Ctx: new Context()
    CLI->>Ctx: ctx.plugin(Loader)
    Ctx->>Reg: plugin(Loader)
    Reg->>F: 创建 Loader 的 Fiber（effect 注册）
    F-->>L: 执行 Loader（provide 'loader' 服务、注册 isolate 插件）
    CLI->>Ctx: ctx.loader.create({ name: '@cordisjs/plugin-include', config: { path: './cordis.yml' } })
    Ctx->>L: 创建 Include 入口（Entry）
    Entry->>Inc: init() → 读取 cordis.yml
    Inc->>Entry: root.update(entries)（逐条创建入口）
    Entry->>Entry: import(插件名称)
    Entry->>Reg: registry.plugin(plugin, config)
    Reg->>F: 创建插件 Fiber
    F-->>Entry: 执行插件回调，收集 disposables
```

说明（依据 `packages/core/bin.js`、`packages/loader/src/index.ts`、`packages/include/src/index.ts`、`packages/loader/src/config/entry.ts`）：

1. `bin.js` 先 `new Context()` 并把 `baseUrl` 设为当前工作目录的 `file://` URL；
2. `ctx.plugin(Loader)` 注册加载器服务，随后 `ctx.loader.create()` 把 `@cordisjs/plugin-include` 作为入口加载；
3. `Include.init()` 读取 `cordis.yml`（支持 `!!js` 标签的 JS 表达式，见 `packages/include/src/index.ts` 与 `packages/loader/src/config/utils.ts`），解析出一组入口并逐个 `Entry.init()`；
4. `Entry.init()` 动态导入插件模块、解析配置（`interpolate` 求值 JS 表达式）、调用 `registry.plugin()` 创建 Fiber 并执行。

## 2. Fiber 生命周期

单个插件 Fiber 的状态迁移（依据 `packages/core/src/fiber.ts` 的 `FiberState`、`_setEpoch`、`_reload`、`_unload`）：

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> LOADING : 依赖就绪，_reload() 开始
    LOADING --> ACTIVE : 执行成功且 epoch 未变
    LOADING --> UNLOADING : 执行失败或执行期间 epoch 变化
    ACTIVE --> UNLOADING : 依赖移除或 dispose，_unload() 开始
    UNLOADING --> PENDING : 卸载完成（epoch 仍为 INACTIVE）
    UNLOADING --> FAILED : 卸载后保留 _error
    UNLOADING --> LOADING : epoch 重新就绪
    PENDING --> DISPOSED : uid 置空
    LOADING --> DISPOSED : uid 置空
    ACTIVE --> DISPOSED : uid 置空
    FAILED --> DISPOSED : uid 置空
    UNLOADING --> DISPOSED : uid 置空
```

关键机制：

- `epoch` 由「被注入服务的实现 Fiber 的 uid」拼接而成（`_refresh()`），未就绪时为 `INACTIVE`；
- `_reload()` 执行插件回调，`_unload()` 逆序清理 `_disposables`；
- `ctx.effect()` 只能在 active 上下文调用（`assertActive()`），否则抛出 `CordisError('INACTIVE_EFFECT')`。

## 3. 服务注入与响应式重载

服务的提供/移除会触发依赖方 Fiber 的自动重载：

```mermaid
sequenceDiagram
    participant A as 服务提供方 Fiber
    participant R as ReflectService
    participant B as 依赖方 Fiber

    A->>R: ctx.provide('foo', value)（effect 内）
    R->>R: store[key] = impl，记录 fiber
    R->>B: notify(['foo']) → _checkImpl / _refresh
    B->>B: _setEpoch → _reload()（重新执行）
    B-->>A: 依赖方进入 ACTIVE
    A->>R: dispose → 删除 store[key]
    R->>B: notify(['foo']) → _unload()
    B->>B: 清理 disposables，回到 PENDING
```

依据：`packages/core/src/reflect.ts`（`provide`/`notify`）、`packages/core/src/fiber.ts`（`_checkImpl`/`_refresh`）。

## 4. 事件分发模式

`EventsService` 提供五种分发模式（`packages/core/src/events.ts`）：

| 模式 | 行为 | 返回值 |
| --- | --- | --- |
| `emit` | 同步依次执行所有监听器 | `void` |
| `parallel` | 并发执行，`Promise.allSettled` 收集失败并抛 `AggregateError` | `Promise<void>` |
| `serial` | 依次 `await`，遇到非空返回值即短路 | 首个非空结果 |
| `bail` | 同步依次执行，遇到非空返回值即短路 | 首个非空结果 |
| `waterfall` | 链式传递 `next` 回调，可插队/拦截 | 最终回调结果 |

事件名约定以 `internal/` 前缀表示框架内部事件（`internal/plugin`、`internal/status`、`internal/service`、`internal/update`、`internal/get`、`internal/set`、`internal/listener`、`internal/dispatch`）。监听器本身通过 `ctx.fiber.effect` 注册，随 Fiber 卸载自动注销。

## 5. 配置更新与 HMR

配置变更（`Entry.update()`）会触发 Fiber 的 `restart()`（`packages/loader/src/config/entry.ts`）。`Fiber.update()` 通过 `internal/update` 事件瀑布下发新配置，`Loader` 以全局 `prepend` 监听该事件，把非 `noSave` 的配置改动回写到入口树（`packages/loader/src/index.ts` 中 `ctx.on('internal/update', ...)` → `entry.parent.tree.write()`），从而实现「运行态改配置 → 持久化回 YAML/JSON」。HMR（`packages/hmr/src/index.ts`）在此基础上进一步处理源文件变化：

```mermaid
flowchart TD
    A["chokidar 监听到文件变化"] --> B{"是否在 externals 中"}
    B -- 是 --> C["loader.exit()（整体重启）"]
    B -- 否 --> D{"是否命中 ESM loadCache"}
    D -- 是 --> E["stash 并 debounce → partialReload"]
    D -- 否 --> F{"是否为配置文件(Include.filename)"}
    F -- 是 --> G["include.refresh()（重读配置并回写）"]
    F -- 否 --> H["emit('hmr/change', url)"]
    E --> I["analyzeChanges 区分 accepted/declined"]
    I --> J["清理 ESM loadCache 与 CJS require.cache"]
    J --> K["重新 import 并 registry.delete + plugin 重建"]
    K --> L["emit('hmr/reload', reloads)"]
```

依据：`packages/hmr/src/index.ts`（`analyzeChanges`、`partialReload`、缓存清理）、`packages/hmr/src/error.ts`（esbuild 错误码框渲染）。

## 文档导航

- 项目目标、技术栈与目录职责：[overview.md](./overview.md)
- 模块边界与核心数据结构：[architecture.md](./architecture.md)
- 本地开发、构建、测试与风险：[development.md](./development.md)

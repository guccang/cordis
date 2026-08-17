# Cordis 架构

## 模块边界

Cordis 采用「核心 + 插件」的分层结构：`packages/core` 提供运行时原语，其余包以插件形态复用这些原语，插件之间只通过 `peerDependencies` 与公开的服务/事件协作，不形成硬依赖链以外的耦合。此外除 `create-cordis` 外的几乎所有包都共同依赖工具库 cosmokit（`Dict`/`Time`/`deepEqual` 等），但 cosmokit 不参与 cordis 自身的运行时抽象。

依赖方向（箭头从依赖方指向被依赖方）：

```mermaid
flowchart TD
    core["cordis<br/>(packages/core)"]
    loader["@cordisjs/plugin-loader"]
    group["@cordisjs/plugin-group"]
    include["@cordisjs/plugin-include"]
    hmr["@cordisjs/plugin-hmr"]
    timer["@cordisjs/plugin-timer"]
    loggerConsole["@cordisjs/plugin-logger-console"]
    utils["@cordisjs/utils"]

    loader --> core
    group --> loader
    group --> core
    include --> loader
    include --> core
    hmr --> loader
    hmr --> timer
    hmr --> core
    timer --> core
    loggerConsole --> core
    utils --> core
```

要点：

- 依赖严格单向：除 `create-cordis`（纯 CLI，只依赖通用 npm 包）外，所有包最终都依赖 `cordis`；`cordis` 本身不依赖任何 `@cordisjs/plugin-*` 包——`@cordisjs/plugin-loader` 与 `@cordisjs/plugin-include` 只是它的**可选** `peerDependencies`（见 `packages/core/package.json`）。
- `@cordisjs/plugin-group` 是极薄的一层：其源码仅重导出 `@cordisjs/plugin-loader` 的 `Group`（`packages/group/src/index.ts`），把「配置数组 → 一组插件」作为独立可安装包发布。
- 各插件通过 TypeScript 的声明合并（`declare module 'cordis'`）扩展 `Context`/`Events`/`Fiber` 等类型，例如 `packages/loader/src/index.ts`、`packages/include/src/index.ts`、`packages/hmr/src/index.ts`。
- 跨包能力通过「服务名 + 事件名」字符串约定连接（如 `loader` 服务、`internal/update` 事件），不存在编译期循环依赖。

## 核心数据结构

核心模型全部定义在 `packages/core/src/`。下面的类图概括了主要类型及其关系：

```mermaid
classDiagram
    class Context {
        +root
        +baseUrl
        +fiber
        +reflect
        +registry
        +events
        +logger
        +extend()
        +isolate()
        +intercept()
    }
    class Fiber {
        +uid
        +config
        +state
        +inject
        +runtime
        +dispose()
        +effect()
        +await()
        +restart()
        +update()
    }
    class Service {
        +name
        +ctx
    }
    class RegistryService {
        +plugin()
        +inject()
        +get()
        +delete()
    }
    class ReflectService {
        +store
        +props
        +provide()
        +get()
        +set()
        +notify()
        +accessor()
        +mixin()
    }
    class EventsService {
        +on()
        +once()
        +emit()
        +parallel()
        +serial()
        +bail()
        +waterfall()
    }
    class LoggerService {
        +exporter()
    }
    class Entry {
        +options
        +ctx
        +fiber
        +update()
        +init()
    }
    class EntryTree {
        +store
        +root
        +create()
        +remove()
        +update()
        +import()
    }
    class EntryGroup {
        +data
        +create()
        +remove()
        +update()
    }

    Context *-- Fiber
    Context *-- RegistryService
    Context *-- ReflectService
    Context *-- EventsService
    Context *-- LoggerService
    Service --> Context
    RegistryService --> Fiber
    ReflectService --> Fiber
    EntryTree *-- Entry
    EntryTree *-- EntryGroup
    Entry --> EntryGroup
    Entry --> Fiber
```

### Context —— 上下文与原型链

`Context` 是框架的一等公民（`packages/core/src/context.ts`）。每个 `Context` 通过 Proxy（`ReflectService.handler`）拦截属性读写：

- 构造时内置 `fiber`、`reflect`、`registry`、`events`、`logger` 五个服务；
- `extend()` 用原型链派生子上下文（`Object.create`），`isolate()` 在派生时替换服务的隔离符号映射，`intercept()` 替换服务配置覆盖映射；
- 通过原型链，子插件上下文可以「向上」读取父上下文提供的服务，实现按作用域隔离的依赖查找。

### Fiber —— 插件运行时与生命周期

`Fiber`（`packages/core/src/fiber.ts`）是单个插件实例的运行时载体：

- 每个插件调用 `ctx.plugin()` 都会创建一棵以根 Fiber 为根的 Fiber 树；
- 维护 `state` 状态机（见 [flows.md](./flows.md) 的生命周期图）与 `epoch`（依赖签名），依赖变化时自动 `_reload`/`_unload`；
- 所有副作用通过 `ctx.effect()` 声明式注册到 `_disposables`，卸载时逆序清理；effect 支持同步/异步/可迭代/异步可迭代四种返回值。

### Service / Inject —— 服务与依赖注入

- `Service`（`packages/core/src/service.ts`）是服务基类：构造时把自身 `provide` 到 `reflect.store`；支持 `symbols.init`（初始化副作用）、`symbols.check`（可用性检查）、`symbols.invoke`（可调用服务）等钩子。
- `Inject`（`packages/core/src/registry.ts`）是依赖注入的入口：插件声明 `inject: ['foo']` 或类上使用 `@Inject('foo')` 装饰器；`Fiber` 根据被注入服务的实现所属 Fiber 计算 `epoch`，实现「服务可用则激活、服务移除则卸载」的响应式。
- `ctx.mixin()`（`packages/core/src/reflect.ts`）把服务的部分方法/属性暴露为上下文 accessor，例如 `timer` 的 `timeout/interval/debounce/throttle`（`packages/timer/src/index.ts`）。

### Registry / Reflect / Events / Logger

| 服务 | 文件 | 职责 |
| --- | --- | --- |
| `RegistryService` | `packages/core/src/registry.ts` | 记录「插件 → Runtime」映射，负责 `plugin()`/`inject()`/`delete()`；`delete` 会级联 dispose 该插件所有 Fiber。 |
| `ReflectService` | `packages/core/src/reflect.ts` | 服务实现的存储与查找（`store`/`props`），`provide`/`get`/`set`/`notify` 及 accessor/mixin 的声明。 |
| `EventsService` | `packages/core/src/events.ts` | 事件注册与分发；监听器本身作为 effect 随 Fiber 生命周期注册/注销。 |
| `LoggerService` | `packages/core/src/logger.ts` | 日志格式与导出器（exporter）管理；内置内存环形缓冲，`@cordisjs/plugin-logger-console` 作为默认导出器。 |

### Loader 侧模型

`@cordisjs/plugin-loader` 定义了配置驱动的加载模型（`packages/loader/src/config/`）：

| 类型 | 文件 | 职责 |
| --- | --- | --- |
| `Entry` | `entry.ts` | 一个可加载插件的配置项（`id/name/config/group/disabled/inject/intercept/isolate`），`init()` 导入并注册插件。 |
| `EntryGroup` | `group.ts` | 一组入口的集合（`data: EntryOptions[]`），支持批量 `create/remove/update`。 |
| `EntryTree` | `tree.ts` | 入口树，`store: id → Entry`，负责 `import()`（内置 `cordis:` 协议或动态 import）与 `write()` 回写。 |
| `Realm`/`LocalRealm`/`GlobalRealm` | `isolate.ts` | 服务隔离：为同一服务名在不同入口/共享标签下生成不同的 `symbol`，写入 `Context.isolate` 映射。 |

`Loader`（`packages/loader/src/index.ts`）继承 `EntryTree`，通过 `ModuleLoader.fromInternal()`（`packages/loader/src/internal.ts`）访问 Node 内部 ESM 加载器（`--expose-internals`），并负责 `CORDIS_SHARED` 环境变量解析（跨进程共享启动数据）、`internal/update` 时回写配置等。

`EntryTree.import()` 对 `cordis:` 前缀的名称从 `loader.builtins` 取值（`packages/loader/src/config/tree.ts`），而 `builtins` 在 `Loader` 中默认是空对象（`packages/loader/src/index.ts`）——它是供外部（如 `external/*` workspace）注入内置插件的扩展点，仓库内当前无任何填充，具体用法**待确认**。

## 文档导航

- 项目目标、技术栈与目录职责：[overview.md](./overview.md)
- 关键运行时流程与链路：[flows.md](./flows.md)
- 本地开发、构建、测试与风险：[development.md](./development.md)

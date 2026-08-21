# Cordis 学习案例

这里包含 8 个可以直接运行的案例。每个案例都使用 `node:assert` 验证结果，因此既是演示程序，也是轻量级测试。

每个入口文件都按同一方式组织：

1. 文件顶部说明实例用途、学习目标和预期结果。
2. `declare module 'cordis'` 展示如何扩展 Context 和 Events 类型。
3. 关键类与函数使用 JSDoc 解释参数、返回值和生命周期含义。
4. `main()` 按执行顺序演示 API，关键断言前解释“为什么这样验证”。
5. 结尾销毁根 Fiber，示范测试结束时应如何清理资源。

每个案例目录还提供一份产品落地文档，严格分为“问题、方案、案例”三部分。建议先根据产品问题选择案例，阅读落地文档后再进入 `index.ts`。

## 从产品问题选择案例

| 你的产品问题 | 推荐案例 | 可以得到什么 |
| --- | --- | --- |
| 功能关闭或热更新后，旧监听器、连接仍在运行 | [01 插件生命周期](./01-plugin-lifecycle/README.md) | 给动态功能建立统一资源所有权边界 |
| 一个事件系统无法同时满足通知、聚合、校验和中间件 | [02 事件模式](./02-event-modes/README.md) | 为每类业务流程选择明确的执行与错误语义 |
| 数据库等基础服务未就绪，业务就开始接收请求 | [03 服务注入](./03-service-injection/README.md) | 让 consumer 自动跟随 provider 的可用状态 |
| 多租户之间服务、配置或事件可能串租户 | [04 Context 隔离](./04-context-isolation/README.md) | 默认隔离租户资源，并允许受控共享 |
| 用户退出或模块下线后，轮询和重试仍在执行 | [05 生命周期定时器](./05-managed-timers/README.md) | 让后台任务随所属产品模块一起停止 |
| 规则更新需要重启，错误发布会让当前逻辑不可用 | [06 配置与 HMR](./06-config-and-hmr/README.md) | 配置化启停、热替换、失败回滚和恢复 |
| 接入大模型时密钥、流式协议、错误处理散落各处 | [07 LLM 服务](./07-llm-deepseek/README.md) | 供应商即插件、统一流式协议、中间件化横切能力 |
| 业务系统的存储写死、观察者功能反向侵入核心模块 | [08 博客系统](./08-blog/README.md) | 存储即插件、hook 事件驱动 Web UI 与 AI、同标题写操作串行化 |

## 准备环境

仓库使用 Node.js 24+ 和 Yarn 4：

```powershell
corepack yarn --no-immutable
```

## 运行全部案例

```powershell
corepack yarn examples
```

## 运行单个案例

```powershell
node --expose-internals --import tsx --import @cordisjs/unyaml examples/01-plugin-lifecycle/index.ts
```

把最后的路径替换成任意案例入口即可。前 5 个案例并不依赖 Node 内部模块，但使用统一命令更方便；第 6 个 HMR 案例必须启用 `--expose-internals`。第 7 个案例无密钥即可运行，设置 `DEEPSEEK_API_KEY` 后会追加一次真实 API 调用。

## 案例列表

### 01 - 插件生命周期

用途：学习父子 Fiber 的所有权，以及事件监听器和 effect disposer 如何自动回收。

重点函数：`Context.plugin()`、`Context.effect()`、`Fiber.dispose()`。

产品应用：[可插拔业务模块安全下线](./01-plugin-lifecycle/README.md)。

### 02 - 事件派发模式

用途：选择适合通知、并行任务、短路查询或中间件的派发方式。

重点函数：`emit()`、`parallel()`、`serial()`、`bail()`、`waterfall()`。

产品应用：[为产品流程选择正确的事件语义](./02-event-modes/README.md)。

### 03 - 服务延迟注入

用途：模拟数据库等异步 provider 尚未就绪时，consumer 自动等待的过程。

重点函数：`Context.inject()`、`Service.init`、provider Fiber 的 `dispose()`。

产品应用：[异步基础设施就绪后再启动业务](./03-service-injection/README.md)。

### 04 - Context 隔离

用途：模拟多租户独立服务、显式共享服务，以及带作用域的服务事件。

重点函数：`Context.isolate()`、`Context.provide()`、带 thisArg 的 `emit()`。

产品应用：[多租户资源隔离与受控共享](./04-context-isolation/README.md)。

### 05 - 生命周期定时器

用途：避免插件卸载后 timeout、interval 或 debounce 回调继续执行。

重点函数：`timeout()`、`interval()`、`debounce()` 和它们的 disposer。

产品应用：[防止已下线功能继续执行后台任务](./05-managed-timers/README.md)。

### 06 - 配置与 HMR

用途：观察 YAML 配置树、Include patch、动态禁用、热替换和错误回滚。

重点函数：`Loader.create()`、`Entry.update()`、`waitFor()` 和 HMR reload 流程。

产品应用：[不中断进程地更新业务规则](./06-config-and-hmr/README.md)。

### 07 - LLM 服务:DeepSeek 最小接入

用途：把大模型调用拆成“注册表核心服务 + 供应商插件 + waterfall 中间件”，并统一错误分类。

重点函数：`Service`、`registerAdapter()`、`ctx.waterfall()`、`ctx.inject()`。

产品应用：[供应商即插件的 LLM 调用层](./07-llm-deepseek/README.md)。

### 08 - 博客系统:服务、事件与可插拔存储

用途：参考 go_blog 实现简单博客系统，演示存储提供者插拔、hook 事件、零依赖 Web UI 插件与案例间服务复用（AI 摘要消费 07 的 llm 服务）。

重点函数：`static inject`、`ctx.get()`、`ctx.effect()` 管理端口生命周期、hook 事件与 `declare module` 事件扩展。

产品应用：[存储即插件、事件驱动外围能力](./08-blog/README.md)。

## 类型检查

```powershell
corepack yarn examples:check
```

建议按编号阅读。每个入口中的断言就是该案例最重要的预期行为。

# Cordis 学习案例

这里包含 6 个可以直接运行的案例。每个案例都使用 `node:assert` 验证结果，因此既是演示程序，也是轻量级测试。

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

把最后的路径替换成任意案例入口即可。前 5 个案例并不依赖 Node 内部模块，但使用统一命令更方便；第 6 个 HMR 案例必须启用 `--expose-internals`。

## 案例列表

1. `01-plugin-lifecycle`：插件、嵌套 Fiber、effect 和自动清理。
2. `02-event-modes`：`emit`、`parallel`、`serial`、`bail`、`waterfall`。
3. `03-service-injection`：服务延迟注入和 `Service.init`。
4. `04-context-isolation`：独立/共享服务域和隔离事件。
5. `05-managed-timers`：与 Context 生命周期绑定的定时器。
6. `06-config-and-hmr`：YAML、patch、配置禁用、HMR 和错误回滚。

## 类型检查

```powershell
corepack yarn examples:check
```

建议按编号阅读。每个入口中的断言就是该案例最重要的预期行为。

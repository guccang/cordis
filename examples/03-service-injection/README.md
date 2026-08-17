# 异步基础设施就绪后再启动业务

## 1. 问题

订单 API 依赖数据库，数据库又可能需要等待网络、凭证或迁移完成。如果靠入口文件手工排列启动顺序，会出现：

- 业务服务先启动，第一批请求访问未连接数据库；
- 数据库重连时，业务服务仍持有已经失效的 client；
- 新增 Redis、搜索或配置中心后，启动脚本形成难以维护的依赖链；
- 测试必须按生产启动顺序创建所有对象。

核心问题不是“如何 new 一个对象”，而是如何让 consumer 的生命周期跟随 provider 的可用状态。

## 2. 方案

把数据库封装为 Cordis `Service`，在 `Service.init` 中完成异步连接。业务模块用 `inject` 声明依赖：

- provider 不存在时，consumer Fiber 保持 PENDING；
- provider 初始化中，consumer 继续等待；
- `Service.init` 完成后，consumer 自动启动；
- provider 销毁或重载时，consumer 自动卸载并等待新的实现。

这样依赖关系存在于模块声明中，而不是隐藏在入口脚本的调用顺序里。

适合数据库、缓存、消息队列、鉴权客户端、远程配置和搜索引擎连接。

## 3. 案例

[index.ts](./index.ts) 用 `learning/database-ready` 事件模拟数据库连接完成：

| 示例行为 | 产品含义 |
| --- | --- |
| 先创建 `consumerFiber` | 注册订单 API，但暂不接收请求 |
| `DatabaseService.status = starting` | 数据库正在连接或迁移 |
| 发送 ready 事件 | 数据库健康检查通过 |
| consumer 回调执行 | 启动依赖数据库的业务逻辑 |
| dispose database Fiber | 数据库连接断开或 provider 升级 |

实际产品中的服务初始化通常如下：

```ts
class DatabaseService extends Service {
  client!: DatabaseClient

  constructor(ctx: Context) {
    super(ctx, 'database')
  }

  async [Service.init]() {
    this.client = await connectDatabase()
    return () => this.client.close()
  }
}

root.inject(['database'], ctx => startOrderApi(ctx.database.client))
await root.plugin(DatabaseService)
```

产品中还应增加连接超时、重试策略、健康状态和告警。Cordis 负责生命周期协调，但不会替代数据库自身的容错设计。

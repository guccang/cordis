# 可插拔业务模块安全下线

## 1. 问题

假设产品支持按租户启用“订单自动分配”功能。功能启动时会：

- 监听新订单事件；
- 建立到调度中心的长连接；
- 启动一个库存检查子模块；
- 注册清理回调。

当租户关闭功能、切换账号或模块升级时，如果业务代码只停止主函数，旧事件监听器和长连接仍可能存在。结果是同一订单被处理两次、内存持续增长，甚至旧模块继续操作已经注销的租户数据。

传统写法通常要维护一组分散的 `unsubscribe()`、`clearInterval()`、`close()`。任何一处遗漏都会形成资源泄漏。

## 2. 方案

把一个可启停的产品功能建模成 Cordis 插件：

- `ctx.on()` 注册业务事件；
- `ctx.effect()` 托管连接、文件句柄、订阅等资源；
- `ctx.plugin()` 加载属于该功能的子模块；
- 保存 `Context.plugin()` 返回的 Fiber；
- 产品功能关闭时只调用一次 `fiber.dispose()`。

Fiber 是这组资源的所有权边界。销毁父 Fiber 时，Cordis 会递归销毁子插件，并撤销监听器和 effect。

适合应用于：租户功能开关、机器人插件、编辑器扩展、游戏房间、动态业务模块和登录会话。

## 3. 案例

[index.ts](./index.ts) 中的对象可这样映射到订单产品：

| 示例对象 | 产品对象 |
| --- | --- |
| `root` 监听器 | 全局审计日志，不随单个功能关闭 |
| `parent` 插件 | 订单自动分配模块 |
| `child` 插件 | 库存检查子模块 |
| `ctx.effect()` | 调度中心连接或消息队列订阅 |
| `parentFiber.dispose()` | 租户关闭“自动分配”功能 |

接入产品时，可以把示例中的 parent 改成独立模块：

```ts
async function orderAssignment(ctx: Context, config: { tenantId: string }) {
  ctx.on('order/created', order => assignOrder(config.tenantId, order))
  ctx.effect(() => {
    const connection = openSchedulerConnection(config.tenantId)
    return () => connection.close()
  })
  await ctx.plugin(inventoryChecker, config)
}

const fiber = await app.plugin(orderAssignment, { tenantId })

// 租户关闭功能时，只需要销毁这个所有权边界。
await fiber.dispose()
```

产品验收应重点测试：重复关闭不会重复清理；关闭后新订单不再进入模块；子模块全部停止；全局审计仍正常工作。

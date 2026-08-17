# 防止已下线功能继续执行后台任务

## 1. 问题

产品模块经常包含轮询、心跳、延迟重试和防抖任务，例如：

- 页面搜索输入停止 300ms 后请求后端；
- 订单支付状态每 5 秒轮询一次；
- WebSocket 每 30 秒发送心跳；
- 通知失败后延迟重试。

当用户退出、租户功能关闭或插件热更新时，如果原生 timer 没有全部清理，旧回调仍会执行。它可能使用过期 token、重复发送消息，或者在每次热更新后多出一个轮询任务。

## 2. 方案

加载 `@cordisjs/plugin-timer`，通过调用者 Context 使用：

- `ctx.timeout()` 管理延迟执行和 Promise 等待；
- `ctx.interval()` 管理轮询，也可作为异步迭代器；
- `ctx.throttle()` 限制高频事件；
- `ctx.debounce()` 合并连续输入；
- Context dispose 时统一停止尚未完成的任务。

关键点是从正确的插件 Context 调用 timer。这样 timer effect 才属于该产品模块，而不是属于全局 root。

## 3. 案例

[index.ts](./index.ts) 覆盖四个常见产品行为：

- timeout 正常完成一次；
- 用户取消操作后 disposer 阻止回调；
- `for await` 轮询三次后通过 `break` 自动关闭 interval；
- 搜索输入连续变化时 debounce 只保留最后值；
- 模块销毁时，等待中的 Promise 明确拒绝。

一个支付轮询模块可以这样实现：

```ts
async function paymentPolling(ctx: Context, orderId: string) {
  for await (const _ of ctx.interval(5000)) {
    const status = await queryPayment(orderId)
    if (status === 'paid') {
      ctx.emit('payment/completed', orderId)
      break
    }
  }
}

const fiber = await root.plugin(paymentPolling, orderId)

// 用户取消订单或退出支付页面。
await fiber.dispose()
```

timer 生命周期能防止“模块死后继续运行”，但支付等关键任务仍应在服务端持久化调度；不要只依赖进程内 timer 保证必达。

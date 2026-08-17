# 为产品流程选择正确的事件语义

## 1. 问题

订单、支付或内容审核系统经常把所有扩展点都实现成普通 EventEmitter。但不同流程实际需要不同语义：

- “订单已创建”需要通知所有订阅者；
- 商品详情需要并行查询价格、库存和推荐；
- 下单校验遇到第一个拒绝原因就应停止；
- 多个数据源中只需要第一个可用结果；
- HTTP 请求需要按中间件顺序加工。

如果只使用一种 `emit()`，业务代码会自行实现 Promise 聚合、短路和 next 链。不同团队写出的错误处理规则不一致，容易出现漏报异常、重复调用或错误的执行顺序。

## 2. 方案

根据产品流程选择 Cordis 的派发模式，而不是根据个人习惯选择：

| 产品语义 | Cordis API | 典型用途 |
| --- | --- | --- |
| 同步通知全部 | `emit` | 更新本地缓存、记录审计 |
| 并行等待全部 | `parallel` | 聚合多个远程数据源 |
| 异步顺序短路 | `serial` | 风控、权限、库存校验 |
| 同步顺序短路 | `bail` | 查找第一个 resolver/formatter |
| 中间件调用链 | `waterfall` | 请求处理、命令管道 |

需要在产品接口文档中明确事件模式，因为监听器是否可以返回值、是否允许异步、异常如何传播，都是事件契约的一部分。

## 3. 案例

[index.ts](./index.ts) 同时验证五种模式，可以把其中的事件替换为下列产品事件：

```ts
// 所有模块都要立即刷新本地状态。
ctx.emit('order/created', order)

// 价格、库存、推荐并行查询；所有失败原因由 AggregateError 汇总。
await ctx.parallel('product/enrich', product)

// 风控规则按优先级执行，第一个拒绝原因直接返回。
const rejection = await ctx.serial('checkout/validate', checkout)

// 找到第一个能够解析文件格式的 resolver。
const parser = ctx.bail('document/resolve-parser', filename)

// 每层中间件决定是否调用 next()。
const response = ctx.waterfall('http/request', request, finalHandler)
```

示例特别验证了 `0` 和空字符串也会触发短路。应用到产品前，应为每个短路事件定义明确的“无结果”值，通常使用 `undefined`，避免业务方误把合法的 `0` 当成未处理。

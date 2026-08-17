# 多租户资源隔离与受控共享

## 1. 问题

SaaS 产品通常同时服务多个租户。每个租户可能有独立的缓存、支付密钥、数据库连接或功能配置。如果所有插件都从全局单例读取服务，会带来严重风险：

- A 租户读取到 B 租户缓存；
- 支付请求使用错误商户密钥；
- 某个租户替换服务实现后影响全部租户；
- 服务事件广播给不相关租户，造成数据越权。

另一方面，同一区域或同一企业下的多个子账号又可能需要共享连接池。产品既需要默认隔离，也需要显式共享。

## 2. 方案

使用 `Context.isolate(serviceName)` 为服务创建独立作用域：

- 不传 label：每次创建全新作用域；
- 传相同 Symbol label：多个 Context 显式共享同一作用域；
- 通过隔离 Context 加载的 Service，只能被相同作用域访问；
- 服务实例作为事件 thisArg 时，监听器也会按照作用域过滤。

可以把一个租户的 Context 保存在租户会话或请求容器中，后续插件只接收该 Context，不直接访问全局 root。

## 3. 案例

[index.ts](./index.ts) 使用 cache 模拟真实租户资源：

| 示例对象 | 产品对象 |
| --- | --- |
| `tenantA`、`tenantB` | 两个完全独立的 SaaS 租户 |
| `cache.owner` | 租户缓存或支付客户端标识 |
| `sharedLabel` | 同一企业、区域或连接池的共享键 |
| `learning/cache-created` | 服务健康或资源更新事件 |

创建租户运行环境时可以采用下面的模式：

```ts
const tenantContexts = new Map<string, Context>()

function createTenantContext(root: Context, tenantId: string) {
  const ctx = root
    .isolate('cache', Symbol(`cache:${tenantId}`))
    .isolate('payment', Symbol(`payment:${tenantId}`))
  tenantContexts.set(tenantId, ctx)
  return ctx
}
```

不要使用来自用户请求的任意字符串直接决定共享 label。共享关系应由服务端租户配置生成，并配合数据库层面的 tenant id 校验；Context 隔离是应用层保护，不是数据库权限控制的替代品。

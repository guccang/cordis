import assert from 'node:assert/strict'
import { Context, Service } from 'cordis'
import { section, success } from '../shared.ts'

/**
 * 实例用途：用 cache 服务模拟多租户系统中的独立资源和共享资源。
 *
 * 学习目标：
 * - 不同 isolate label 对应不同的服务命名空间。
 * - 复用同一个 Symbol label，可以让多个 Context 共享同一服务。
 * - 以 Service 实例作为事件 thisArg 时，事件也会按隔离域过滤。
 * 多租户产品的 Context 组织方式和安全边界见同目录 README.md。
 */
interface CacheValue {
  /** 标记这个缓存实例属于哪个租户。 */
  owner: string
}

/** 为动态注入的 cache 服务和示例事件补充 TypeScript 类型。 */
declare module 'cordis' {
  interface Context {
    cache: CacheValue
  }

  interface Events {
    'learning/cache-created'(owner: string): void
  }
}

/**
 * 一个最小服务：构造完成后立即发送带隔离信息的事件。
 *
 * `this.ctx.emit(this, ...)` 的第一个参数是事件 thisArg。Service 实现了
 * `Context.filter`，所以 EventsService 会过滤掉其他隔离域的监听器。
 */
class IsolatedCacheService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'cache')
    this.ctx.emit(this, 'learning/cache-created', 'isolated')
  }
}

/**
 * 分别验证独立服务、共享服务和隔离事件。
 */
async function main() {
  section('04 - 多租户服务隔离与事件过滤')

  const root = new Context()

  // 未指定 label 时，每次 isolate 都创建一个新的 Symbol 命名空间。
  const tenantA = root.isolate('cache')
  const tenantB = root.isolate('cache')

  const disposeRoot = root.provide('cache', { owner: 'root' })
  const disposeA = tenantA.provide('cache', { owner: 'tenant-a' })

  assert.equal(root.cache.owner, 'root')
  assert.equal(tenantA.cache.owner, 'tenant-a')
  assert.equal(tenantB.cache, undefined)

  // 两个 Context 使用相同 Symbol，因此它们读取相同的 cache 实现。
  const sharedLabel = Symbol('shared-cache')
  const tenantA1 = root.isolate('cache', sharedLabel)
  const tenantA2 = root.isolate('cache', sharedLabel)
  const disposeShared = tenantA1.provide('cache', { owner: 'tenant-a-shared' })

  assert.equal(tenantA1.cache.owner, 'tenant-a-shared')
  assert.equal(tenantA2.cache.owner, 'tenant-a-shared')
  assert.equal(tenantB.cache, undefined)

  // 使用新的根 Context，避免前半部分提供的 plain object 干扰服务事件。
  const eventRoot = new Context()
  const eventTenant = eventRoot.isolate('cache')
  let outerEvents = 0
  let tenantEvents = 0

  eventRoot.on('learning/cache-created', () => { outerEvents++ })
  eventTenant.on('learning/cache-created', () => { tenantEvents++ })
  await eventTenant.plugin(IsolatedCacheService)

  assert.equal(outerEvents, 0)
  assert.equal(tenantEvents, 1)

  // provide() 返回 disposer，适合在测试末尾精确撤销服务实现。
  disposeShared()
  disposeA()
  disposeRoot()
  await eventRoot.fiber.dispose()
  await root.fiber.dispose()
  success('独立租户互不可见，共享 label 可复用服务，服务事件也遵循隔离域')
}

await main()

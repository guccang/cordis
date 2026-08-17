import assert from 'node:assert/strict'
import { Context, Service } from 'cordis'
import { section, success } from '../shared.ts'

interface CacheValue {
  owner: string
}

declare module 'cordis' {
  interface Context {
    cache: CacheValue
  }

  interface Events {
    'learning/cache-created'(owner: string): void
  }
}

section('04 - 多租户服务隔离与事件过滤')

const root = new Context()
const tenantA = root.isolate('cache')
const tenantB = root.isolate('cache')

const disposeRoot = root.provide('cache', { owner: 'root' })
const disposeA = tenantA.provide('cache', { owner: 'tenant-a' })

assert.equal(root.cache.owner, 'root')
assert.equal(tenantA.cache.owner, 'tenant-a')
assert.equal(tenantB.cache, undefined)

const sharedLabel = Symbol('shared-cache')
const tenantA1 = root.isolate('cache', sharedLabel)
const tenantA2 = root.isolate('cache', sharedLabel)
const disposeShared = tenantA1.provide('cache', { owner: 'tenant-a-shared' })

assert.equal(tenantA1.cache.owner, 'tenant-a-shared')
assert.equal(tenantA2.cache.owner, 'tenant-a-shared')
assert.equal(tenantB.cache, undefined)

class IsolatedCacheService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'cache')
    this.ctx.emit(this, 'learning/cache-created', 'isolated')
  }
}

const eventRoot = new Context()
const eventTenant = eventRoot.isolate('cache')
let outerEvents = 0
let tenantEvents = 0

eventRoot.on('learning/cache-created', () => { outerEvents++ })
eventTenant.on('learning/cache-created', () => { tenantEvents++ })
await eventTenant.plugin(IsolatedCacheService)

assert.equal(outerEvents, 0)
assert.equal(tenantEvents, 1)

disposeShared()
disposeA()
disposeRoot()
await eventRoot.fiber.dispose()
await root.fiber.dispose()
success('独立租户互不可见，共享 label 可复用服务，服务事件也遵循隔离域')

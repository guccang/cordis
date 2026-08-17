import assert from 'node:assert/strict'
import { Context, Service } from 'cordis'
import { section, sleep, success } from '../shared.ts'

class DatabaseService extends Service {
  status = 'starting'

  constructor(ctx: Context) {
    super(ctx, 'database')
  }

  async [Service.init]() {
    await new Promise<void>((resolve) => {
      this.ctx.once('learning/database-ready', resolve)
    })
    this.status = 'ready'
  }
}

declare module 'cordis' {
  interface Context {
    database: DatabaseService
  }

  interface Events {
    'learning/database-ready'(): void
  }
}

section('03 - 服务延迟注入与启动顺序')

const root = new Context()
let consumerStarted = 0
let consumerStopped = 0

const consumerFiber = root.inject(['database'], (ctx) => {
  consumerStarted++
  assert.equal(ctx.database.status, 'ready')
  return () => {
    consumerStopped++
  }
})

await sleep()
assert.equal(consumerStarted, 0)

// 不 await：DatabaseService 的初始化会等待 ready 事件。
const databaseFiber = root.plugin(DatabaseService)
await sleep()
assert.equal(consumerStarted, 0)

root.emit('learning/database-ready')
await databaseFiber
await consumerFiber
assert.equal(consumerStarted, 1)

// provider 消失后，依赖它的 consumer 会自动卸载并回到等待状态。
await databaseFiber.dispose()
await sleep()
assert.equal(consumerStopped, 1)

await consumerFiber.dispose()
await root.fiber.dispose()
success('consumer 只在服务完全就绪后启动，并在 provider 销毁后自动停止')

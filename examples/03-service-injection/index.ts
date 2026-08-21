import assert from 'node:assert/strict'
import { Context, Service } from 'cordis'
import { section, sleep, success } from '../shared.ts'

/**
 * 实例用途：模拟“数据库尚未连接，但业务插件已经注册”的启动过程。
 *
 * Cordis 不要求手工排序所有插件。consumer 声明 `database` 依赖后，
 * 它会保持 PENDING，直到 provider 存在且 `Service.init` 完成。
 * 数据库、缓存等真实基础设施的接入方式见同目录 README.md。
 */
class DatabaseService extends Service {
  /** 用于观察异步初始化是否已经结束。 */
  status = 'starting'

  /**
   * 注册名为 database 的服务。
   *
   * `super(ctx, 'database')` 会把当前实例放入 Context 的服务容器。
   */
  constructor(ctx: Context) {
    super(ctx, 'database')
  }

  /**
   * Cordis 服务初始化钩子。
   *
   * 返回的 Promise 未完成时，database 的注入者不会启动。这里使用事件
   * 代替真实数据库连接，便于准确控制服务何时进入 ready 状态。
   */
  async [Service.init]() {
    await new Promise<void>((resolve) => {
      this.ctx.once('learning/database-ready', resolve)
      success('DatabaseService Waiting Ready')
    })
    success('DatabaseService Init Ready')
    this.status = 'ready'
  }
}

/**
 * 为 Context 和事件表补充本案例需要的静态类型。
 * 这只影响 TypeScript，不会在运行时创建 database 属性。
 */
declare module 'cordis' {
  interface Context {
    database: DatabaseService
  }

  interface Events {
    'learning/database-ready'(): void
  }
}

/**
 * 验证 consumer 的启动和停止都由 database 服务状态驱动。
 */
async function main() {
  section('03 - 服务延迟注入与启动顺序')

  const root = new Context()
  let consumerStarted = 0
  let consumerStopped = 0

  // inject 创建一个依赖 Fiber。此时 database 不存在，所以回调不会执行。
  const consumerFiber = root.inject(['database'], (ctx) => {

    success('consumerFiber DatabaseService Is Ready')
    consumerStarted++
    assert.equal(ctx.database.status, 'ready')

    // 回调的返回值是 consumer 的清理函数。
    return () => {
      success('consumerFiber Dispose consumerStoped++')
      consumerStopped++
    }
  })

  await sleep()
  assert.equal(consumerStarted, 0)

  // 故意不 await：DatabaseService 的初始化正在等待 ready 事件。
  const databaseFiber = root.plugin(DatabaseService)
  await sleep()
  assert.equal(consumerStarted, 0)

  // 模拟数据库连接成功。provider 和 consumer 随后依次变为 ACTIVE。
  success('emit Event learning/database-ready')
  root.emit('learning/database-ready')
  await databaseFiber
  await consumerFiber
  assert.equal(consumerStarted, 1)

  // provider 消失后，依赖它的 consumer 自动卸载并回到等待状态。
  success('call databaseFiber.dispose')
  await databaseFiber.dispose()
  await sleep()
  assert.equal(consumerStopped, 1)

  success('call cusumerFiber.dispose')
  await consumerFiber.dispose()
  await root.fiber.dispose()
  success('consumer 只在服务完全就绪后启动，并在 provider 销毁后自动停止')
}

await main()

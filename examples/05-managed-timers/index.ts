import assert from 'node:assert/strict'
import { Context } from 'cordis'
import Timer from '../../packages/timer/src/index.ts'
import { section, success } from '../shared.ts'

/**
 * 实例用途：演示 timer 服务如何把定时任务绑定到调用者的 Context。
 *
 * 与原生 setTimeout/setInterval 相比，这些 API 会注册 Cordis effect：
 * 插件销毁时不需要业务代码逐个寻找 timer handle，未完成任务会自动停止。
 *
 * 本案例使用很短的真实时间，便于直接通过 `tsx` 运行。正式单元测试通常
 * 应使用 Vitest fake timers，避免让测试速度依赖机器计时精度。
 * 轮询、心跳和延迟重试的产品应用见同目录 README.md。
 */

/**
 * 依次验证 timeout、取消函数、异步 interval、debounce 和 Context 清理。
 */
async function main() {
  section('05 - 生命周期安全的定时任务')

  const root = new Context()

  // 加载 Timer 后，它会向 Context 混入 timeout/interval 等便捷方法。
  await root.plugin(Timer)

  // callback 重载返回 disposer；定时器正常触发后只执行一次。
  let timeoutCalls = 0
  root.timeout(() => { timeoutCalls++ }, 10)
  await root.timeout(25)
  assert.equal(timeoutCalls, 1)

  // 在触发前调用 disposer，底层 clearTimeout 会阻止回调执行。
  let cancelledCalls = 0
  const cancel = root.timeout(() => { cancelledCalls++ }, 10)
  cancel()
  await root.timeout(25)
  assert.equal(cancelledCalls, 0)

  // 不传 callback 时，interval 返回 AsyncIterableIterator。
  // for-await 的 break 会调用 iterator.return()，从而自动 clearInterval。
  let intervalTicks = 0
  for await (const _ of root.interval(5)) {
    intervalTicks++
    if (intervalTicks === 3) break
  }
  assert.equal(intervalTicks, 3)

  // debounce 会重置前一个 timer，因此连续调用只保留最后一组参数。
  const debouncedValues: number[] = []
  const debounced = root.debounce((value: number) => {
    debouncedValues.push(value)
  }, 10)
  debounced(1)
  debounced(2)
  debounced(3)
  await root.timeout(25)
  assert.deepEqual(debouncedValues, [3])

  // Promise 重载在 Context 销毁前不会完成。销毁后它应明确拒绝，
  // 这样调用者能区分“正常等到时间”和“所属插件已经停止”。
  const pendingTimeout = root.timeout(1000)
  const rejection = assert.rejects(pendingTimeout, /Context has been disposed/)
  await root.fiber.dispose()
  await rejection

  success('timeout、interval 和 debounce 都随 Context 销毁而安全停止')
}

await main()

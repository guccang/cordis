import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { section, sleep, success } from '../shared.ts'

/**
 * 实例用途：对比 Cordis 的五种事件派发模式。
 *
 * 学习目标：
 * - `emit` 同步执行全部监听器。
 * - `parallel` 并行等待全部监听器，并聚合所有异常。
 * - `serial` 顺序等待，遇到有效返回值后停止。
 * - `bail` 是同步短路版本。
 * - `waterfall` 通过 `next()` 组成中间件调用链。
 * 产品事件的选择方法和应用示例见同目录 README.md。
 */
declare module 'cordis' {
  interface Events {
    'learning/emit'(): void
    'learning/parallel'(): Promise<void>
    'learning/serial'(): number | undefined
    'learning/bail'(): string | undefined
    'learning/waterfall'(value: number, next: () => number): number
  }
}

/**
 * 注册五组事件监听器，分别验证它们的顺序、错误和返回值语义。
 */
async function main() {
  section('02 - 五种事件派发模式')

  const root = new Context()

  // emit 按注册顺序同步执行，不处理 Promise，也不聚合错误。
  const emitOrder: number[] = []
  root.on('learning/emit', () => { emitOrder.push(1) })
  root.on('learning/emit', () => { emitOrder.push(2) })
  root.emit('learning/emit')
  assert.deepEqual(emitOrder, [1, 2])

  // parallel 使用 Promise.allSettled：慢任务不会阻塞快任务开始执行。
  const parallelOrder: string[] = []
  root.on('learning/parallel', async () => {
    await sleep(10)
    parallelOrder.push('slow')
    throw new Error('slow failure')
  })
  root.on('learning/parallel', async () => {
    parallelOrder.push('fast')
    throw new Error('fast failure')
  })

  // 两个监听器都会完成，两个异常则被包装进同一个 AggregateError。
  const parallelError = await root.parallel('learning/parallel').catch(error => error)
  assert(parallelError instanceof AggregateError)
  assert.equal(parallelError.errors.length, 2)
  assert.deepEqual(parallelOrder, ['fast', 'slow'])

  // serial 顺序 await。0 虽然是假值，但在 Cordis 中仍是有效返回值。
  const serialOrder: number[] = []
  root.on('learning/serial', () => {
    serialOrder.push(1)
    return undefined
  })
  root.on('learning/serial', () => {
    serialOrder.push(2)
    return 0
  })
  root.on('learning/serial', () => {
    serialOrder.push(3)
    return 3
  })
  assert.equal(await root.serial('learning/serial'), 0)
  assert.deepEqual(serialOrder, [1, 2])

  // bail 与 serial 使用相同的短路规则，但整个过程是同步的。
  root.on('learning/bail', () => undefined)
  root.on('learning/bail', () => '')
  root.on('learning/bail', () => 'unreachable')
  assert.equal(root.bail('learning/bail'), '')

  // waterfall 只有在监听器主动调用 next() 时才会进入下一层。
  root.on('learning/waterfall', (value, next) => value + next())
  root.on('learning/waterfall', (value, next) => value * next())
  assert.equal(root.waterfall('learning/waterfall', 2, () => 3), 8)

  await root.fiber.dispose()
  success('同步、并行、短路与中间件式事件语义均符合预期')
}

await main()

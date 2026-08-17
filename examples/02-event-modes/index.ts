import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { section, sleep, success } from '../shared.ts'

declare module 'cordis' {
  interface Events {
    'learning/emit'(): void
    'learning/parallel'(): Promise<void>
    'learning/serial'(): number | undefined
    'learning/bail'(): string | undefined
    'learning/waterfall'(value: number, next: () => number): number
  }
}

section('02 - 五种事件派发模式')

const root = new Context()

const emitOrder: number[] = []
root.on('learning/emit', () => { emitOrder.push(1) })
root.on('learning/emit', () => { emitOrder.push(2) })
root.emit('learning/emit')
assert.deepEqual(emitOrder, [1, 2])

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

const parallelError = await root.parallel('learning/parallel').catch(error => error)
assert(parallelError instanceof AggregateError)
assert.equal(parallelError.errors.length, 2)
assert.deepEqual(parallelOrder, ['fast', 'slow'])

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

root.on('learning/bail', () => undefined)
root.on('learning/bail', () => '')
root.on('learning/bail', () => 'unreachable')
assert.equal(root.bail('learning/bail'), '')

root.on('learning/waterfall', (value, next) => value + next())
root.on('learning/waterfall', (value, next) => value * next())
assert.equal(root.waterfall('learning/waterfall', 2, () => 3), 8)

await root.fiber.dispose()
success('同步、并行、短路与中间件式事件语义均符合预期')

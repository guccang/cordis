import assert from 'node:assert/strict'
import { Context } from 'cordis'
import Timer from '../../packages/timer/src/index.ts'
import { section, success } from '../shared.ts'

section('05 - 生命周期安全的定时任务')

const root = new Context()
await root.plugin(Timer)

let timeoutCalls = 0
root.timeout(() => { timeoutCalls++ }, 10)
await root.timeout(25)
assert.equal(timeoutCalls, 1)

let cancelledCalls = 0
const cancel = root.timeout(() => { cancelledCalls++ }, 10)
cancel()
await root.timeout(25)
assert.equal(cancelledCalls, 0)

let intervalTicks = 0
for await (const _ of root.interval(5)) {
  intervalTicks++
  if (intervalTicks === 3) break
}
assert.equal(intervalTicks, 3)

const debouncedValues: number[] = []
const debounced = root.debounce((value: number) => {
  debouncedValues.push(value)
}, 10)
debounced(1)
debounced(2)
debounced(3)
await root.timeout(25)
assert.deepEqual(debouncedValues, [3])

const pendingTimeout = root.timeout(1000)
const rejection = assert.rejects(pendingTimeout, /Context has been disposed/)
await root.fiber.dispose()
await rejection

success('timeout、interval 和 debounce 都随 Context 销毁而安全停止')

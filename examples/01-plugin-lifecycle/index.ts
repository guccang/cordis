import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { section, success } from '../shared.ts'

declare module 'cordis' {
  interface Events {
    'learning/message'(message: string): void
  }
}

section('01 - 插件生命周期与资源自动回收')

const root = new Context()
const calls: string[] = []
let effectDisposed = 0

root.on('learning/message', (message) => {
  calls.push(`root:${message}`)
})

const parentFiber = await root.plugin(async function parent(ctx) {
  ctx.on('learning/message', (message) => {
    calls.push(`parent:${message}`)
  })

  ctx.effect(() => {
    return () => {
      effectDisposed++
    }
  }, 'learning parent resource')

  await ctx.plugin(function child(ctx) {
    ctx.on('learning/message', (message) => {
      calls.push(`child:${message}`)
    })
  })
})

root.emit('learning/message', 'before-dispose')
assert.deepEqual(calls, [
  'root:before-dispose',
  'parent:before-dispose',
  'child:before-dispose',
])

await parentFiber.dispose()
assert.equal(effectDisposed, 1)

calls.length = 0
root.emit('learning/message', 'after-dispose')
assert.deepEqual(calls, ['root:after-dispose'])

// dispose 可以安全地重复调用。
await parentFiber.dispose()
assert.equal(effectDisposed, 1)

await root.fiber.dispose()
success('父插件销毁后，子插件、监听器和 effect 均被自动清理')

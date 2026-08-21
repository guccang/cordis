import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { section, success } from '../shared.ts'

/**
 * 实例用途：演示插件、嵌套插件和 effect 如何绑定到 Fiber 生命周期。
 *
 * 学习目标：
 * 1. `ctx.plugin()` 返回的 Fiber 是插件实例的生命周期句柄。
 * 2. 子插件和事件监听器会成为父 Fiber 的资源。
 * 3. `ctx.effect()` 返回的清理函数会在 Fiber dispose 时自动执行。
 * 4. dispose 是幂等操作，可以安全地重复调用。
 *
 * 预期结果：父插件销毁后，只有注册在根 Context 上的监听器仍然存在。
 * 产品问题、接入方式和验收建议见同目录 README.md。
 */
declare module 'cordis' {
  interface Events {
    'learning/message'(message: string): void
  }
}

/**
 * 运行插件生命周期案例并用断言验证资源释放结果。
 */
async function main() {
  section('01 - 插件生命周期与资源自动回收')

  const root = new Context()
  const calls: string[] = []
  let effectDisposed = 0

  // 根监听器属于 root.fiber，不会随下面的 parentFiber 一起销毁。
  root.on('learning/message', (message) => {
    calls.push(`root:${message}`)
    success('root.on learning/message called => '+`root:${message}`)
  })

  let childFiber

  /** 父插件：集中注册本案例需要观察的所有局部资源。 */
  const parentFiber = await root.plugin(async function parent(ctx) {
    ctx.on('learning/message', (message) => {
      calls.push(`parent:${message}`)
      success('parentsFiber.ctx.on learning/message called => '+`parent:${message}`)
    })

    // effect 的返回值是 disposer。Cordis 会记录它，不需要手动保存。
    ctx.effect(() => {
      success('parentsFiber.ctx.effect')
      return () => {
        effectDisposed++
      }
    }, 'learning parent resource')

    // child Fiber 由 parent Fiber 创建，因此会随 parent 一起被回收。
    childFiber = await ctx.plugin(function child(ctx) {
      ctx.on('learning/message', (message) => {
        calls.push(`child:${message}`)
        success('parentsFiber.child.ctx.on learning/message called => '+`child:${message}`)
      })
    })
  })

  // dispose 前，三个不同生命周期层级的监听器都应收到事件。
  childFiber.ctx.emit('learning/message', 'before-dispose')
  assert.deepEqual(calls, [
    'root:before-dispose',
    'parent:before-dispose',
    'child:before-dispose',
  ])

  await parentFiber.dispose()
  assert.equal(effectDisposed, 1)

  // 清空观测数组后再次派发，确认父子监听器已经被注销。
  calls.length = 0
  root.emit('learning/message', 'after-dispose')
  assert.deepEqual(calls, ['root:after-dispose'])

  // dispose 可以安全地重复调用，清理函数不会执行第二次。
  await parentFiber.dispose()
  assert.equal(effectDisposed, 1)

  // 每个独立案例结束时都销毁 root，避免资源泄漏到下一个案例。
  await root.fiber.dispose()
  success('父插件销毁后，子插件、监听器和 effect 均被自动清理')
}

await main()

import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import Loader from '../../packages/loader/src/index.ts'
import { section, sleep, success, waitFor } from '../shared.ts'

declare module 'cordis' {
  interface Events {
    'learning/hmr-value'(): string
    'learning/hmr-disposed'(): void
  }
}

section('06 - YAML 配置、patch 与 HMR 错误回滚')

const pluginUrl = new URL('./plugin.ts', import.meta.url)
const pluginPath = fileURLToPath(pluginUrl)
const originalPlugin = await readFile(pluginPath, 'utf8')
const root = new Context()
let loaderFiber: Awaited<ReturnType<Context['plugin']>> | undefined
let disposed = 0

root.on('learning/hmr-disposed', () => { disposed++ })

try {
  loaderFiber = await root.plugin(Loader, { baseUrl: import.meta.url })
  await root.loader.create({
    name: '../../packages/include/src/index.ts',
    config: {
      path: './cordis.yml',
      patches: [
        { id: 'demo', name: './plugin.ts', config: { label: 'patched' } },
      ],
    },
  })

  await waitFor(() => root.bail('learning/hmr-value') === 'v1:patched')
  assert.equal(root.bail('learning/hmr-value'), 'v1:patched')

  // chokidar 建立监听是异步的；确认 HMR 服务存在后再等待 ready 稳定。
  await waitFor(() => (root as any).hmr)
  await sleep(500)

  const demoEntry = [...root.loader.entries()]
    .find(entry => entry.options.id === 'demo')
  assert(demoEntry)

  await demoEntry.update({ disabled: true })
  await root.loader.await()
  assert.equal(root.bail('learning/hmr-value'), undefined)

  await demoEntry.update({ disabled: false })
  await root.loader.await()
  assert.equal(root.bail('learning/hmr-value'), 'v1:patched')

  await writeFile(pluginPath, originalPlugin.replace("value = 'v1'", "value = 'v2'"))
  await waitFor(() => root.bail('learning/hmr-value') === 'v2:patched')
  assert(disposed > 0)

  // 写入语法错误。HMR 应保留当前的 v2 插件，而不是让应用失效。
  await writeFile(pluginPath, 'export function apply(ctx: any) {{{ broken\n')
  await sleep(800)
  assert.equal(root.bail('learning/hmr-value'), 'v2:patched')

  // 修复文件后，HMR 可以继续工作。
  await writeFile(pluginPath, originalPlugin.replace("value = 'v1'", "value = 'v3'"))
  await waitFor(() => root.bail('learning/hmr-value') === 'v3:patched')

  success('配置 patch、禁用/启用、热更新、失败回滚与修复恢复均成功')
} finally {
  await writeFile(pluginPath, originalPlugin)
  await sleep(200)
  await loaderFiber?.dispose()
  await root.fiber.dispose()
}

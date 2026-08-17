import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import Loader from '../../packages/loader/src/index.ts'
import { section, sleep, success, waitFor } from '../shared.ts'

/**
 * 实例用途：把 Loader、Include、Timer 和 HMR 串成一次完整集成演示。
 *
 * 学习目标：
 * 1. 从 YAML 创建插件配置树，并用 Include patch 覆盖配置。
 * 2. 通过 Entry.update() 动态禁用和重新启用插件。
 * 3. 修改插件源码后，HMR 销毁旧 Fiber 并加载新模块。
 * 4. 新源码有语法错误时回滚，保持旧插件继续工作。
 * 5. 文件修复后能够再次热更新，不需要重启进程。
 *
 * 注意：HMR 依赖 Node 模块加载缓存，本案例必须带 `--expose-internals` 运行。
 * 规则平台的应用方式、生产安全边界和发布建议见同目录 README.md。
 */
declare module 'cordis' {
  interface Events {
    'learning/hmr-value'(): string
    'learning/hmr-disposed'(): void
  }
}

/**
 * 运行配置和 HMR 集成流程。
 *
 * 函数会短暂改写同目录的 plugin.ts。无论断言成功还是失败，`finally`
 * 都会恢复原文件并销毁 watcher，保证示例运行后工作区保持干净。
 */
async function main() {
  section('06 - YAML 配置、patch 与 HMR 错误回滚')

  const pluginUrl = new URL('./plugin.ts', import.meta.url)
  const pluginPath = fileURLToPath(pluginUrl)

  // 保存完全一致的原始文本，finally 中会逐字恢复它。
  const originalPlugin = await readFile(pluginPath, 'utf8')
  const root = new Context()
  let loaderFiber: Awaited<ReturnType<Context['plugin']>> | undefined
  let disposed = 0

  root.on('learning/hmr-disposed', () => { disposed++ })

  try {
    // baseUrl 决定 Loader 如何解析下面所有相对路径。
    loaderFiber = await root.plugin(Loader, { baseUrl: import.meta.url })

    // Include 读取 cordis.yml。patch 根据稳定 id 找到 demo 条目，
    // 并在插件运行前把 label 从 yaml 覆盖为 patched。
    await root.loader.create({
      name: '../../packages/include/src/index.ts',
      config: {
        path: './cordis.yml',
        patches: [
          { id: 'demo', name: './plugin.ts', config: { label: 'patched' } },
        ],
      },
    })

    // bail 直接取得第一个插件返回值，适合查询当前激活的模块版本。
    await waitFor(() => root.bail('learning/hmr-value') === 'v1:patched')
    assert.equal(root.bail('learning/hmr-value'), 'v1:patched')

    // chokidar 建立监听是异步的；确认 HMR 服务存在后再等待 ready 稳定。
    await waitFor(() => (root as any).hmr)
    await sleep(500)

    // entries() 会递归遍历 Include 子树；配置 id 是定位条目的稳定标识。
    const demoEntry = [...root.loader.entries()]
      .find(entry => entry.options.id === 'demo')
    assert(demoEntry)

    // disabled=true 销毁 Fiber，再改回 false 会按原配置重新创建 Fiber。
    await demoEntry.update({ disabled: true })
    await root.loader.await()
    assert.equal(root.bail('learning/hmr-value'), undefined)

    await demoEntry.update({ disabled: false })
    await root.loader.await()
    assert.equal(root.bail('learning/hmr-value'), 'v1:patched')

    // 第一次源码更新：等待查询值变化，并确认旧 effect 的 disposer 已运行。
    await writeFile(pluginPath, originalPlugin.replace("value = 'v1'", "value = 'v2'"))
    await waitFor(() => root.bail('learning/hmr-value') === 'v2:patched')
    assert(disposed > 0)

    // 写入语法错误。HMR 重新 import 失败，应恢复模块缓存并保留 v2。
    await writeFile(pluginPath, 'export function apply(ctx: any) {{{ broken\n')
    await sleep(800)
    assert.equal(root.bail('learning/hmr-value'), 'v2:patched')

    // 修复文件后，watcher 继续工作，应用无需重启即可升级到 v3。
    await writeFile(pluginPath, originalPlugin.replace("value = 'v1'", "value = 'v3'"))
    await waitFor(() => root.bail('learning/hmr-value') === 'v3:patched')

    success('配置 patch、禁用/启用、热更新、失败回滚与修复恢复均成功')
  } finally {
    // 先恢复文件，再关闭 Loader/HMR，避免把演示修改留在 Git 工作区。
    await writeFile(pluginPath, originalPlugin)
    await sleep(200)
    await loaderFiber?.dispose()
    await root.fiber.dispose()
  }
}

await main()

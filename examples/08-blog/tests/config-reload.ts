import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from 'cordis'
import Loader from '../../../packages/loader/src/index.ts'
import type {} from '../../../packages/hmr/src/index.ts'
import { section, sleep, success } from '../../shared.ts'

/**
 * 实例用途：验证“配置文件是应用组合的唯一事实来源”。
 *
 * 测试不会改写仓库中的 cordis.yml，而是在临时目录创建等价的 JSON 配置：
 * 1. 启动文件存储和 Web UI；
 * 2. 保存配置，把存储目录从 A 切换到 B，并禁用 Web UI；
 * 3. 再次保存配置，重新启用 Web UI。
 *
 * 整个过程只运行一个 Node 进程。旧 Fiber 的文件目录和 HTTP 端口都会
 * 被释放，新 Fiber 使用最新配置恢复服务，证明这不是“读取一次配置”。
 */
async function main() {
  section('08 - 配置文件与运行时热更新')

  const temp = await mkdtemp(join(tmpdir(), 'cordis-blog-config-'))
  const configFile = join(temp, 'cordis.json')
  const storeA = join(temp, 'blogs-a')
  const storeB = join(temp, 'blogs-b')
  const root = new Context()
  let loaderFiber: Awaited<ReturnType<Context['plugin']>> | undefined

  // 配置条目可以使用 file: URL，因此临时配置不依赖仓库相对路径。
  const moduleUrl = (path: string) => new URL(path, import.meta.url).href

  /** 写入一份完整配置；Include 会按稳定 id 计算增删改。 */
  async function writeConfig(storeDir: string, webDisabled: boolean) {
    const entries = [
      {
        id: 'timer',
        name: moduleUrl('../../../packages/timer/src/index.ts'),
      },
      {
        id: 'hmr',
        name: moduleUrl('../../../packages/hmr/src/index.ts'),
        config: {
          root: [basename(configFile)],
          ignored: [],
          debounce: 50,
        },
      },
      {
        id: 'blog',
        name: moduleUrl('../../../packages/blog/blog/src/index.ts'),
      },
      {
        id: 'blog-store-filesystem',
        name: moduleUrl('../../../packages/blog/blog-store-filesystem/src/index.ts'),
        config: { dir: storeDir },
      },
      {
        id: 'blog-web-ui',
        name: moduleUrl('../../../packages/blog/blog-web-ui/src/index.ts'),
        disabled: webDisabled,
        config: { host: '127.0.0.1', port: 0 },
      },
    ]
    await writeFile(configFile, JSON.stringify(entries, null, 2), 'utf8')
  }

  /** 异步轮询，专门等待 watcher 完成配置刷新。 */
  async function waitForAsync(predicate: () => Promise<boolean>, timeout = 8000) {
    const start = Date.now()
    while (!await predicate()) {
      if (Date.now() - start >= timeout) {
        throw new Error(`waitForAsync timed out after ${timeout}ms`)
      }
      await sleep(50)
    }
  }

  try {
    await writeConfig(storeA, false)

    let readyResolve!: (url: string) => void
    let ready = new Promise<string>((resolve) => { readyResolve = resolve })
    root.on('blog/web-ready', url => readyResolve(url))

    loaderFiber = await root.plugin(Loader, { baseUrl: import.meta.url })
    await root.loader.create({
      name: '../../../packages/include/src/index.ts',
      config: { path: pathToFileURL(configFile).href },
    })

    const firstUrl = await ready
    await root.blog.create('from-config-a', '由配置 A 创建。')
    assert(existsSync(join(storeA, 'from-config-a.md')))
    assert.equal((await fetch(firstUrl)).status, 200)

    // chokidar 的 ready 是异步的，稳定后再改配置，避免漏掉第一次保存。
    await waitForAsync(async () => !!root.hmr)
    await sleep(500)

    // 同一次配置更新切换 provider 参数并禁用 consumer。
    await writeConfig(storeB, true)
    await waitForAsync(async () => {
      if (!root.get('blog')) return false
      return (await root.blog.list()).length === 0
    })
    await root.blog.create('from-config-b', '由热更新后的配置 B 创建。')
    assert(existsSync(join(storeB, 'from-config-b.md')))
    await assert.rejects(fetch(firstUrl))
    success('保存配置后切换存储目录并关闭 Web UI，旧数据与端口均未泄漏')

    // 再次保存配置即可恢复 Web UI，无需重启 Context 或 Node 进程。
    ready = new Promise<string>((resolve) => { readyResolve = resolve })
    await writeConfig(storeB, false)
    const secondUrl = await ready
    const html = await (await fetch(secondUrl)).text()
    assert(html.includes('from-config-b'))
    success('再次保存配置后 Web UI 自动恢复，并读取新 provider 中的数据')
  } finally {
    await loaderFiber?.dispose()
    await root.fiber.dispose()
    await rm(temp, { recursive: true, force: true })
  }
}

await main()

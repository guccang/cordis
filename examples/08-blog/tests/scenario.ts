import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from 'cordis'
import BlogService from '@cordisjs/example-blog'
import FsBlogStore from '@cordisjs/example-blog-store-filesystem'
import MemoryBlogStore from '@cordisjs/example-blog-store-memory'
import * as webUi from '@cordisjs/example-blog-web-ui'
import * as aiSummary from '@cordisjs/example-blog-ai-summary'
import { section, sleep, success } from '../../shared.ts'

/**
 * 实例用途:参考 go_blog,用 Cordis 实现一个简单的博客系统。
 *
 * 学习目标:
 * - 博客核心服务只面向存储抽象编程,存储是可插拔的 provider(内存/文件);
 * - `static inject` 让 blog 服务跟随存储提供者的就绪状态自动上下线;
 * - hook 事件(blog/created 等)只带元数据,AI 等能力以订阅者身份接入;
 * - 08 复用 07 的 llm 服务,展示案例之间的组合。
 *
 * 运行方式:
 * - 无密钥:前六幕全部通过,AI 摘要幕自动跳过;
 * - 有密钥:`$env:DEEPSEEK_API_KEY="sk-..."` 后追加真实 AI 摘要调用。
 */
async function main() {
  section('08 - 博客系统:服务、事件与可插拔存储')

  const root = new Context()

  // 第 1 幕:blog 服务声明了 blog-store 依赖,存储注册前服务不可用。
  root.plugin(BlogService)
  await sleep()
  assert.equal(root.get('blog'), undefined)

  const memoryFiber = root.plugin(MemoryBlogStore)
  await memoryFiber
  assert(root.get('blog'))
  success('blog 服务在 blog-store 提供者就绪后才可用')

  // 第 2 幕:观察者以事件订阅方式接入,只收到元数据。
  const events: string[] = []
  root.on('blog/created', meta => events.push(`created:${meta.title}`))
  root.on('blog/updated', meta => events.push(`updated:${meta.title}`))
  root.on('blog/opened', meta => events.push(`opened:${meta.title}`))
  root.on('blog/deleted', title => events.push(`deleted:${title}`))

  // 第 3 幕:CRUD 与搜索,并验证 hook 事件的顺序与内容。
  await root.blog.create('cordis-notes', '# Cordis\n服务、事件与 Fiber 生命周期。')
  await root.blog.create('weekend', '周末随笔。')
  await root.blog.update('weekend', '周末随笔 v2。')

  const opened = await root.blog.open('cordis-notes')
  assert(opened)
  assert(opened.content.includes('Fiber'))

  const hits = await root.blog.search('cordis')
  assert.deepEqual(hits.map(meta => meta.title), ['cordis-notes'])

  assert.equal(await root.blog.remove('weekend'), true)
  assert.equal((await root.blog.list()).length, 1)
  assert.deepEqual(events, [
    'created:cordis-notes',
    'created:weekend',
    'updated:weekend',
    'opened:cordis-notes',
    'deleted:weekend',
  ])
  success('CRUD 与搜索完成,hook 事件按操作顺序发出且只含元数据')

  // 第 4 幕:并发写同一标题。同一标题的写操作被串行化,因此:
  // 两个并发 create 恰好一个成功、只发出一次 blog/created;
  // update 与 remove 并发时,无论谁先执行,博客都不会
  // “删除后又被半截更新复活”。
  const creates = await Promise.allSettled([
    root.blog.create('race', '并发写入 A'),
    root.blog.create('race', '并发写入 B'),
  ])
  assert.equal(creates.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(events.filter(e => e === 'created:race').length, 1)

  await root.blog.create('victim', '原始内容')
  await Promise.allSettled([
    root.blog.update('victim', '更新内容'),
    root.blog.remove('victim'),
  ])
  assert.equal(await root.blog.read('victim'), undefined)
  success('同标题写操作串行化:并发 create 恰好成功一次,update/remove 并发无复活')

  // 第 5 幕:存储提供者热替换。内存存储下线后 blog 服务随之不可用;
  // 文件存储接手后服务恢复,数据以 .md 文件持久化。
  await memoryFiber.dispose()
  await sleep()
  assert.equal(root.get('blog'), undefined)

  const dir = await mkdtemp(join(tmpdir(), 'cordis-blog-'))
  const fsFiber = root.plugin(FsBlogStore, { dir })
  await fsFiber
  assert(root.get('blog'))

  await root.blog.create('persisted', '重启后仍在的博客。')
  assert(existsSync(join(dir, 'persisted.md')))
  success('存储从内存热替换为文件系统,blog 服务自动恢复,博客落盘为 .md')

  // 第 6 幕:Web UI 插件。端口 0 表示系统分配,就绪事件给出真实地址;
  // 列表、阅读、搜索、表单写操作都走 blog 服务,hook 事件照常触发。
  const webReady = new Promise<string>((resolve) => {
    root.once('blog/web-ready', resolve)
  })
  const webFiber = root.plugin(webUi, { port: 0 })
  const baseURL = await webReady

  const listHtml = await (await fetch(`${baseURL}/`)).text()
  assert(listHtml.includes('persisted'))

  const viewHtml = await (await fetch(`${baseURL}/blog/${encodeURIComponent('persisted')}`)).text()
  assert(viewHtml.includes('重启后仍在的博客'))

  const searchHtml = await (await fetch(`${baseURL}/?q=${encodeURIComponent('重启')}`)).text()
  assert(searchHtml.includes('persisted'))
  const missHtml = await (await fetch(`${baseURL}/?q=${encodeURIComponent('不存在的词')}`)).text()
  assert(missHtml.includes('暂无博客'))

  await fetch(`${baseURL}/blog`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ title: 'web-post', content: '来自 Web 表单。' }),
  })
  assert((await root.blog.list()).some(meta => meta.title === 'web-post'))
  assert(events.includes('created:web-post'))

  await fetch(`${baseURL}/blog/web-post/delete`, { method: 'POST' })
  assert(!(await root.blog.list()).some(meta => meta.title === 'web-post'))

  // 插件下线即释放端口:后续请求立刻连接失败。
  await webFiber.dispose()
  await assert.rejects(fetch(`${baseURL}/`))
  success('Web UI 提供浏览/搜索/新建/删除,写操作触发 hook 事件,插件下线即释放端口')

  // 第 7 幕(可选):AI 摘要插件消费 07 的 llm 服务。
  if (process.env.DEEPSEEK_API_KEY) {
    // 使用运行时 URL 加载可选案例，未安装 07 时前六幕仍可独立运行。
    const llmUrl = new URL('../../07-llm-deepseek/llm.ts', import.meta.url).href
    const deepseekUrl = new URL('../../07-llm-deepseek/deepseek.ts', import.meta.url).href
    const [{ LlmRuntime }, deepseek] = await Promise.all([
      import(llmUrl),
      import(deepseekUrl),
    ])
    root.plugin(LlmRuntime)
    root.plugin(deepseek)
    root.plugin(aiSummary)

    const summarized = new Promise<string>((resolve) => {
      root.once('blog/summarized', (title, summary) => resolve(summary))
    })
    await root.blog.create(
      'cordis-review',
      'Cordis 把应用拆成插件:服务通过 Context 注入,事件按模式派发,'
      + 'Fiber 统一管理生命周期,热更新因此成为默认能力而非补丁。',
    )
    const summary = await summarized
    assert(summary.length > 0)
    console.log(`  AI 摘要:${summary}`)
    success('blog/created 触发 AI 摘要,博客核心与 AI 插件互不依赖')
  } else {
    success('未设置 DEEPSEEK_API_KEY,跳过 AI 摘要幕(前六幕已覆盖核心能力)')
  }

  await root.fiber.dispose()
  await rm(dir, { recursive: true, force: true })
  success('根 fiber 销毁,全部服务与事件监听器随之清理')
}

await main()

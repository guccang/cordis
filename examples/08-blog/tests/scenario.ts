import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

  // 第 3.1 幕：对齐 go blog-agent 的权限、标签、统计和分页查询。
  const privateMeta = await root.blog.create('private-notes', '只允许管理员阅读。', {
    access: 'private',
    tags: ['Cordis', 'cordis', '日记'],
  })
  assert.deepEqual(privateMeta.tags, ['cordis', '日记'])
  assert.equal(await root.blog.open('private-notes'), undefined)
  const privateOpened = await root.blog.open('private-notes', { authenticated: true })
  assert.equal(privateOpened?.accessCount, 1)

  await root.blog.create('protected-notes', '需要文章密码。', {
    access: 'protected',
    tags: ['秘密'],
    password: 'open-sesame',
  })
  assert.equal(await root.blog.open('protected-notes', { password: 'wrong' }), undefined)
  assert.equal((await root.blog.open('protected-notes', { password: 'open-sesame' }))?.title, 'protected-notes')
  const safeRead = await root.blog.read('protected-notes')
  assert(safeRead)
  assert.equal(Object.hasOwn(safeRead, 'passwordHash'), false)

  const firstPage = await root.blog.query({ keyword: '允许 管理员', limit: 1 })
  assert.equal(firstPage.total, 1)
  assert.equal(firstPage.items[0].title, 'private-notes')
  assert((await root.blog.tags()).some(tag => tag.name === 'cordis' && tag.count === 1))
  const updatedPrivate = await root.blog.update('private-notes', '修订后的私有正文。', { tags: ['修订'] })
  assert.equal(updatedPrivate.modifyCount, 1)
  success('公开/私有/密码保护、标签、分页搜索与访问/修改统计均可用')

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
  const persistedBefore = await root.blog.read('persisted')
  assert(persistedBefore)
  await root.blog.update('persisted', '重启后仍在的博客，且元数据被保留。', {
    access: 'public',
    tags: ['持久化'],
  })
  const persistedAfter = await root.blog.read('persisted')
  assert(persistedAfter)
  assert.equal(persistedAfter.createTime, persistedBefore.createTime)
  assert.equal(persistedAfter.modifyCount, 1)
  const persistedDocument = await readFile(join(dir, 'persisted.md'), 'utf8')
  assert(persistedDocument.startsWith('<!-- cordis-blog-meta:'))
  assert(persistedDocument.endsWith('重启后仍在的博客，且元数据被保留。'))

  // 旧版纯 Markdown 没有元数据头，也必须能直接被新存储读取。
  await writeFile(join(dir, 'legacy.md'), '# 旧文章\n不需要迁移脚本。', 'utf8')
  const legacy = await root.blog.read('legacy')
  assert.equal(legacy?.access, 'public')
  assert(legacy?.content.includes('不需要迁移脚本'))
  success('文件存储保留标签/权限/统计和创建时间,旧 Markdown 无需迁移即可读取')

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
  assert(viewHtml.includes('重启后仍在的博客，且元数据被保留'))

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

  // 第 6.1 幕：在独立端口启用管理员密码，验收 blog-agent 的核心 Web 工作流。
  await root.blog.create('public-guide', '# 公开指南\n\n**任何人**都能阅读。', {
    access: 'public',
    tags: ['guide'],
  })
  await root.blog.create('private-guide', '管理员私有资料。', {
    access: 'private',
    tags: ['guide', 'private'],
  })
  await root.blog.create('password-guide', '访客输入文章密码后可读。', {
    access: 'protected',
    password: 'article-pass',
    tags: ['guide'],
  })
  const largeContent = `# 大文档\n\n${'分块阅读测试行。\n'.repeat(24_000)}LARGE-END-MARKER`
  await root.blog.create('large-guide', largeContent, {
    access: 'public',
    tags: ['guide', 'large'],
  })
  await root.blog.create('large-private-guide', largeContent, {
    access: 'private',
    tags: ['guide', 'large'],
  })

  const secureReady = new Promise<string>((resolve) => root.once('blog/web-ready', resolve))
  const secureWebFiber = root.plugin(webUi, {
    port: 0,
    auth: { username: 'admin', password: 'admin-pass' },
    mediaDir: join(dir, 'media'),
    pageSize: 2,
    shareDays: 3,
  })
  const secureURL = await secureReady

  const guestHome = await (await fetch(secureURL)).text()
  assert(guestHome.includes('public-guide'))
  assert(!guestHome.includes('private-guide'))
  const publicRoom = await (await fetch(`${secureURL}/public`)).text()
  assert(publicRoom.includes('PUBLIC READING ROOM'))
  assert(publicRoom.includes('id="blog-container"'))
  assert(publicRoom.includes('public-guide'))
  assert(!publicRoom.includes('private-guide'))
  const largeReaderHtml = await (await fetch(`${secureURL}/get?blogname=large-guide`)).text()
  assert(largeReaderHtml.includes('data-large-blog="true"'))
  assert(largeReaderHtml.includes('id="largeBlogControls"'))
  assert(!largeReaderHtml.includes('LARGE-END-MARKER'))
  const guestTagPage = await (await fetch(`${secureURL}/tag?tag=guide`)).text()
  assert(guestTagPage.includes('data-page="tags"'))
  assert(guestTagPage.includes('public-guide'))
  assert(!guestTagPage.includes('private-guide'))
  const publicAlias = await (await fetch(`${secureURL}/get?blogname=public-guide`)).text()
  assert(publicAlias.includes('data-page="get-public"'))
  assert(publicAlias.includes('任何人'))
  assert.equal((await fetch(`${secureURL}/blog/private-guide`)).status, 404)
  const passwordPrompt = await (await fetch(`${secureURL}/get?blogname=password-guide`)).text()
  assert(passwordPrompt.includes('data-page="diary-password"'))
  assert(passwordPrompt.includes('name="diary_pwd"'))
  const passwordError = await (await fetch(`${secureURL}/get?blogname=password-guide&diary_pwd=wrong`)).text()
  assert(passwordError.includes('data-page="diary-password-error"'))
  assert(passwordError.includes('密码错误'))
  const protectedHtml = await (await fetch(`${secureURL}/get?blogname=password-guide&diary_pwd=article-pass`)).text()
  assert(protectedHtml.includes('访客输入文章密码后可读'))

  const badLogin = await fetch(`${secureURL}/login`, {
    method: 'POST',
    body: new URLSearchParams({ username: 'admin', password: 'wrong' }),
  })
  assert.equal(badLogin.status, 401)
  const goodLogin = await fetch(`${secureURL}/login`, {
    method: 'POST',
    // 浏览器原生表单在本机文件/特殊导航上下文中可能发送 Origin: null；
    // 仅回环地址允许这种来源，确保真实浏览器登录不会被 CSRF 检查误伤。
    headers: { origin: 'null' },
    redirect: 'manual',
    body: new URLSearchParams({ username: 'admin', password: 'admin-pass' }),
  })
  assert.equal(goodLogin.status, 303)
  const cookie = goodLogin.headers.get('set-cookie')?.split(';', 1)[0]
  assert(cookie)

  const adminHome = await (await fetch(`${secureURL}/?q=private-guide`, { headers: { cookie } })).text()
  assert(adminHome.includes('private-guide'))
  const portalHtml = await (await fetch(`${secureURL}/main`, { headers: { cookie } })).text()
  assert.equal((portalHtml.match(/class="quick-item(?: primary)?"/g) ?? []).length, 6)
  assert(portalHtml.includes('id="moreMenuButton"'))
  assert(portalHtml.includes('class="daily-quote"'))
  assert(portalHtml.includes('class="recent-preview"'))
  const pasteDemoResponse = await fetch(`${secureURL}/image-paste-demo`, { headers: { cookie } })
  assert.match(pasteDemoResponse.headers.get('content-security-policy') ?? '', /img-src[^;]*blob:/)
  assert((await pasteDemoResponse.text()).includes('data-page="image-paste-demo"'))

  // 登录后的文章详情不是只读接口演示，而是与 go_blog 一致的文章工作台：
  // 侧栏负责元数据/权限，主区域负责编辑、双栏和预览三种视图。
  const workspaceHtml = await (await fetch(`${secureURL}/blog/private-guide`, {
    headers: { cookie },
  })).text()
  assert(workspaceHtml.includes('data-page="get"'))
  assert(workspaceHtml.includes('id="articleEditor"'))
  assert(workspaceHtml.includes('data-view-mode="editor-only"'))
  assert(workspaceHtml.includes('data-view-mode="split"'))
  assert(workspaceHtml.includes('data-view-mode="preview-only"'))
  assert(workspaceHtml.includes('data-mobile-view-toggle'))
  assert.match(workspaceHtml, /form="articleEditor"[^>]+name="access"/)
  assert(workspaceHtml.includes('管理员私有资料'))
  const largeWorkspaceHtml = await (await fetch(`${secureURL}/blog/large-guide`, {
    headers: { cookie },
  })).text()
  assert(largeWorkspaceHtml.includes('大文档只读模式'))
  assert(largeWorkspaceHtml.includes('data-large-blog="true"'))
  assert(!largeWorkspaceHtml.includes('class="media-input"'))
  assert(!largeWorkspaceHtml.includes('LARGE-END-MARKER'))

  for (const route of ['/index', '/main', '/link', '/editor', '/image-paste-demo', '/search?match=guide', '/tag?tag=guide', '/list', '/tags']) {
    const response = await fetch(`${secureURL}${route}`, { headers: { cookie } })
    assert.equal(response.status, 200, `${route} 应返回完整页面`)
    assert((await response.text()).includes('data-theme="classic"'))
  }
  const archiveHtml = await (await fetch(`${secureURL}/link`, { headers: { cookie } })).text()
  assert(archiveHtml.includes('data-page="link"'))
  assert(archiveHtml.includes('class="library-intro site-page-hero"'))
  assert(archiveHtml.includes('id="blogContainer"'))
  assert(archiveHtml.includes('id="blogFilterBar"'))
  assert(archiveHtml.includes('id="search-command-select"'))
  assert(archiveHtml.includes('id="loadMoreBlogs"'))
  assert(archiveHtml.includes('class="blog-card-preview"'))
  const queryHtml = await (await fetch(`${secureURL}/search?match=guide`, { headers: { cookie } })).text()
  assert(queryHtml.includes('data-page="search"'))
  assert(queryHtml.includes('id="searchPageForm"'))
  assert(queryHtml.includes('class="search-result"'))

  const apiPage = await (await fetch(`${secureURL}/api/blogs?q=guide&limit=2`, {
    headers: { cookie },
  })).json() as { total: number; items: Array<{ title: string }> }
  assert(apiPage.total >= 3)
  assert.equal(apiPage.items.length, 2)

  const summaryPage = await (await fetch(`${secureURL}/api/blogs/page?limit=2`, { headers: { cookie } })).json() as {
    items: Array<{ title: string; url: string }>
    has_more: boolean
  }
  assert.equal(summaryPage.items.length, 2)
  assert(summaryPage.items.every(item => item.url.startsWith('/get?blogname=')))
  assert.equal(summaryPage.has_more, true)

  const ftsPage = await (await fetch(`${secureURL}/api/blogs/fts?q=${encodeURIComponent('公开')}`, {
    headers: { cookie },
  })).json() as { items: Array<{ title: string; snippet: string }>; next_offset: number }
  assert(ftsPage.items.some(item => item.title === 'public-guide' && item.snippet.includes('任何人')))
  assert.equal(ftsPage.next_offset, ftsPage.items.length)

  const compatSave = await fetch(`${secureURL}/save`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ title: 'compat-post', content: '兼容保存接口。', authtype: 'private', tags: '兼容|接口' }),
  })
  assert.equal(await compatSave.text(), 'save successfully! ret=0')
  const compatModify = await fetch(`${secureURL}/modify`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ title: 'compat-post', content: '兼容修改接口。', auth_type: 'public', tags: '兼容|修改' }),
  })
  assert.equal(await compatModify.text(), 'Content received successfully! ret=0')
  assert.equal((await root.blog.read('compat-post'))?.access, 'public')
  const compatDelete = await fetch(`${secureURL}/delete`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ title: 'compat-post' }),
  })
  assert.equal(await compatDelete.text(), 'Content received successfully! ret=0')
  assert.equal(await root.blog.read('compat-post'), undefined)

  const previewResponse = await fetch(`${secureURL}/preview`, {
    method: 'POST',
    body: new URLSearchParams({ content: '# 标题\n<script>alert(1)</script>\n**加粗**' }),
  })
  const previewResult = await previewResponse.json() as { html: string }
  assert(previewResult.html.includes('<h1>标题</h1>'))
  assert(previewResult.html.includes('&lt;script&gt;'))
  assert(!previewResult.html.includes('<script>'))

  const shareHtml = await (await fetch(`${secureURL}/blog/private-guide/share`, {
    method: 'POST',
    headers: { cookie },
  })).text()
  const shareURL = shareHtml.match(/data-share-url readonly value="([^"]+)"/)?.[1]
  assert(shareURL)
  const sharedHtml = await (await fetch(shareURL)).text()
  assert(sharedHtml.includes('管理员私有资料'))

  const publicShare = await (await fetch(`${secureURL}/api/createshare`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ blogname: 'public-guide' }),
  })).json() as { mode: string; url: string }
  assert.equal(publicShare.mode, 'public')
  assert((await (await fetch(publicShare.url)).text()).includes('任何人'))
  const privateShare = await (await fetch(`${secureURL}/api/createshare`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ blogname: 'private-guide' }),
  })).json() as { mode: string; url: string; pwd: string }
  assert.equal(privateShare.mode, 'protected')
  assert(privateShare.pwd)
  assert((await (await fetch(privateShare.url)).text()).includes('管理员私有资料'))
  const largePrivateShare = await (await fetch(`${secureURL}/api/createshare`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ blogname: 'large-private-guide' }),
  })).json() as { url: string }
  const largeSharedHtml = await (await fetch(largePrivateShare.url)).text()
  assert(largeSharedHtml.includes('data-large-blog="true"'))
  assert(largeSharedHtml.includes('data-content-url='))
  assert(!largeSharedHtml.includes('LARGE-END-MARKER'))
  const largeShareLocation = new URL(largePrivateShare.url)
  const sharedLargeChunk = await fetch(`${secureURL}/api/blog/content?${new URLSearchParams({
    blogname: 'large-private-guide',
    share: largeShareLocation.searchParams.get('name') ?? '',
    key: largeShareLocation.searchParams.get('pwd') ?? '',
  })}`)
  assert.equal(sharedLargeChunk.status, 200)
  assert.equal(((await sharedLargeChunk.json()) as { has_more: boolean }).has_more, true)

  const mediaUpload = await fetch(`${secureURL}/media?filename=${encodeURIComponent('pixel.png')}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/png' },
    body: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  })
  assert.equal(mediaUpload.status, 201)
  const media = await mediaUpload.json() as { url: string; viewUrl: string; markdown: string }
  assert(media.markdown.startsWith('![pixel.png]'))
  const mediaGet = await fetch(`${secureURL}${media.url}`)
  assert.equal(mediaGet.status, 200)
  assert.equal(mediaGet.headers.get('content-type'), 'image/png')
  const mediaViewer = await fetch(`${secureURL}${media.viewUrl}`, { headers: { cookie } })
  assert.equal(mediaViewer.status, 200)
  const mediaViewerHtml = await mediaViewer.text()
  assert(mediaViewerHtml.includes('附件预览'))
  assert(mediaViewerHtml.includes('pixel.png'))
  assert(mediaViewerHtml.includes(media.url))

  const multipart = new FormData()
  multipart.append('file', new Blob(['# 兼容媒体预览\n\nMarkdown 文件。'], { type: 'text/markdown' }), 'guide.md')
  const multipartUpload = await fetch(`${secureURL}/api/media/upload`, {
    method: 'POST',
    headers: { cookie },
    body: multipart,
  })
  assert.equal(multipartUpload.status, 200)
  const multipartMedia = await multipartUpload.json() as { url: string; name: string; mime_type: string; is_image: boolean }
  assert.equal(multipartMedia.name, 'guide.md')
  assert.equal(multipartMedia.mime_type, 'text/markdown')
  assert.equal(multipartMedia.is_image, false)
  const multipartViewer = await (await fetch(`${secureURL}${multipartMedia.url}`, { headers: { cookie } })).text()
  assert(multipartViewer.includes('guide.md'))
  assert(multipartViewer.includes('兼容媒体预览'))

  const htmlMultipart = new FormData()
  htmlMultipart.append('file', new Blob(['<!doctype html><h1>隔离预览</h1><script>document.body.dataset.executed="yes"</script>'], {
    type: 'text/html',
  }), 'preview.html')
  const htmlUpload = await fetch(`${secureURL}/api/media/upload`, {
    method: 'POST',
    headers: { cookie },
    body: htmlMultipart,
  })
  assert.equal(htmlUpload.status, 200)
  const htmlMedia = await htmlUpload.json() as { id: string; url: string }
  const htmlViewer = await (await fetch(`${secureURL}${htmlMedia.url}`, { headers: { cookie } })).text()
  assert(htmlViewer.includes(`/media/render/${htmlMedia.id}`))
  assert.equal((await fetch(`${secureURL}/media/render/${htmlMedia.id}`)).status, 401)
  const htmlRender = await fetch(`${secureURL}/media/render/${htmlMedia.id}`, { headers: { cookie } })
  assert.equal(htmlRender.status, 200)
  assert(htmlRender.headers.get('content-security-policy')?.startsWith('sandbox '))
  assert((await htmlRender.text()).includes('隔离预览'))

  const contentChunk = await (await fetch(`${secureURL}/api/content?title=public-guide&size=1024`)).json() as {
    content: string
    hasMore: boolean
  }
  assert(contentChunk.content.includes('公开指南'))
  assert.equal(contentChunk.hasMore, false)
  const compatChunk = await (await fetch(`${secureURL}/api/blog/content?blogname=public-guide`, {
    headers: { cookie },
  })).json() as { content: string; next_offset: number; has_more: boolean; total_bytes: number }
  assert(compatChunk.content.includes('公开指南'))
  assert.equal(compatChunk.has_more, false)
  assert(compatChunk.total_bytes >= compatChunk.next_offset)
  const largeChunk = await (await fetch(`${secureURL}/api/blog/content?blogname=large-guide`)).json() as {
    content: string
    next_offset: number
    has_more: boolean
    total_bytes: number
  }
  assert.equal(largeChunk.has_more, true)
  assert(largeChunk.next_offset > 0 && largeChunk.next_offset < largeChunk.total_bytes)
  assert(Buffer.byteLength(largeChunk.content, 'utf8') <= 128 * 1024)
  assert.equal(largeChunk.total_bytes, Buffer.byteLength(largeContent, 'utf8'))
  assert(!largeChunk.content.includes('LARGE-END-MARKER'))

  await secureWebFiber.dispose()
  success('登录隔离、密码文章、大文档分块、Markdown 预览、分页 API、限时分享和媒体上传均通过真实 HTTP 验收')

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

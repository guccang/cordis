import { createServer, IncomingMessage, ServerResponse } from 'node:http'
import { Context } from 'cordis'
import type { Blog } from '@cordisjs/example-blog'

declare module 'cordis' {
  interface Events {
    /** Web UI 完成端口绑定后触发,携带可访问的 baseURL。 */
    'blog/web-ready'(baseURL: string): void
  }
}

export interface Config {
  /** 监听端口;0 表示由系统分配空闲端口,实际端口通过 blog/web-ready 事件取得。 */
  port?: number
  /** 监听地址,默认 127.0.0.1。 */
  host?: string
}

export const name = 'blog-web-ui'
export const inject = ['blog']

/**
 * Web UI 插件:用 node:http 提供博客的浏览、搜索、新建、编辑和删除页面。
 *
 * 它是“外围能力即插件”的又一个例子:只依赖 blog 服务的公开 API,
 * 与存储实现、AI 摘要插件互不认识。HTTP 服务器的监听和关闭包在
 * 一个 effect 里,插件 fiber 销毁时端口立即释放。
 */
export function apply(ctx: Context, config: Config = {}) {
  const server = createServer((req, res) => {
    void handle(ctx, req, res).catch((error) => {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(String(error))
    })
  })

  ctx.effect(async () => {
    await new Promise<void>((resolve) => {
      server.listen(config.port ?? 0, config.host ?? '127.0.0.1', resolve)
    })
    const address = server.address()
    if (address && typeof address === 'object') {
      ctx.emit('blog/web-ready', `http://127.0.0.1:${address.port}`)
    }
    return () => new Promise<void>((resolve) => server.close(() => resolve()))
  }, 'blog-web-ui listen')
}

/** 路由分发:全部页面都由 blog 服务的数据实时渲染。 */
async function handle(ctx: Context, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)

  if (req.method === 'GET' && segments.length === 0) {
    return html(res, await listPage(ctx, url.searchParams.get('q') ?? ''))
  }
  if (req.method === 'GET' && segments[0] === 'blog' && segments.length === 2) {
    const blog = await ctx.blog.open(segments[1])
    if (!blog) return notFound(res)
    return html(res, viewPage(blog))
  }
  if (req.method === 'POST' && segments[0] === 'blog' && segments.length === 1) {
    const form = await readForm(req)
    await ctx.blog.create(form.get('title') ?? '', form.get('content') ?? '')
    return redirect(res, '/')
  }
  if (req.method === 'POST' && segments[0] === 'blog' && segments.length === 2) {
    const form = await readForm(req)
    await ctx.blog.update(segments[1], form.get('content') ?? '')
    return redirect(res, `/blog/${encodeURIComponent(segments[1])}`)
  }
  if (req.method === 'POST' && segments[0] === 'blog' && segments.length === 3 && segments[2] === 'delete') {
    await ctx.blog.remove(segments[1])
    return redirect(res, '/')
  }
  notFound(res)
}

/** 首页:博客列表 + 搜索框 + 新建表单。 */
async function listPage(ctx: Context, query: string): Promise<string> {
  const metas = query ? await ctx.blog.search(query) : await ctx.blog.list()
  const items = metas.map(meta => `
    <li>
      <a href="/blog/${encodeURIComponent(meta.title)}">${escapeHtml(meta.title)}</a>
      <time>${escapeHtml(meta.modifyTime)}</time>
    </li>`).join('')
  return page('博客列表', `
    <form method="get" action="/">
      <input name="q" value="${escapeHtml(query)}" placeholder="搜索标题或正文">
      <button type="submit">搜索</button>
    </form>
    <ul>${items || '<li>暂无博客</li>'}</ul>
    <h2>写新博客</h2>
    <form method="post" action="/blog">
      <input name="title" placeholder="标题" required>
      <textarea name="content" rows="6" placeholder="正文(Markdown)"></textarea>
      <button type="submit">发布</button>
    </form>`)
}

/** 阅读页:正文 + 编辑表单 + 删除按钮。 */
function viewPage(blog: Blog): string {
  return page(blog.title, `
    <p><a href="/">← 返回列表</a></p>
    <h1>${escapeHtml(blog.title)}</h1>
    <pre>${escapeHtml(blog.content)}</pre>
    <h2>编辑</h2>
    <form method="post" action="/blog/${encodeURIComponent(blog.title)}">
      <textarea name="content" rows="6">${escapeHtml(blog.content)}</textarea>
      <button type="submit">保存</button>
    </form>
    <form method="post" action="/blog/${encodeURIComponent(blog.title)}/delete">
      <button type="submit">删除</button>
    </form>`)
}

/** 读取 application/x-www-form-urlencoded 表单。 */
async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = ''
  for await (const chunk of req) body += chunk
  return new URLSearchParams(body)
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} - Cordis Blog</title>
<style>
  body { max-width: 40em; margin: 2em auto; padding: 0 1em; font-family: system-ui, sans-serif; }
  input, textarea { display: block; width: 100%; margin: 0.5em 0; box-sizing: border-box; }
  pre { white-space: pre-wrap; background: #f5f5f5; padding: 1em; }
  time { color: #888; font-size: 0.85em; margin-left: 0.5em; }
</style>
</head>
<body>${body}
</body>
</html>`
}

function html(res: ServerResponse, body: string) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body)
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { location })
  res.end()
}

function notFound(res: ServerResponse) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('404 Not Found')
}

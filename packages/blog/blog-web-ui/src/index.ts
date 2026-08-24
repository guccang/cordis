import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import type { Blog, BlogAccess, BlogMeta } from '@cordisjs/example-blog'
import { escapeHtml, renderMarkdown } from './markdown.ts'

declare module 'cordis' {
  interface Events {
    /** Web UI 完成端口绑定后触发，携带浏览器可访问地址。 */
    'blog/web-ready'(baseURL: string): void
  }
}

export interface AuthConfig {
  /** 登录账号，默认 admin。 */
  username?: string
  /** 仅供测试或本机临时使用；正式运行优先使用 passwordEnv。 */
  password?: string
  /** 读取管理员密码的环境变量名，例如 BLOG_ADMIN_PASSWORD。 */
  passwordEnv?: string
  /** 会话有效秒数，默认 24 小时。 */
  sessionTtlSeconds?: number
}

export interface Config {
  /** 监听端口；0 表示由系统分配空闲端口。 */
  port?: number
  /** 监听地址，默认 127.0.0.1。 */
  host?: string
  /** 每页文章数，范围 1~50，默认 10。 */
  pageSize?: number
  /** 分享链接有效天数，默认 7 天。 */
  shareDays?: number
  /** 媒体保存目录；未配置时关闭上传能力。 */
  mediaDir?: string
  /** 单个媒体文件上限，默认 10 MiB。 */
  maxUploadBytes?: number
  /** 配置后启用管理员登录；密码环境变量缺失时仅允许本机免登录模式。 */
  auth?: AuthConfig
}

interface Session {
  expiresAt: number
}

interface ShareGrant {
  title: string
  key: string
  expiresAt: number
  remaining: number
}

interface Runtime {
  ctx: Context
  config: Config
  username: string
  password?: string
  sessionTtlMs: number
  sessions: Map<string, Session>
  shares: Map<string, ShareGrant>
  mediaDir?: string
  baseURL?: string
}

export const name = 'blog-web-ui'
export const inject = ['blog']

/**
 * blog-agent 风格的完整博客 Web 边界。
 *
 * 已登录管理者可以创建、编辑、删除、分享和上传媒体；访客只能看到 public
 * 博客或凭文章密码/分享密钥打开受保护内容。全部内容操作仍然经过 ctx.blog，
 * 因而 Hook、并发保护和可替换存储不会被 HTTP 层绕开。
 */
export function apply(ctx: Context, config: Config = {}) {
  const runtime = createRuntime(ctx, config)
  const server = createServer((req, res) => {
    void handle(runtime, req, res).catch((error) => respondError(res, error))
  })

  ctx.effect(async () => {
    if (runtime.mediaDir) await mkdir(runtime.mediaDir, { recursive: true })
    const host = config.host ?? '127.0.0.1'
    if (!runtime.password && !isLoopback(host)) {
      throw new Error('blog-web-ui: 非本机监听必须通过 auth.passwordEnv 配置管理员密码')
    }
    if (config.auth && !runtime.password) {
      ctx.logger.warn('blog-web-ui: 未找到管理员密码，当前为仅限本机的免登录学习模式')
    }
    await new Promise<void>((resolveListen, reject) => {
      const onError = (error: Error) => reject(error)
      server.once('error', onError)
      server.listen(config.port ?? 0, host, () => {
        server.off('error', onError)
        resolveListen()
      })
    })
    const address = server.address()
    if (address && typeof address === 'object') {
      const displayHost = isLoopback(host) ? host : '127.0.0.1'
      runtime.baseURL = `http://${displayHost}:${address.port}`
      ctx.emit('blog/web-ready', runtime.baseURL)
    }
    // Cordis 销毁插件 Fiber 时执行返回函数，HTTP 端口不会泄漏到下一版配置。
    return () => new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  }, 'blog-web-ui listen')
}

function createRuntime(ctx: Context, config: Config): Runtime {
  const password = config.auth?.password
    ?? (config.auth?.passwordEnv ? process.env[config.auth.passwordEnv] : undefined)
  return {
    ctx,
    config,
    username: config.auth?.username ?? 'admin',
    password,
    sessionTtlMs: clamp(config.auth?.sessionTtlSeconds, 60, 7 * 86400, 86400) * 1000,
    sessions: new Map(),
    shares: new Map(),
    mediaDir: config.mediaDir && resolveFromContext(ctx, config.mediaDir),
  }
}

/** 路由分发。按具体 API 优先、动态博客路径其次的顺序避免标题冲突。 */
async function handle(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  setSecurityHeaders(res)
  const url = new URL(req.url ?? '/', 'http://localhost')
  let segments: string[]
  try {
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    throw new HttpError(400, 'URL 编码无效')
  }
  const method = req.method ?? 'GET'

  if (method === 'GET' && segments.length === 0) return renderHome(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'login') return html(res, loginPage(runtime))
  if (method === 'POST' && segments[0] === 'login') return login(runtime, req, res)
  if (method === 'POST' && segments[0] === 'logout') return logout(runtime, req, res)
  if (method === 'POST' && segments[0] === 'preview') return preview(req, res)
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blogs') {
    return blogsApi(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'content') {
    return contentApi(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blog' && segments.length === 3) {
    return blogApi(runtime, req, res, segments[2], url)
  }
  if (method === 'POST' && segments[0] === 'media' && segments.length === 1) {
    return uploadMedia(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'media' && segments.length === 2) {
    return serveMedia(runtime, res, segments[1])
  }
  if (method === 'GET' && segments[0] === 'tag' && segments.length === 2) {
    url.searchParams.set('tag', segments[1])
    return renderHome(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'share' && segments.length === 2) {
    return openShare(runtime, res, segments[1], url.searchParams.get('key') ?? '')
  }
  if (method === 'GET' && segments[0] === 'blog' && segments.length === 2) {
    return renderBlog(runtime, req, res, segments[1], url.searchParams.get('password') ?? '')
  }
  if (method === 'POST' && segments[0] === 'blog' && segments.length === 1) {
    return createBlog(runtime, req, res)
  }
  if (method === 'POST' && segments[0] === 'blog' && segments.length === 2) {
    return updateBlog(runtime, req, res, segments[1])
  }
  if (method === 'POST' && segments[0] === 'blog' && segments[2] === 'delete' && segments.length === 3) {
    return deleteBlog(runtime, req, res, segments[1])
  }
  if (method === 'POST' && segments[0] === 'blog' && segments[2] === 'share' && segments.length === 3) {
    return createShare(runtime, req, res, segments[1])
  }
  throw new HttpError(404, '404 Not Found')
}

/** 首页同时承担最近文章、分页、全文搜索、标签过滤和新建入口。 */
async function renderHome(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const admin = isAdmin(runtime, req)
  const pageNumber = clamp(numberParam(url, 'page'), 1, Number.MAX_SAFE_INTEGER, 1)
  const limit = clamp(runtime.config.pageSize, 1, 50, 10)
  const keyword = url.searchParams.get('q') ?? ''
  const tag = url.searchParams.get('tag') ?? ''
  const access = admin ? parseAccess(url.searchParams.get('access')) : 'public'
  const pageResult = await runtime.ctx.blog.query({
    keyword,
    tag,
    access,
    offset: (pageNumber - 1) * limit,
    limit,
  })
  const tags = await runtime.ctx.blog.tags(admin ? undefined : 'public')
  html(res, homePage(runtime, pageResult.items, pageResult.total, pageNumber, limit, keyword, tag, tags, admin))
}

/** 阅读页使用 BlogService.open，因此访问统计和 blog/opened Hook 始终生效。 */
async function renderBlog(
  runtime: Runtime,
  req: IncomingMessage,
  res: ServerResponse,
  title: string,
  password: string,
) {
  const admin = isAdmin(runtime, req)
  const known = await runtime.ctx.blog.read(title)
  if (!known) throw new HttpError(404, '博客不存在')
  if (!admin && known.access === 'protected' && !password) {
    return html(res, protectedPage(runtime, known.title))
  }
  const blog = await runtime.ctx.blog.open(title, { authenticated: admin, password })
  if (!blog) throw new HttpError(404, '博客不存在或无权访问')
  html(res, articlePage(runtime, blog, admin))
}

async function createBlog(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  const form = await readForm(req)
  const title = form.get('title') ?? ''
  await blogInput(() => runtime.ctx.blog.create(title, form.get('content') ?? '', {
    access: parseAccess(form.get('access')) ?? 'private',
    tags: parseTags(form.get('tags')),
    password: form.get('password') ?? undefined,
  }))
  redirect(res, `/blog/${encodeURIComponent(title.trim())}`)
}

async function updateBlog(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string) {
  requireMutation(runtime, req)
  const form = await readForm(req)
  await blogInput(() => runtime.ctx.blog.update(title, form.get('content') ?? '', {
    access: parseAccess(form.get('access')),
    tags: parseTags(form.get('tags')),
    password: form.get('password') ?? undefined,
  }))
  redirect(res, `/blog/${encodeURIComponent(title)}`)
}

async function deleteBlog(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string) {
  requireMutation(runtime, req)
  await runtime.ctx.blog.remove(title)
  redirect(res, '/')
}

/** 创建与 go blog-agent 一样有到期时间和可用次数的临时分享凭证。 */
async function createShare(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string) {
  requireMutation(runtime, req)
  if (!await runtime.ctx.blog.read(title)) throw new HttpError(404, '博客不存在')
  const token = randomBytes(18).toString('base64url')
  const key = randomBytes(12).toString('base64url')
  const days = clamp(runtime.config.shareDays, 1, 365, 7)
  runtime.shares.set(token, {
    title,
    key,
    expiresAt: Date.now() + days * 86400_000,
    remaining: 9999,
  })
  const path = `/share/${token}?key=${encodeURIComponent(key)}`
  const fullURL = `${requestBaseURL(req)}${path}`
  html(res, sharePage(runtime, title, fullURL, days))
}

async function openShare(runtime: Runtime, res: ServerResponse, token: string, key: string) {
  const share = runtime.shares.get(token)
  if (!share || share.expiresAt <= Date.now() || share.remaining <= 0 || !safeEqual(key, share.key)) {
    runtime.shares.delete(token)
    throw new HttpError(404, '分享链接无效或已过期')
  }
  share.remaining--
  const blog = await runtime.ctx.blog.open(share.title, { authenticated: true })
  if (!blog) throw new HttpError(404, '分享的博客已删除')
  html(res, articlePage(runtime, blog, false, true))
}

/** 登录会话仅驻留当前 Web 插件 Fiber；重启插件即全部失效。 */
async function login(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  verifyOrigin(req)
  if (!runtime.password) return redirect(res, '/')
  const form = await readForm(req)
  if (form.get('username') !== runtime.username || !safeEqual(form.get('password') ?? '', runtime.password)) {
    throw new HttpError(401, '账号或密码错误')
  }
  const token = randomBytes(24).toString('base64url')
  runtime.sessions.set(token, { expiresAt: Date.now() + runtime.sessionTtlMs })
  const secure = requestProtocol(req) === 'https' ? '; Secure' : ''
  res.setHeader('set-cookie', `cordis_blog_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(runtime.sessionTtlMs / 1000)}${secure}`)
  redirect(res, '/')
}

async function logout(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  verifyOrigin(req)
  const token = cookies(req).cordis_blog_session
  if (token) runtime.sessions.delete(token)
  res.setHeader('set-cookie', 'cordis_blog_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
  redirect(res, '/')
}

/** 前端编辑器按输入节流调用，返回与阅读页完全相同的安全 Markdown HTML。 */
async function preview(req: IncomingMessage, res: ServerResponse) {
  const form = await readForm(req, 2 * 1024 * 1024)
  json(res, { html: renderMarkdown(form.get('content') ?? '') })
}

/** 分页 JSON API，可供独立前端、桌面客户端或学习脚本复用。 */
async function blogsApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const admin = isAdmin(runtime, req)
  const limit = clamp(numberParam(url, 'limit'), 1, 100, 20)
  const offset = clamp(numberParam(url, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)
  const result = await runtime.ctx.blog.query({
    keyword: url.searchParams.get('q') ?? '',
    tag: url.searchParams.get('tag') ?? '',
    access: admin ? parseAccess(url.searchParams.get('access')) : 'public',
    limit,
    offset,
  })
  json(res, result)
}

async function blogApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string, url: URL) {
  const blog = await runtime.ctx.blog.open(title, {
    authenticated: isAdmin(runtime, req),
    password: url.searchParams.get('password') ?? '',
  })
  if (!blog) throw new HttpError(404, '博客不存在或无权访问')
  json(res, blog)
}

/** 大文章分块读取 API，对齐 go blog-agent 的 bounded content endpoint。 */
async function contentApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const title = url.searchParams.get('title') ?? ''
  if (!title) throw new HttpError(400, 'title 参数不能为空')
  const requestedOffset = numberParam(url, 'offset')
  const blog = await runtime.ctx.blog.open(title, {
    authenticated: isAdmin(runtime, req),
    password: url.searchParams.get('password') ?? '',
    track: !requestedOffset || requestedOffset <= 0,
  })
  if (!blog) throw new HttpError(404, '博客不存在或无权访问')
  const offset = clamp(requestedOffset, 0, blog.content.length, 0)
  const size = clamp(numberParam(url, 'size'), 1024, 256 * 1024, 128 * 1024)
  const end = Math.min(blog.content.length, offset + size)
  json(res, {
    content: blog.content.slice(offset, end),
    nextOffset: end,
    hasMore: end < blog.content.length,
    totalCharacters: blog.content.length,
  })
}

/**
 * 上传接口接收原始文件体，浏览器通过 `fetch(file)` 调用。服务端只相信经过
 * 白名单校验的 Content-Type，并自己生成文件名，杜绝路径穿越和覆盖。
 */
async function uploadMedia(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  requireMutation(runtime, req)
  if (!runtime.mediaDir) throw new HttpError(404, '媒体上传未启用')
  const contentType = (req.headers['content-type'] ?? '').split(';')[0].toLowerCase()
  const extension = mediaExtensions[contentType]
  if (!extension) throw new HttpError(415, '不支持的媒体类型')
  const limit = clamp(runtime.config.maxUploadBytes, 1024, 50 * 1024 * 1024, 10 * 1024 * 1024)
  const body = await readBody(req, limit)
  if (!body.length) throw new HttpError(400, '上传文件不能为空')
  const id = `${randomBytes(16).toString('hex')}.${extension}`
  await writeFile(join(runtime.mediaDir, id), body, { flag: 'wx' })
  const originalName = cleanFilename(url.searchParams.get('filename') ?? `asset.${extension}`)
  json(res, {
    id,
    url: `/media/${id}`,
    filename: originalName,
    markdown: contentType.startsWith('image/')
      ? `![${originalName}](/media/${id})`
      : `[${originalName}](/media/${id})`,
  }, 201)
}

async function serveMedia(runtime: Runtime, res: ServerResponse, id: string) {
  if (!runtime.mediaDir || !/^[a-f\d]{32}\.[a-z\d]+$/.test(id)) throw new HttpError(404, '媒体不存在')
  const file = join(runtime.mediaDir, id)
  try {
    const [body, info] = await Promise.all([readFile(file), stat(file)])
    if (!info.isFile()) throw new HttpError(404, '媒体不存在')
    const extension = id.slice(id.lastIndexOf('.') + 1)
    res.writeHead(200, {
      'content-type': mediaTypes[extension] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'public, max-age=31536000, immutable',
    })
    res.end(body)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '媒体不存在')
    throw error
  }
}

function homePage(
  runtime: Runtime,
  metas: BlogMeta[],
  total: number,
  pageNumber: number,
  limit: number,
  keyword: string,
  tag: string,
  tags: Array<{ name: string; count: number }>,
  admin: boolean,
) {
  const items = metas.map(meta => `
    <article class="card">
      <h2><a href="/blog/${encodeURIComponent(meta.title)}">${escapeHtml(meta.title)}</a></h2>
      <div class="meta">${accessLabel(meta.access)} · 修改 ${formatTime(meta.modifyTime)} · 阅读 ${meta.accessCount}</div>
      <div class="tags">${meta.tags.map(tagName => `<a href="/tag/${encodeURIComponent(tagName)}">#${escapeHtml(tagName)}</a>`).join(' ')}</div>
    </article>`).join('') || '<p class="empty">暂无博客。</p>'
  const tagCloud = tags.map(item => `<a href="/tag/${encodeURIComponent(item.name)}">#${escapeHtml(item.name)} <small>${item.count}</small></a>`).join(' ')
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const query = new URLSearchParams()
  if (keyword) query.set('q', keyword)
  if (tag) query.set('tag', tag)
  const pageLink = (page: number, label: string) => {
    const next = new URLSearchParams(query)
    next.set('page', String(page))
    return `<a class="button" href="/?${next}">${label}</a>`
  }
  const pagination = `<nav class="pagination">
    ${pageNumber > 1 ? pageLink(pageNumber - 1, '← 上一页') : ''}
    <span>第 ${pageNumber} / ${totalPages} 页，共 ${total} 篇</span>
    ${pageNumber < totalPages ? pageLink(pageNumber + 1, '下一页 →') : ''}
  </nav>`
  const editor = admin ? editorForm('/blog', '发布博客') : ''
  return page(runtime, '博客首页', `
    <section class="hero"><h1>Cordis Blog</h1><p>Markdown 内容管理、标签检索、权限访问与插件热更新。</p></section>
    <form class="search" method="get" action="/">
      <input name="q" value="${escapeHtml(keyword)}" placeholder="搜索标题、正文或标签">
      <button>搜索</button>
    </form>
    <nav class="tag-cloud"><a href="/">全部</a> ${tagCloud}</nav>
    ${tag ? `<p>当前标签：<strong>#${escapeHtml(tag)}</strong></p>` : ''}
    <section>${items}</section>${pagination}${editor}`,
  admin)
}

function articlePage(runtime: Runtime, blog: Blog, admin: boolean, shared = false) {
  const tags = blog.tags.map(tag => `<a href="/tag/${encodeURIComponent(tag)}">#${escapeHtml(tag)}</a>`).join(' ')
  const controls = admin && !shared ? `
    <details class="editor"><summary>编辑文章</summary>
      ${editorForm(`/blog/${encodeURIComponent(blog.title)}`, '保存修改', blog)}
      <div class="danger-row">
        <form method="post" action="/blog/${encodeURIComponent(blog.title)}/share"><button>生成 ${clamp(runtime.config.shareDays, 1, 365, 7)} 天分享链接</button></form>
        <form method="post" action="/blog/${encodeURIComponent(blog.title)}/delete" onsubmit="return confirm('确定删除？')"><button class="danger">删除</button></form>
      </div>
    </details>` : ''
  return page(runtime, blog.title, `
    <article class="article">
      <p><a href="/">← 返回列表</a></p>
      <h1>${escapeHtml(blog.title)}</h1>
      <div class="meta">${accessLabel(blog.access)} · 创建 ${formatTime(blog.createTime)} · 修改 ${formatTime(blog.modifyTime)} · 阅读 ${blog.accessCount} · 修订 ${blog.modifyCount}</div>
      <div class="tags">${tags}</div>
      <div class="markdown">${renderMarkdown(blog.content)}</div>
    </article>${controls}`,
  admin)
}

function editorForm(action: string, submitLabel: string, blog?: Blog) {
  const access = blog?.access ?? 'private'
  return `<form class="editor-form" method="post" action="${action}">
    ${blog ? '' : '<label>标题<input name="title" required maxlength="120"></label>'}
    <label>标签<input name="tags" value="${escapeHtml(blog?.tags.join(', ') ?? '')}" placeholder="技术, cordis, 日记"></label>
    <label>访问级别<select name="access">
      ${accessOption('private', '私有（仅管理员）', access)}
      ${accessOption('public', '公开', access)}
      ${accessOption('protected', '密码保护', access)}
    </select></label>
    <label>访问密码<input name="password" type="password" placeholder="密码保护时填写；编辑留空表示不修改"></label>
    <label>Markdown 正文<textarea name="content" rows="16" required>${escapeHtml(blog?.content ?? '')}</textarea></label>
    <div class="editor-actions"><button type="submit">${submitLabel}</button><label class="upload">插入图片/文件<input class="media-input" type="file"></label></div>
    <h3>实时预览</h3><div class="markdown preview">${renderMarkdown(blog?.content ?? '')}</div>
  </form>`
}

function protectedPage(runtime: Runtime, title: string) {
  return page(runtime, '密码保护', `
    <section class="narrow"><h1>${escapeHtml(title)}</h1><p>这篇博客需要访问密码。</p>
    <form method="get" action="/blog/${encodeURIComponent(title)}">
      <input type="password" name="password" required autofocus><button>打开</button>
    </form></section>`, false)
}

function loginPage(runtime: Runtime) {
  if (!runtime.password) return page(runtime, '免登录模式', '<p>当前为仅限本机的免登录学习模式。</p>', true)
  return page(runtime, '管理员登录', `
    <section class="narrow"><h1>管理员登录</h1><form method="post" action="/login">
      <label>账号<input name="username" required autofocus></label>
      <label>密码<input type="password" name="password" required></label>
      <button>登录</button>
    </form></section>`, false)
}

function sharePage(runtime: Runtime, title: string, url: string, days: number) {
  return page(runtime, '分享链接', `
    <section class="narrow"><h1>分享“${escapeHtml(title)}”</h1>
      <p>链接 ${days} 天内有效，持有链接者无需登录即可阅读。</p>
      <input data-share-url readonly value="${escapeHtml(url)}" onclick="this.select()">
      <p><a href="${escapeHtml(url)}">验证分享链接</a></p>
    </section>`, true)
}

function page(runtime: Runtime, title: string, body: string, admin: boolean) {
  const auth = runtime.password
    ? admin
      ? '<form method="post" action="/logout"><button class="link-button">退出登录</button></form>'
      : '<a href="/login">管理员登录</a>'
    : '<span>本机免登录模式</span>'
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - Cordis Blog</title><style>${styles}</style></head>
<body><header><a class="brand" href="/">Cordis Blog</a><nav><a href="/">文章</a>${auth}</nav></header>
<main>${body}</main><script>${editorScript}</script></body></html>`
}

const editorScript = String.raw`
document.querySelectorAll('.editor-form').forEach(function (form) {
  var textarea = form.querySelector('textarea[name="content"]');
  var preview = form.querySelector('.preview');
  var timer;
  if (textarea && preview) textarea.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(async function () {
      var body = new URLSearchParams({ content: textarea.value });
      var response = await fetch('/preview', { method: 'POST', body: body });
      if (response.ok) preview.innerHTML = (await response.json()).html;
    }, 180);
  });
  var media = form.querySelector('.media-input');
  if (media && textarea) media.addEventListener('change', async function () {
    var file = media.files && media.files[0];
    if (!file) return;
    var response = await fetch('/media?filename=' + encodeURIComponent(file.name), {
      method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file
    });
    if (!response.ok) return alert(await response.text());
    var result = await response.json();
    var start = textarea.selectionStart; var end = textarea.selectionEnd;
    textarea.setRangeText(result.markdown, start, end, 'end');
    textarea.dispatchEvent(new Event('input'));
  });
});`

const styles = `
:root{color-scheme:light;--ink:#17202a;--muted:#667085;--paper:#f7f5ef;--card:#fff;--accent:#176b5b;--line:#dedbd2}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;display:flex;justify-content:space-between;align-items:center;padding:.8rem max(1rem,calc((100% - 64rem)/2));background:#fff;border-bottom:1px solid var(--line)}
header nav{display:flex;gap:1rem;align-items:center}.brand{font-weight:800;color:var(--ink)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
main{max-width:64rem;margin:0 auto;padding:2rem 1rem 5rem}.hero{padding:2rem 0}.hero h1{font-size:clamp(2rem,6vw,4rem);margin:0}.hero p,.meta,.empty{color:var(--muted)}
.search{display:flex;gap:.5rem;margin-bottom:1rem}.search input{flex:1}.tag-cloud,.tags{display:flex;gap:.65rem;flex-wrap:wrap;margin:.7rem 0 1.4rem}
.card,.article,.editor,.narrow{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.25rem;margin:1rem 0;box-shadow:0 8px 24px #17202a0a}.card h2{margin:.1rem 0}
input,textarea,select,button{font:inherit}input,textarea,select{width:100%;padding:.7rem;border:1px solid #bbb;border-radius:7px;background:#fff}textarea{font-family:ui-monospace,monospace;resize:vertical}
button,.button,.upload{display:inline-block;border:0;border-radius:7px;padding:.65rem 1rem;background:var(--accent);color:#fff;cursor:pointer}.link-button{padding:0;background:none;color:var(--accent)}.danger{background:#a33}.danger-row,.editor-actions,.pagination{display:flex;gap:.7rem;align-items:center;justify-content:space-between;margin-top:1rem}
label{display:block;margin:.8rem 0;font-weight:650}label input,label textarea,label select{margin-top:.3rem;font-weight:400}.upload input{display:none}.editor summary{cursor:pointer;font-weight:750}
.markdown{margin-top:1.5rem}.markdown pre{overflow:auto;padding:1rem;background:#18212b;color:#e8eef3;border-radius:8px}.markdown code{font-family:ui-monospace,monospace}.markdown :not(pre)>code{padding:.1rem .3rem;background:#eceae3;border-radius:4px}.markdown img{max-width:100%;height:auto}.markdown blockquote{margin-left:0;padding-left:1rem;border-left:4px solid var(--accent);color:var(--muted)}
.preview{min-height:6rem;padding:1rem;border:1px dashed #aaa;border-radius:8px}.narrow{max-width:32rem;margin:3rem auto}.pagination{justify-content:center}.pagination span{color:var(--muted)}
@media(max-width:600px){.danger-row,.editor-actions,.pagination{align-items:stretch;flex-direction:column}.search{flex-direction:column}}
`

function accessOption(value: BlogAccess, label: string, current: BlogAccess) {
  return `<option value="${value}"${current === value ? ' selected' : ''}>${label}</option>`
}

function accessLabel(access: BlogAccess) {
  return access === 'public' ? '公开' : access === 'private' ? '私有' : '密码保护'
}

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? escapeHtml(value) : escapeHtml(date.toLocaleString('zh-CN'))
}

function parseAccess(value: string | null): BlogAccess | undefined {
  return value === 'private' || value === 'public' || value === 'protected' ? value : undefined
}

function parseTags(value: string | null): string[] {
  return (value ?? '').split(/[,，|]/).map(tag => tag.trim()).filter(Boolean)
}

function isAdmin(runtime: Runtime, req: IncomingMessage) {
  if (!runtime.password) return true
  const token = cookies(req).cordis_blog_session
  if (!token) return false
  const session = runtime.sessions.get(token)
  if (!session || session.expiresAt <= Date.now()) {
    runtime.sessions.delete(token)
    return false
  }
  return true
}

function requireMutation(runtime: Runtime, req: IncomingMessage) {
  verifyOrigin(req)
  if (!isAdmin(runtime, req)) throw new HttpError(401, '请先登录管理员账号')
}

function verifyOrigin(req: IncomingMessage) {
  const origin = req.headers.origin
  if (!origin) return
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    throw new HttpError(403, '请求来源无效')
  }
  if (host.toLowerCase() !== (req.headers.host ?? '').toLowerCase()) {
    throw new HttpError(403, '拒绝跨站写操作')
  }
}

function cookies(req: IncomingMessage): Record<string, string> {
  const result: Record<string, string> = {}
  for (const pair of (req.headers.cookie ?? '').split(';')) {
    const index = pair.indexOf('=')
    if (index > 0) result[pair.slice(0, index).trim()] = pair.slice(index + 1).trim()
  }
  return result
}

async function readForm(req: IncomingMessage, limit = 2 * 1024 * 1024) {
  const contentType = (req.headers['content-type'] ?? '').split(';')[0].toLowerCase()
  if (contentType && contentType !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, '表单必须使用 application/x-www-form-urlencoded')
  }
  return new URLSearchParams((await readBody(req, limit)).toString('utf8'))
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new HttpError(413, `请求体不能超过 ${limit} 字节`)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function resolveFromContext(ctx: Context, path: string) {
  if (isAbsolute(path)) return path
  return ctx.baseUrl ? fileURLToPath(new URL(path, ctx.baseUrl)) : resolve(path)
}

function requestProtocol(req: IncomingMessage) {
  return req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'
}

function requestBaseURL(req: IncomingMessage) {
  return `${requestProtocol(req)}://${req.headers.host ?? '127.0.0.1'}`
}

function isLoopback(host: string) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function clamp(value: number | undefined, min: number, max: number, fallback: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value!))) : fallback
}

function numberParam(url: URL, name: string): number | undefined {
  const value = url.searchParams.get(name)
  return value === null || value.trim() === '' ? undefined : Number(value)
}

function cleanFilename(filename: string) {
  const cleaned = filename.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim()
  return cleaned.slice(0, 120) || 'asset'
}

function setSecurityHeaders(res: ServerResponse) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
}

function html(res: ServerResponse, body: string, status = 200) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body)
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { location })
  res.end()
}

function respondError(res: ServerResponse, error: unknown) {
  const status = error instanceof HttpError ? error.status : 500
  const message = error instanceof Error ? error.message : String(error)
  if (res.headersSent) return res.end()
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(status >= 500 ? `服务器错误: ${message}` : message)
}

/** 将领域层的标题、标签、密码等校验错误映射成 HTTP 400。 */
async function blogInput<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error))
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

const mediaExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
}

const mediaTypes = Object.fromEntries(Object.entries(mediaExtensions).map(([type, extension]) => [extension, type]))

// Re-export renderer helpers so学习测试可以直接验证 XSS 边界和 Markdown 结果。
export { escapeHtml, excerpt, renderMarkdown } from './markdown.ts'

export default { name, inject, apply }

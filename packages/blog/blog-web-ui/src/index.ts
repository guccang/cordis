import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import type { Blog, BlogAccess, BlogMeta } from '@cordisjs/example-blog'
import { escapeHtml, excerpt, renderMarkdown } from './markdown.ts'
import { imagePasteScript, uiScript, uiStyles } from './ui.ts'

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

interface MediaMetadata {
  filename: string
  contentType: string
  size: number
}

interface BlogPreview {
  meta: BlogMeta
  preview: string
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

// 视觉符号来自用户指定的 go_blog 参考工程；运行时只开放固定文件名。
const uiAssetDir = fileURLToPath(new URL('../assets/', import.meta.url))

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
    handle(runtime, req, res).catch(error => respondError(res, error))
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
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error)
      server.once('error', onError)
      server.listen(config.port ?? 0, host, () => {
        server.off('error', onError)
        resolve()
      })
    })
    const address = server.address()
    if (address && typeof address === 'object') {
      const displayHost = isLoopback(host) ? host : '127.0.0.1'
      runtime.baseURL = `http://${displayHost}:${address.port}`
      ctx.emit('blog/web-ready', runtime.baseURL)
    }
    // Cordis 销毁插件 Fiber 时执行返回函数，HTTP 端口不会泄漏到下一版配置。
    return () => new Promise<void>((resolve) => server.close(() => resolve()))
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

  if (method === 'GET' && segments[0] === 'assets' && segments.length === 2) {
    return serveUiAsset(res, segments[1])
  }
  if (method === 'GET' && segments.length === 0) return renderHome(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'index') return html(res, loginPage(runtime))
  if (method === 'GET' && segments[0] === 'main') return renderPortal(runtime, req, res)
  if (method === 'GET' && segments[0] === 'public') return renderPublic(runtime, res, url)
  if (method === 'GET' && segments[0] === 'link') return renderHome(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'editor') return renderEditor(runtime, req, res)
  if (method === 'GET' && segments[0] === 'image-paste-demo') return renderImagePasteDemo(runtime, req, res)
  if (method === 'GET' && segments[0] === 'search') return renderSearch(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'list') return renderIndex(runtime, req, res)
  if (method === 'GET' && segments[0] === 'tags') return renderTagIndex(runtime, req, res)
  if (method === 'GET' && segments[0] === 'get') {
    const title = url.searchParams.get('blogname') ?? ''
    if (!title) throw new HttpError(400, 'blogname 参数不能为空')
    return renderBlog(runtime, req, res, title, url.searchParams.get('password') || url.searchParams.get('diary_pwd') || '')
  }
  if (method === 'GET' && segments[0] === 'login') return html(res, loginPage(runtime))
  if (method === 'POST' && segments[0] === 'login') return login(runtime, req, res)
  if (method === 'POST' && segments[0] === 'logout') return logout(runtime, req, res)
  if (method === 'POST' && segments[0] === 'preview') return preview(req, res)
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blogs' && segments[2] === 'page') {
    return blogSummariesApi(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blogs' && segments[2] === 'fts') {
    return blogFtsApi(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blogs') {
    return blogsApi(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'api' && segments[1] === 'blog' && segments[2] === 'content') {
    return contentCompatApi(runtime, req, res, url)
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
  if (method === 'POST' && segments[0] === 'api' && segments[1] === 'media' && segments[2] === 'upload') {
    return uploadMultipartMedia(runtime, req, res)
  }
  if (method === 'GET' && segments[0] === 'media' && segments[1] === 'render' && segments.length === 3) {
    return renderHtmlMedia(runtime, req, res, segments[2])
  }
  if (method === 'GET' && segments[0] === 'media' && segments[1] === 'view' && segments.length === 3) {
    return renderMediaViewer(runtime, req, res, segments[2])
  }
  if (method === 'GET' && segments[0] === 'media' && segments[2] === 'view' && segments.length === 3) {
    return renderMediaViewer(runtime, req, res, segments[1])
  }
  if (method === 'GET' && segments[0] === 'media' && segments.length === 2) {
    return serveMedia(runtime, res, segments[1])
  }
  if (method === 'GET' && segments[0] === 'tag' && segments.length === 2) {
    url.searchParams.set('tag', segments[1])
    return renderTagResults(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'tag' && segments.length === 1) {
    url.searchParams.set('tag', url.searchParams.get('tag') ?? '')
    return renderTagResults(runtime, req, res, url)
  }
  if (method === 'GET' && segments[0] === 'getshare') {
    return openShare(runtime, res, url.searchParams.get('name') ?? '', url.searchParams.get('pwd') ?? '')
  }
  if (method === 'GET' && segments[0] === 'share' && segments.length === 2) {
    return openShare(runtime, res, segments[1], url.searchParams.get('key') ?? '')
  }
  if (method === 'GET' && segments[0] === 'blog' && segments.length === 2) {
    return renderBlog(runtime, req, res, segments[1], url.searchParams.get('password') || url.searchParams.get('diary_pwd') || '')
  }
  if (method === 'POST' && segments[0] === 'blog' && segments.length === 1) {
    return createBlog(runtime, req, res)
  }
  if (method === 'POST' && segments[0] === 'save') return createBlogCompat(runtime, req, res)
  if (method === 'POST' && segments[0] === 'modify') return updateBlogCompat(runtime, req, res)
  if (method === 'POST' && segments[0] === 'delete') return deleteBlogCompat(runtime, req, res)
  if (method === 'POST' && segments[0] === 'api' && segments[1] === 'createshare') {
    return createShareApi(runtime, req, res)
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
  const items = await Promise.all(pageResult.items.map(async meta => {
    const blog = await runtime.ctx.blog.read(meta.title)
    return { meta, preview: excerpt(blog?.content ?? '', 180) }
  }))
  html(res, homePage(runtime, items, pageResult.total, pageNumber, limit, keyword, tag, tags, admin))
}

/** go_blog `/public`：只陈列公开文章，和管理档案严格分开。 */
async function renderPublic(runtime: Runtime, res: ServerResponse, url: URL) {
  const keyword = url.searchParams.get('q') ?? ''
  const limit = clamp(runtime.config.pageSize, 1, 50, 10)
  const result = await runtime.ctx.blog.query({ keyword, access: 'public', offset: 0, limit: 50 })
  html(res, publicPage(result.items, result.total, keyword, limit))
}

/** go_blog `/main`：个人知识入口，不把所有业务操作挤在文章列表首屏。 */
async function renderPortal(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  const recent = await runtime.ctx.blog.query({ access: admin ? undefined : 'public', offset: 0, limit: 4 })
  const cards = await Promise.all(recent.items.map(async meta => {
    const blog = await runtime.ctx.blog.read(meta.title)
    return { meta, preview: excerpt(blog?.content ?? '', 160) }
  }))
  html(res, portalPage(runtime, cards, admin))
}

/** 独立写作页面，对齐 go_blog `/editor` 的双栏编辑工作台。 */
async function renderEditor(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  if (!admin) return redirect(res, '/login')
  html(res, editorPage(runtime))
}

async function renderImagePasteDemo(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  if (!isAdmin(runtime, req)) return redirect(res, '/login')
  html(res, imagePasteDemoPage())
}

async function renderSearch(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const admin = isAdmin(runtime, req)
  const keyword = url.searchParams.get('q') ?? url.searchParams.get('query') ?? url.searchParams.get('match') ?? ''
  const result = await runtime.ctx.blog.query({ keyword, access: admin ? undefined : 'public', offset: 0, limit: 50 })
  const items = await Promise.all(result.items.map(async meta => {
    const blog = await runtime.ctx.blog.read(meta.title)
    return { meta, preview: excerpt(blog?.content ?? '', 220) }
  }))
  html(res, searchPage(runtime, items, result.total, keyword, admin))
}

async function renderIndex(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  const result = await runtime.ctx.blog.query({ access: admin ? undefined : 'public', offset: 0, limit: 100 })
  html(res, indexPage('list', 'INDEX · ALL ITEMS', '博客条目', '按原始顺序陈列当前集合中的全部记录。', 'archive',
    result.items.map(meta => `<a href="/blog/${encodeURIComponent(meta.title)}">${escapeHtml(meta.title)}<small>${formatTime(meta.modifyTime)}</small></a>`)))
}

async function renderTagIndex(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  const tags = await runtime.ctx.blog.tags(admin ? undefined : 'public')
  html(res, indexPage('tags', 'INDEX · TAGS', '标签索引', '沿着主题线索回到相关的文章与记录。', 'search',
    tags.map(tag => `<a href="/tag/${encodeURIComponent(tag.name)}"><strong>#${escapeHtml(tag.name)}</strong><small>${tag.count} 篇记录</small></a>`)))
}

/** go_blog `/tag?tag=`：使用 tags.template 的索引语言展示匹配文章。 */
async function renderTagResults(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const admin = isAdmin(runtime, req)
  const tag = url.searchParams.get('tag') ?? ''
  const result = await runtime.ctx.blog.query({ tag, access: admin ? undefined : 'public', offset: 0, limit: 100 })
  html(res, indexPage('tags', 'INDEX · TAGS', '标签索引', '沿着主题线索回到相关的文章与记录。', 'search',
    result.items.map(meta => `<a href="/blog/${encodeURIComponent(meta.title)}">${escapeHtml(meta.title)}<small>${formatTime(meta.modifyTime)}</small></a>`)))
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
  if (!admin && known.access === 'protected' && password && !blog) {
    return html(res, protectedErrorPage(known.title))
  }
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

async function createBlogCompat(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  const form = await readForm(req, 32 * 1024 * 1024)
  const title = form.get('title')?.trim() ?? ''
  await blogInput(() => runtime.ctx.blog.create(title, form.get('content') ?? '', compatBlogOptions(form)))
  text(res, 'save successfully! ret=0')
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

async function updateBlogCompat(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  const form = await readForm(req, 32 * 1024 * 1024)
  const title = form.get('title')?.trim() ?? ''
  await blogInput(() => runtime.ctx.blog.update(title, form.get('content') ?? '', compatBlogOptions(form)))
  text(res, 'Content received successfully! ret=0')
}

async function deleteBlog(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string) {
  requireMutation(runtime, req)
  await runtime.ctx.blog.remove(title)
  redirect(res, '/')
}

async function deleteBlogCompat(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  const form = await readForm(req, 32 * 1024 * 1024)
  const title = form.get('title')?.trim() ?? ''
  const removed = title ? await runtime.ctx.blog.remove(title) : false
  text(res, `Content received ${removed ? 'successfully' : 'failed'}! ret=${removed ? 0 : 1}`)
}

function compatBlogOptions(form: URLSearchParams) {
  const permission = form.get('access') ?? form.get('base_auth_type') ?? form.get('auth_type') ?? form.get('authtype')
  const permissions = new Set((permission ?? '').split(',').map(value => value.trim()))
  const password = form.get('password') || form.get('encrypt') || undefined
  const access: BlogAccess = password || permissions.has('encrypt') || permissions.has('diary')
    ? 'protected'
    : permissions.has('public') ? 'public' : 'private'
  return { access, tags: parseTags(form.get('tags')), password }
}

/** 创建与 go blog-agent 一样有到期时间和可用次数的临时分享凭证。 */
async function createShare(runtime: Runtime, req: IncomingMessage, res: ServerResponse, title: string) {
  requireMutation(runtime, req)
  if (!await runtime.ctx.blog.read(title)) throw new HttpError(404, '博客不存在')
  const { fullURL, days } = createShareGrant(runtime, req, title, false)
  html(res, sharePage(runtime, title, fullURL, days))
}

async function createShareApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  const form = await readForm(req)
  const title = form.get('blogname') ?? ''
  const blog = await runtime.ctx.blog.read(title)
  if (!blog) throw new HttpError(400, `Blog ${title} not found`)
  if (blog.access === 'public') {
    return json(res, {
      success: true,
      url: `${requestBaseURL(req)}/get?blogname=${encodeURIComponent(title)}`,
      pwd: '',
      blogname: title,
      account: runtime.username,
      mode: 'public',
    })
  }
  const grant = createShareGrant(runtime, req, title, true)
  json(res, {
    success: true,
    url: grant.fullURL,
    pwd: grant.key,
    blogname: title,
    account: runtime.username,
    mode: 'protected',
  })
}

function createShareGrant(runtime: Runtime, req: IncomingMessage, title: string, compat: boolean) {
  const token = randomBytes(18).toString('base64url')
  const key = randomBytes(12).toString('base64url')
  const days = clamp(runtime.config.shareDays, 1, 365, 7)
  runtime.shares.set(token, {
    title,
    key,
    expiresAt: Date.now() + days * 86400_000,
    remaining: 9999,
  })
  const path = compat
    ? `/getshare?t=0&name=${encodeURIComponent(token)}&pwd=${encodeURIComponent(key)}`
    : `/share/${token}?key=${encodeURIComponent(key)}`
  const fullURL = `${requestBaseURL(req)}${path}`
  return { fullURL, key, days }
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
  const contentURL = `/api/blog/content?blogname=${encodeURIComponent(blog.title)}&share=${encodeURIComponent(token)}&key=${encodeURIComponent(key)}`
  html(res, articlePage(runtime, blog, false, true, contentURL))
}

/** 登录会话仅驻留当前 Web 插件 Fiber；重启插件即全部失效。 */
async function login(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  verifyOrigin(req)
  if (!runtime.password) return redirect(res, '/')
  const form = await readForm(req)
  const username = form.get('account') ?? form.get('username')
  if (username !== runtime.username || !safeEqual(form.get('password') ?? '', runtime.password)) {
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

/** go_blog 首页“加载更多”兼容端点，保留 snake_case 字段。 */
async function blogSummariesApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  if (!isAdmin(runtime, req)) throw new HttpError(401, 'unauthorized')
  const limit = clamp(numberParam(url, 'limit'), 1, 100, 20)
  const offset = clamp(numberParam(url, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)
  const result = await runtime.ctx.blog.query({ offset, limit: limit + 1 })
  const hasMore = result.items.length > limit
  const metas = result.items.slice(0, limit)
  const items = await Promise.all(metas.map(async (meta) => {
    const blog = await runtime.ctx.blog.read(meta.title)
    return {
      title: meta.title,
      url: `/get?blogname=${encodeURIComponent(meta.title)}`,
      access_time: formatTime(meta.accessTime ?? meta.modifyTime),
      preview: meta.access === 'protected' ? '加密内容，打开后验证访问权限' : excerpt(blog?.content ?? ''),
      image_url: '',
      diary: meta.tags.includes('日记'),
      encrypted: meta.access === 'protected',
      tech_doc: meta.tags.includes('blog实现技术文档'),
    }
  }))
  json(res, { items, has_more: hasMore })
}

/** Cordis 的本地全文查询兼容 go_blog FTS JSON 结构。 */
async function blogFtsApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  if (!isAdmin(runtime, req)) throw new HttpError(401, 'unauthorized')
  const query = url.searchParams.get('q')?.trim() ?? ''
  if (!query) throw new HttpError(400, 'query is required')
  const all = url.searchParams.get('all') === '1'
  const limit = all ? 100 : clamp(numberParam(url, 'limit'), 1, 50, 5)
  const offset = clamp(numberParam(url, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)
  const result = await runtime.ctx.blog.query({ keyword: query, offset, limit: limit + 1 })
  const hasMore = !all && result.items.length > limit
  const metas = result.items.slice(0, limit)
  const items = await Promise.all(metas.map(async (meta) => {
    const blog = await runtime.ctx.blog.read(meta.title)
    return { title: meta.title, snippet: excerpt(blog?.content ?? '', 180), url: `/get?blogname=${encodeURIComponent(meta.title)}` }
  }))
  json(res, { items, has_more: hasMore, next_offset: offset + items.length })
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

async function contentCompatApi(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const title = url.searchParams.get('blogname') ?? ''
  if (!title) throw new HttpError(400, 'blogname is required')
  const requestedOffset = numberParam(url, 'offset')
  const share = runtime.shares.get(url.searchParams.get('share') ?? '')
  const shared = !!share
    && share.title === title
    && share.expiresAt > Date.now()
    && share.remaining >= 0
    && safeEqual(url.searchParams.get('key') ?? '', share.key)
  const blog = await runtime.ctx.blog.open(title, {
    authenticated: isAdmin(runtime, req) || shared,
    password: url.searchParams.get('password') ?? '',
    track: !requestedOffset || requestedOffset <= 0,
  })
  if (!blog) throw new HttpError(404, 'blog not found')
  const body = Buffer.from(blog.content, 'utf8')
  let offset = clamp(requestedOffset, 0, body.length, 0)
  // 外部调用者可能传入多字节字符中间的偏移；前移到下一个 UTF-8 起始字节，
  // 保证返回内容永远不会以替换字符开头。
  while (offset < body.length && (body[offset] & 0xc0) === 0x80) offset++
  const size = 128 * 1024
  let end = Math.min(body.length, offset + size)
  if (end < body.length) {
    const lineEnd = body.lastIndexOf(0x0a, end - 1)
    if (lineEnd > offset) end = lineEnd + 1
    else while (end > offset && (body[end] & 0xc0) === 0x80) end--
  }
  json(res, {
    content: body.subarray(offset, end).toString('utf8'),
    next_offset: end,
    has_more: end < body.length,
    total_bytes: body.length,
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
  const originalName = cleanFilename(url.searchParams.get('filename') ?? `asset.${extension}`)
  const media = await storeMedia(runtime, body, contentType, originalName)
  json(res, {
    id: media.id,
    url: media.url,
    viewUrl: media.viewUrl,
    filename: originalName,
    markdown: contentType.startsWith('image/')
      ? `![${originalName}](${media.url})`
      : `[${originalName}](${media.viewUrl})`,
  }, 201)
}

async function uploadMultipartMedia(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  requireMutation(runtime, req)
  if (!runtime.mediaDir) throw new HttpError(404, '媒体上传未启用')
  const limit = clamp(runtime.config.maxUploadBytes, 1024, 50 * 1024 * 1024, 10 * 1024 * 1024)
  const file = await readMultipartFile(req, limit)
  const media = await storeMedia(runtime, file.body, file.contentType, file.filename)
  json(res, {
    id: media.id,
    url: media.isImage ? media.url : media.compatViewUrl,
    viewUrl: media.viewUrl,
    name: media.filename,
    alt: media.filename.replace(/\.[^.]+$/, ''),
    mime_type: media.contentType,
    is_image: media.isImage,
  })
}

async function storeMedia(runtime: Runtime, body: Buffer, contentType: string, filename: string) {
  if (!runtime.mediaDir) throw new HttpError(404, '媒体上传未启用')
  const extension = mediaExtensions[contentType]
  if (!extension) throw new HttpError(415, '不支持的媒体类型')
  if (!body.length) throw new HttpError(400, '上传文件不能为空')
  const id = `${randomBytes(16).toString('hex')}.${extension}`
  const cleaned = cleanFilename(filename || `asset.${extension}`)
  const file = join(runtime.mediaDir, id)
  await writeFile(file, body, { flag: 'wx' })
  const metadata: MediaMetadata = { filename: cleaned, contentType, size: body.length }
  try {
    await writeFile(join(runtime.mediaDir, `${id}.meta.json`), JSON.stringify(metadata), { flag: 'wx' })
  } catch (error) {
    await unlink(file).catch(() => undefined)
    throw error
  }
  return {
    id,
    filename: cleaned,
    contentType,
    isImage: contentType.startsWith('image/'),
    url: `/media/${id}`,
    viewUrl: `/media/${id}/view`,
    compatViewUrl: `/media/view/${id}`,
  }
}

async function serveMedia(runtime: Runtime, res: ServerResponse, id: string) {
  if (!runtime.mediaDir || !/^[a-f\d]{32}\.[a-z\d]+$/.test(id)) throw new HttpError(404, '媒体不存在')
  const file = join(runtime.mediaDir, id)
  try {
    const [body, info] = await Promise.all([readFile(file), stat(file)])
    if (!info.isFile()) throw new HttpError(404, '媒体不存在')
    const extension = id.slice(id.lastIndexOf('.') + 1)
    const metadata = await readMediaMetadata(runtime.mediaDir, id)
    const contentType = metadata?.contentType ?? mediaTypes[extension] ?? 'application/octet-stream'
    const headers: Record<string, string | number> = {
      'content-type': contentType,
      'content-length': body.length,
      'cache-control': 'public, max-age=31536000, immutable',
    }
    if (!contentType.startsWith('image/') && contentType !== 'application/pdf') {
      const filename = metadata?.filename ?? id
      headers['content-disposition'] = `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      headers['content-security-policy'] = "sandbox; default-src 'none'"
    }
    res.writeHead(200, headers)
    res.end(body)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '媒体不存在')
    throw error
  }
}

async function renderMediaViewer(runtime: Runtime, req: IncomingMessage, res: ServerResponse, id: string) {
  if (!isAdmin(runtime, req)) throw new HttpError(401, '需要管理员登录')
  if (!runtime.mediaDir || !/^[a-f\d]{32}\.[a-z\d]+$/.test(id)) throw new HttpError(404, '媒体不存在')
  const file = join(runtime.mediaDir, id)
  try {
    const [body, info] = await Promise.all([readFile(file), stat(file)])
    if (!info.isFile()) throw new HttpError(404, '媒体不存在')
    const extension = id.slice(id.lastIndexOf('.') + 1)
    const metadata = await readMediaMetadata(runtime.mediaDir, id)
    const contentType = metadata?.contentType ?? mediaTypes[extension] ?? 'application/octet-stream'
    const display = mediaPreview(id, extension, contentType, body)
    html(res, mediaViewerPage(id, metadata?.filename ?? id, contentType, info.size, extension.toUpperCase(), display))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '媒体不存在')
    throw error
  }
}

/** 在独立 CSP sandbox 中渲染 HTML 附件，页面脚本无法读取博客登录态。 */
async function renderHtmlMedia(runtime: Runtime, req: IncomingMessage, res: ServerResponse, id: string) {
  if (!isAdmin(runtime, req)) throw new HttpError(401, '需要管理员登录')
  if (!runtime.mediaDir || !/^[a-f\d]{32}\.[a-z\d]+$/.test(id)) throw new HttpError(404, '媒体不存在')
  const file = join(runtime.mediaDir, id)
  try {
    const [body, info, metadata] = await Promise.all([
      readFile(file),
      stat(file),
      readMediaMetadata(runtime.mediaDir, id),
    ])
    if (!info.isFile() || metadata?.contentType !== 'text/html') throw new HttpError(404, 'HTML 媒体不存在')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "sandbox allow-scripts allow-popups; default-src 'none'; img-src data: blob: https: http:; media-src data: blob: https: http:; font-src data: https: http:; style-src 'unsafe-inline' https: http:; script-src 'unsafe-inline' https: http:; connect-src https: http:; base-uri https: http:; form-action 'none'; frame-ancestors 'self'",
    })
    res.end(body)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '媒体不存在')
    throw error
  }
}

async function readMediaMetadata(mediaDir: string, id: string): Promise<MediaMetadata | undefined> {
  try {
    const value = JSON.parse(await readFile(join(mediaDir, `${id}.meta.json`), 'utf8')) as Partial<MediaMetadata>
    if (typeof value.filename !== 'string' || typeof value.contentType !== 'string' || typeof value.size !== 'number') return
    return { filename: cleanFilename(value.filename), contentType: value.contentType, size: value.size }
  } catch {
    // 兼容升级前已上传、没有旁车元数据的媒体文件。
  }
}

async function serveUiAsset(res: ServerResponse, name: string) {
  if (!/^visual-symbols-(01|03|05|06|09|10)\.webp$/.test(name)) throw new HttpError(404, '视觉资源不存在')
  try {
    const body = await readFile(join(uiAssetDir, name))
    res.writeHead(200, {
      'content-type': 'image/webp',
      'content-length': body.length,
      'cache-control': 'public, max-age=31536000, immutable',
    })
    res.end(body)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '视觉资源不存在')
    throw error
  }
}

function homePage(
  runtime: Runtime,
  metas: BlogPreview[],
  total: number,
  pageNumber: number,
  limit: number,
  keyword: string,
  tag: string,
  tags: { name: string; count: number }[],
  admin: boolean,
) {
  const items = metas.map(({ meta, preview }) => `
    <article class="blog-card" data-title="${escapeHtml(meta.title)}">
      <a href="/blog/${encodeURIComponent(meta.title)}" class="blog-card-link">
        <div class="blog-card-body">
          <div class="blog-card-meta">
            <span class="blog-date">${formatTime(meta.modifyTime)}</span>
            <span class="site-status-mark">${accessLabel(meta.access)}</span>
          </div>
          <h2 class="blog-card-title">${escapeHtml(meta.title)}</h2>
          <p class="blog-card-preview">${escapeHtml(preview || (meta.tags.length ? meta.tags.map(tagName => `#${tagName}`).join(' · ') : `阅读 ${meta.accessCount} 次 · 修订 ${meta.modifyCount} 次`))}</p>
        </div>
      </a>
    </article>`).join('') || `<div class="site-empty-state">
      <span class="site-symbol" data-symbol="empty" aria-hidden="true"></span>
      <h3>暂无博客</h3><p>没有找到符合当前条件的内容。</p>
      ${admin ? '<a class="site-ticket" href="/editor">写下第一篇博客</a>' : ''}
    </div>`
  const tagCloud = tags.map(item => `<a class="blog-filter-chip${tag === item.name ? ' is-active' : ''}" href="/tag/${encodeURIComponent(item.name)}">#${escapeHtml(item.name)} <small class="blog-filter-chip-count">${item.count}</small></a>`).join('')
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const query = new URLSearchParams()
  if (keyword) query.set('q', keyword)
  if (tag) query.set('tag', tag)
  const pageLink = (page: number, label: string) => {
    const next = new URLSearchParams(query)
    next.set('page', String(page))
    return `<a class="site-ticket" href="/link?${next}">${label}</a>`
  }
  const pagination = totalPages > 1 ? `<nav class="pagination">
    ${pageNumber > 1 ? pageLink(pageNumber - 1, '← 上一页') : ''}
    <span>第 ${pageNumber} / ${totalPages} 页，共 ${total} 篇</span>
    ${pageNumber < totalPages ? pageLink(pageNumber + 1, '下一页 →') : ''}
  </nav>` : ''
  const useLoadMore = admin && pageNumber === 1 && !keyword && !tag && metas.length < total
  const continuation = useLoadMore
    ? `<div class="load-more-wrap" id="loadMoreWrap"><button class="load-more-btn" id="loadMoreBlogs" type="button" data-offset="${metas.length}" data-limit="${limit}">加载更多内容</button></div>`
    : pagination
  return documentPage('link', '博客档案', `
    ${libraryHeader(runtime, admin)}
    <main class="library-shell site-shell">
      <section class="library-intro site-page-hero">
        <div class="site-page-hero__copy"><p class="site-kicker">PERSONAL WRITING ARCHIVE</p>
          <h1 class="site-page-title">博客档案</h1>
          <p class="site-page-description">在写下的文字里搜索、筛选和继续阅读。每一篇记录都是悬廊中的一份长期档案。</p>
        </div>
        <div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="archive"></span><strong class="library-count">${total} 篇</strong></div>
      </section>
      <form class="library-toolbar site-paper-panel" method="get" action="/link">
        <div class="search-wrapper"><span class="search-glyph">⌕</span><input id="search" name="q" value="${escapeHtml(keyword)}" placeholder="搜索博客或输入高级命令…"><select id="search-command-select" class="search-command" data-archive-command title="高级命令"><option value="">命令</option><option value="/tags">标签索引</option><option value="/public">公开博客</option><option value="/list">全部条目</option></select></div>
        <button class="btn-icon" type="button" data-toggle-view title="切换视图" aria-label="切换内容视图">▦</button>
      </form>
      <section class="site-section">
        <nav id="blogFilterBar" class="filter-tags blog-filter-bar" aria-label="标签筛选"><a class="blog-filter-chip${!tag ? ' is-active' : ''}" href="/link">全部</a>${tagCloud}</nav>
        <div id="blogContainer" class="blog-grid">${items}</div>${continuation}
      </section>
    </main>`, uiScript)
}

function publicPage(metas: BlogMeta[], total: number, keyword: string, _limit: number) {
  const cards = metas.map(meta => `
    <article class="blog-card">
      <a href="/get?blogname=${encodeURIComponent(meta.title)}" class="blog-card-inner">
        <div class="blog-card-content">
          <h2 class="blog-card-title">${meta.access === 'protected' ? '▣ ' : ''}${escapeHtml(meta.title)}</h2>
          <div class="blog-card-footer"><span class="blog-date">▦ ${formatClock(meta.modifyTime)}</span></div>
        </div>
        <div class="blog-card-arrow">→</div>
      </a>
    </article>`).join('')
  const content = cards || `<div class="site-empty-state"><span class="site-symbol" data-symbol="empty" aria-hidden="true"></span><h2>暂无公开博客</h2><p>这里还没有公开的博客文章，请稍后再来</p></div>`
  return documentPage('public', 'GUCCANG - 公开博客', `
    <header class="top-nav"><div class="top-nav-inner site-shell site-hanging-nav">
      <a href="/main" class="nav-brand"><div class="brand-icon">G</div><span class="brand-text">GUCCANG</span></a>
      <label class="nav-search"><span class="search-glyph">⌕</span><span class="sr-only">搜索公开博客</span><input type="search" id="search" value="${escapeHtml(keyword)}" placeholder="搜索公开博客..." autocomplete="off" class="nav-search-input"></label>
      <div class="nav-actions"><button class="btn-icon" type="button" data-toggle-view title="切换视图" aria-label="切换视图">▦</button></div>
    </div></header>
    <section class="public-hero site-shell site-page-hero">
      <div class="hero-content site-page-hero__copy"><p class="site-kicker">PUBLIC READING ROOM</p><h1 class="hero-title site-page-title">公开博客</h1><p class="hero-subtitle site-page-description">探索被分享出来的思考、记录与长期写作。</p>
        <div class="hero-stats"><div class="hero-stat"><span class="hero-stat-value">${total}</span><span class="hero-stat-label">篇文章</span></div></div>
      </div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="article"></span></div>
    </section>
    <main class="blog-main site-shell site-section"><div class="blog-grid" id="blog-container">${content}</div></main>
    <footer class="page-footer"><div class="footer-inner"><span>公开博客数量: ${total}</span><span>·</span><span>版本: Cordis Blog</span></div></footer>`, uiScript)
}

function portalPage(runtime: Runtime, recent: BlogPreview[], admin: boolean) {
  const recentCards = recent.map(({ meta, preview }) => `<a class="recent-card" href="/blog/${encodeURIComponent(meta.title)}"><span class="recent-card-body"><time>${formatTime(meta.modifyTime)}</time><strong>${escapeHtml(meta.title)}</strong><span class="recent-preview">${escapeHtml(preview || (meta.tags.length ? meta.tags.map(tag => `#${tag}`).join(' ') : `${accessLabel(meta.access)} · 阅读 ${meta.accessCount}`))}</span></span></a>`).join('')
    || '<div class="site-empty-state"><span class="site-symbol" data-symbol="empty"></span><p>还没有阅读记录。</p><a href="/link">去 BLOG 看看</a></div>'
  const accountControl = !runtime.password
    ? '<span class="account-link" title="本机免登录" aria-label="本机免登录账户">L</span>'
    : admin
      ? '<form class="account-form" method="post" action="/logout"><button class="account-link" type="submit" title="退出登录" aria-label="退出管理员账户">A</button></form>'
      : '<a class="account-link" href="/login" title="登录" aria-label="登录管理员账户">A</a>'
  return documentPage('main', 'GUCCANG', `
    <header class="main-header site-shell site-hanging-nav"><a class="brand" href="/main" aria-label="GUCCANG 主页"><span>G</span><strong>GUCCANG</strong></a><nav class="main-nav" aria-label="主页导航"><a href="/link">BLOG</a><div class="more-menu"><button id="moreMenuButton" type="button" aria-expanded="false" aria-controls="moreMenu">更多</button><div id="moreMenu" class="more-panel" hidden><a href="/public">公开博客</a><a href="/search">搜索档案</a><a href="/tags">标签索引</a>${admin ? '<a href="/image-paste-demo">粘贴试验</a>' : ''}</div></div>${accountControl}</nav></header>
    <main class="main-shell site-shell">
      <section class="query-hero site-page-hero" aria-labelledby="mainTitle"><div class="site-page-hero__copy"><p class="eyebrow site-kicker">PERSONAL KNOWLEDGE PORTAL</p><h1 id="mainTitle" class="site-page-title">今天想继续什么？</h1><p class="site-page-description">从一条搜索、一篇记录或一个正在推进的目标开始，让知识沿着今天继续生长。</p>
        <form id="workspaceQueryForm" class="query-form site-paper-panel" method="get" action="/search"><label class="sr-only" for="workspaceQuery">搜索博客</label><input id="workspaceQuery" name="q" type="search" maxlength="120" autocomplete="off" placeholder="搜索博客，或输入一个想查找的问题"><div class="query-actions"><button class="search-button site-ticket" type="submit">搜索博客</button><a class="pi-button site-ticket" href="/editor">写一篇</a></div></form><p id="queryHint" class="query-hint" aria-live="polite">按 Enter 默认搜索本地博客。</p>
      </div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="portal"></span></div></section>
      <section class="quick-section site-section" aria-labelledby="quickTitle"><div class="section-heading site-section-heading"><div><p class="site-kicker">SHORTCUT TICKETS</p><h2 id="quickTitle">快速开始</h2></div><p>选择一张行动签，直接进入今天要处理的事情。</p></div>
        <div class="quick-grid"><a class="quick-item primary" href="/editor"><span>＋</span><strong>写博客</strong><small>记录现在的想法</small></a><a class="quick-item" href="/link"><span>⌕</span><strong>博客档案</strong><small>浏览长期记录</small></a><a class="quick-item" href="/public"><span>◎</span><strong>公开博客</strong><small>查看对外内容</small></a><a class="quick-item" href="/tags"><span>＃</span><strong>标签索引</strong><small>沿主题继续阅读</small></a><a class="quick-item" href="/search"><span>↗</span><strong>搜索档案</strong><small>找回标题与片段</small></a><a class="quick-item" href="/image-paste-demo"><span>⌘</span><strong>粘贴试验</strong><small>体验截图写入方式</small></a></div>
      </section>
      <section class="continue-section site-section" aria-labelledby="continueTitle"><div class="section-heading site-section-heading"><div><p class="site-kicker">RECENT ARCHIVE</p><h2 id="continueTitle">继续阅读</h2></div><a href="/link">查看全部</a></div><div class="recent-grid">${recentCards}</div></section>
    </main><aside class="daily-quote" aria-label="今日格言"><div class="daily-quote-rule"></div><p class="daily-quote-kicker">今日格言</p><blockquote>把今天能完成的一件小事，做到确实完成。</blockquote><p class="daily-quote-source">— 给正在行动的自己</p><span class="daily-quote-mark" aria-hidden="true">“</span></aside>`, uiScript)
}

function searchPage(runtime: Runtime, metas: BlogPreview[], total: number, keyword: string, admin: boolean) {
  const results = metas.map(({ meta, preview }) => `<a class="search-result" href="/blog/${encodeURIComponent(meta.title)}"><strong>${escapeHtml(meta.title)}</strong><p>${escapeHtml(preview || meta.tags.map(tag => `#${tag}`).join(' · '))}</p></a>`).join('')
    || `<div class="empty-query"><span class="site-symbol" data-symbol="empty"></span><p>没有找到匹配的内容。</p></div>`
  return documentPage('search', '搜索博客 - GUCCANG', `
    ${queryHeader(runtime, admin)}<main id="searchPage" class="query-shell site-shell" data-query="${escapeHtml(keyword)}">
      <section class="site-page-hero" aria-labelledby="searchPageTitle"><div class="site-page-hero__copy"><a class="back-link" href="/main">← 返回主页</a><p class="site-kicker">ARCHIVE · RETRIEVAL</p><h1 id="searchPageTitle" class="site-page-title">搜索你的博客</h1><p class="site-page-description">从个人档案中检索标题、关键词与记忆片段。</p></div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="search"></span></div></section>
      <section class="query-workspace site-section" aria-label="搜索工作台"><form id="searchPageForm" class="standalone-query site-paper-panel" method="get" action="/search"><input id="searchPageInput" name="match" type="search" maxlength="120" value="${escapeHtml(keyword)}" placeholder="输入标题、关键词或一句话" autocomplete="off"><button class="site-ticket" type="submit">搜索</button></form><p id="searchPageStatus" class="query-status" aria-live="polite">${keyword ? `已显示 ${total} 条结果` : '输入关键词开始搜索。'}</p><section id="searchResults" class="search-results" aria-label="搜索结果">${results}</section><div class="load-more-area"><button id="searchLoadMore" class="secondary-button site-ticket" type="button" hidden>加载更多结果</button></div></section>
    </main>`, uiScript)
}

function indexPage(
  pageName: string,
  kicker: string,
  title: string,
  description: string,
  symbol: string,
  items: string[],
) {
  return documentPage(pageName, `${title} - GUCCANG`, `${simpleIndexHeader()}<main class="site-shell">
    <section class="site-page-hero"><div class="site-page-hero__copy"><p class="site-kicker">${escapeHtml(kicker)}</p><h1 class="site-page-title">${escapeHtml(title)}</h1><p class="site-page-description">${escapeHtml(description)}</p></div><div class="site-page-hero__exhibit"><span class="site-page-symbol" data-symbol="${escapeHtml(symbol)}"></span></div></section>
    <section class="site-section"><div class="site-index-list site-paper-panel">${items.length ? items.join('') : '<p>当前还没有记录。</p>'}</div></section>
  </main>`, uiScript)
}

function mediaViewerPage(id: string, name: string, contentType: string, size: number, typeLabel: string, display: string) {
  return documentPage('media-viewer', `${name} · 文件预览`, `<main class="viewer-shell"><header class="viewer-header site-hanging-nav"><div class="file-identity"><span class="viewer-symbol site-symbol" data-symbol="article" aria-hidden="true"></span><span class="file-type" aria-hidden="true">${escapeHtml(typeLabel)}</span><div class="file-heading"><p>附件预览</p><h1>${escapeHtml(name)}</h1><span>${escapeHtml(contentType)} · ${formatBytes(size)}</span></div></div><nav class="viewer-actions"><button class="quiet-action" type="button" onclick="history.back()">返回正文</button><a class="download-action" href="/media/${encodeURIComponent(id)}" download="${escapeHtml(name)}">下载原文件</a></nav></header><section class="viewer-stage site-paper-panel">${display}</section></main>`, uiScript, 'media-viewer-page')
}

function mediaPreview(id: string, extension: string, contentType: string, body: Buffer) {
  const source = `/media/${encodeURIComponent(id)}`
  if (contentType.startsWith('image/')) return `<div class="viewer-render image-preview"><img src="${source}" alt="${escapeHtml(id)}"></div>`
  if (contentType === 'application/pdf') return `<iframe class="viewer-frame" src="${source}" title="${escapeHtml(id)}"></iframe>`
  if (contentType === 'text/html') return `<iframe class="viewer-frame" src="/media/render/${encodeURIComponent(id)}" title="${escapeHtml(id)} 的渲染内容" sandbox="allow-scripts allow-popups"></iframe>`
  if (extension === 'md') return `<article class="viewer-render markdown">${renderMarkdown(body.toString('utf8'))}</article>`
  if (extension === 'json') {
    let content = body.toString('utf8')
    try { content = JSON.stringify(JSON.parse(content), null, 2) } catch {}
    return `<pre class="viewer-render text-preview"><code>${escapeHtml(content)}</code></pre>`
  }
  if (contentType.startsWith('text/')) return `<pre class="viewer-render text-preview"><code>${escapeHtml(body.toString('utf8'))}</code></pre>`
  return `<div class="site-empty-state"><span class="site-symbol" data-symbol="article"></span><h3>此文件需要下载后查看</h3><a class="site-ticket" href="${source}" download>下载文件</a></div>`
}

function articlePage(runtime: Runtime, blog: Blog, admin: boolean, shared = false, contentURL = '') {
  if (admin && !shared) return articleWorkspacePage(runtime, blog)
  const tags = blog.tags.map(tag => `#${escapeHtml(tag)}`).join(' · ')
  const large = isLargeBlog(blog)
  const article = large
    ? `<article class="reader-paper site-paper-panel large-blog-preview" data-large-blog="true" data-blogname="${escapeHtml(blog.title)}"${contentURL ? ` data-content-url="${escapeHtml(contentURL)}"` : ''}>正在加载第一段内容…</article>${largeBlogControls()}`
    : `<article class="reader-paper site-paper-panel"><div class="markdown">${renderMarkdown(blog.content)}</div></article>`
  return documentPage('get-public', 'GUCCANG/GET_PUBLIC', `
    <div id="sidebar-container" class="sidebar-container hide-sidebar"><aside class="sidebar">
      <a href="/main"><div class="img-cycle">G</div></a><a href="/main">主页</a>
      <div class="reader-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="article"></span><span class="site-status-mark">${shared ? 'SHARED READING' : 'PUBLIC READING'}</span></div>
      <div class="separator"></div><h2 id="title">${escapeHtml(blog.title)}</h2><div class="separator"></div>
      <p id="ctime" class="meta-row">创建 ${formatTime(blog.createTime)}<br>修改 ${formatTime(blog.modifyTime)}<br>阅读 ${blog.accessCount} · 修订 ${blog.modifyCount}</p>
      <div class="separator"></div><label for="tags">标签</label><input id="tags" readonly value="${escapeHtml(tags)}"><a class="site-ticket back-ticket" href="/main">返回首页</a>
    </aside><button class="bubble" id="bubble" type="button" aria-label="展开或收起文章信息" aria-expanded="false">≡</button></div>
    <main class="reader-workspace">${article}</main>`, uiScript, 'reader-body')
}

function articleWorkspacePage(runtime: Runtime, blog: Blog) {
  const title = escapeHtml(blog.title)
  const action = `/blog/${encodeURIComponent(blog.title)}`
  const tags = escapeHtml(blog.tags.join(', '))
  const shareDays = clamp(runtime.config.shareDays, 1, 365, 7)
  const large = isLargeBlog(blog)
  const workspace = large
    ? `<form id="articleEditor" class="article-editor-form editor-form"><div class="buttons-container site-paper-panel"><a class="back-button" href="/link">← 返回</a><span class="large-blog-readonly">大文档只读模式</span></div><section class="editor-container editor-content site-paper-panel" data-editor-view="preview-only"><div id="md" class="md markdown preview large-blog-preview" data-large-blog="true" data-blogname="${title}" data-content-url="/api/blog/content?blogname=${encodeURIComponent(blog.title)}">正在加载第一段内容…</div></section></form>${largeBlogControls()}`
    : `<form id="articleEditor" class="article-editor-form editor-form" method="post" action="${action}">
      <div class="buttons-container site-paper-panel"><a class="back-button" href="/link">← 返回</a><div class="get-view-switcher" aria-label="编辑器显示模式"><button class="view-mode-btn" data-view-mode="editor-only" type="button">编辑</button><button class="view-mode-btn" data-view-mode="split" type="button">编辑+预览</button><button class="view-mode-btn active" data-view-mode="preview-only" type="button">预览</button></div><label class="right-button upload-image-button upload">上传文件<input class="media-input" type="file" accept="image/*,.txt,.md,.html,.htm,.csv,.json,.xml,.yaml,.yml,.zip,.pdf"></label><button class="right-button mobile-view-toggle" data-mobile-view-toggle type="button" title="切换到编辑模式">📝 编辑</button><button class="right-button save-button" type="submit">保存修改</button></div>
      <section class="editor-container editor-content site-paper-panel" data-editor-view="preview-only"><textarea class="article-source" name="content" wrap="hard" spellcheck="false" aria-label="博客正文">${escapeHtml(blog.content)}</textarea><div id="md" class="md markdown preview">${renderMarkdown(blog.content)}</div></section>
    </form>`
  return documentPage('get', 'GUCCANG/GET', `
    <div id="sidebar-container" class="sidebar-container hide-sidebar"><aside class="sidebar">
      <a href="/main"><div class="img-cycle">G</div></a><a href="/main">主页</a>
      <div class="reader-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="article"></span><span class="site-status-mark">ARTICLE DESK</span></div>
      <div class="separator"></div><h2 id="title">${title}</h2><div class="separator"></div><p>${formatTime(blog.createTime)}</p><div class="separator"></div>
      <label for="article-tags">标签</label><input id="article-tags" form="articleEditor" name="tags" value="${tags}" placeholder="技术, Cordis"><div class="separator"></div>
      <section class="permission-section"><strong>博客权限设置</strong><label class="sidebar-choice"><input form="articleEditor" type="radio" name="access" value="private"${blog.access === 'private' ? ' checked' : ''}><span>🔒 私有</span></label><label class="sidebar-choice"><input form="articleEditor" type="radio" name="access" value="public"${blog.access === 'public' ? ' checked' : ''}><span>🌐 公开</span></label><label class="sidebar-choice"><input form="articleEditor" type="radio" name="access" value="protected"${blog.access === 'protected' ? ' checked' : ''}><span>🔐 密码保护</span></label><label class="sidebar-password" for="article-password">访问密码</label><input id="article-password" form="articleEditor" type="password" name="password" placeholder="留空表示不修改" autocomplete="new-password"></section>
      <div class="sidebar-bottom"><form method="post" action="${action}/share"><button class="bottom-button" type="submit">生成 ${shareDays} 天分享</button></form><form method="post" action="${action}/delete" onsubmit="return confirm('确定删除？')"><button class="bottom-button danger" type="submit">删除</button></form></div>
    </aside><button class="bubble" id="bubble" type="button" aria-label="展开或收起文章信息" aria-expanded="false">≡</button></div>
    <main class="reader-workspace">${workspace}</main>`, uiScript, 'reader-body')
}

function isLargeBlog(blog: Blog) {
  return Buffer.byteLength(blog.content, 'utf8') > 256 * 1024
    && blog.access !== 'protected'
    && !blog.tags.includes('日记')
}

function largeBlogControls() {
  return '<div id="largeBlogControls" class="large-blog-controls"><span id="largeBlogStatus">准备加载大文档…</span><button id="largeBlogLoadMore" type="button">加载更多</button></div>'
}

function editorPage(_runtime: Runtime) {
  return documentPage('markdown-editor', '写博客 · GUCCANG', `<form class="writing-shell editor-form" method="post" action="/blog">
    <header class="writing-header site-hanging-nav"><a class="brand-back" href="/main"><span>G</span> 内容工作台</a><div class="header-actions"><a class="quiet-action" href="/image-paste-demo">试用图片粘贴</a><button class="save-action" type="submit">保存博客</button></div></header>
    <section class="article-meta site-page-hero"><div class="site-page-hero__copy"><p class="section-kicker site-kicker">新建博客</p><input id="title" name="title" placeholder="给这篇内容起个标题" aria-label="博客标题" required maxlength="120"><input id="tags" name="tags" placeholder="添加标签，用 | 分隔" aria-label="博客标签"></div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="editor"></span></div></section>
    <details class="access-panel site-paper-panel"><summary><span>访问设置</span><small>私有、公开和密码保护</small></summary><div class="access-grid"><fieldset><legend>可见范围</legend><label class="choice"><input type="radio" name="access" value="private" checked><span>私有</span><small>仅管理员可见</small></label><label class="choice"><input type="radio" name="access" value="public"><span>公开</span><small>任何人可访问</small></label></fieldset><fieldset><legend>额外保护</legend><label class="choice"><input type="radio" name="access" value="protected"><span>访问密码</span><small>访客输入密码后阅读</small></label></fieldset><div class="password-field"><label for="editor-password">访问密码</label><input id="editor-password" type="password" name="password" placeholder="选择密码保护后填写" autocomplete="new-password"><small>密码只在服务端校验，不会进入页面数据。</small></div></div></details>
    <nav class="writing-toolbar site-paper-panel" aria-label="Markdown 工具栏"><div class="format-tools"><button type="button" data-format="bold"><b>B</b></button><button type="button" data-format="italic"><i>I</i></button><button type="button" data-format="heading">H</button><button type="button" data-format="link">链接</button><button type="button" data-format="image">图片链接</button><label class="upload-image-action upload">上传文件<input class="media-input" type="file" accept="image/*,.txt,.md,.csv,.json,.zip,.pdf"></label><button type="button" data-format="code">&lt;/&gt;</button><button type="button" data-format="list">列表</button><button type="button" data-format="quote">引用</button></div><div class="view-switcher" aria-label="显示模式"><button class="view-mode-btn" data-view-mode="editor-only" type="button">编辑</button><button class="view-mode-btn active" data-view-mode="split" type="button">双栏</button><button class="view-mode-btn" data-view-mode="preview-only" type="button">预览</button></div></nav>
    <section class="editor-content site-paper-panel" data-editor-view="split"><div class="editor-wrapper"><div class="pane-title"><span class="pane-dot"></span> Markdown <span class="word-count">0 字符</span></div><textarea class="editor" name="content" spellcheck="false" aria-label="博客正文" required></textarea><p class="paste-hint">支持图片、TXT、Markdown、HTML、CSV、JSON、XML、YAML、ZIP、PDF（最大 10MB）；也可粘贴截图或拖入文件，上传后会自动插入 Markdown。</p></div><div class="preview-wrapper"><div class="pane-title">阅读预览 <span class="preview-badge">实时</span></div><div class="markdown preview"></div></div></section>
  </form>`, uiScript, 'workspace-page')
}

function imagePasteDemoPage() {
  return documentPage('image-paste-demo', '截图粘贴试验 · GUCCANG', `<main class="demo-shell site-shell">
    <header class="demo-header site-hanging-nav"><a class="back-link" href="/editor">← 返回编辑器</a><span class="eyebrow">交互试验</span></header>
    <section class="intro site-page-hero"><div class="site-page-hero__copy"><p class="kicker site-kicker">截图直接进入文章</p><h1 class="site-page-title">粘贴一张图片，看看感觉是否自然。</h1><p class="site-page-description">先截屏后按 <kbd>Ctrl</kbd> + <kbd>V</kbd>，或把本地图片直接拖入编辑区。本页不会保存任何图片或博客。</p></div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="editor"></span></div></section>
    <section class="workspace site-paper-panel" aria-label="截图粘贴试验区"><div class="editor-panel"><div class="panel-label"><span class="signal"></span> Markdown 编辑区 <span id="paste-state" class="state">等待粘贴</span></div><textarea id="demo-editor" spellcheck="false" aria-label="Markdown 编辑区"># 我的记录\n\n把截图粘贴到这里。</textarea><p class="hint">支持截图粘贴和本地图片拖入。普通文字仍按原方式粘贴。</p></div><div class="preview-panel"><div class="panel-label">实时预览 <span class="preview-note">仅本次页面有效</span></div><div id="preview" class="preview" aria-live="polite">等待截图粘贴</div></div></section>
    <section class="markdown-card site-paper-panel"><div><p class="card-title">将来写入文章的内容</p><p class="card-copy">正式接入后，上传成功会自动把 Markdown 图片引用插入到光标位置。</p></div><code id="markdown-output">等待粘贴图片…</code></section>
  </main>`, `${uiScript}\n${imagePasteScript}`)
}

function protectedPage(_runtime: Runtime, title: string) {
  return documentPage('diary-password', '密码验证 - GUCCANG', `<main class="password-container diary-access-card site-paper-panel">
    <div class="diary-access-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="warning"></span><span class="site-status-mark">PRIVATE DIARY</span></div>
    <h1 class="title">密码验证</h1><p class="subtitle">此博客受密码保护，请输入访问密码</p>
    <div class="blog-name">${escapeHtml(title)}</div><div class="warning"><strong>提示：</strong> 博客内容包含私人信息，需要密码验证后才能访问。</div>
    <form method="get" action="/get"><input type="hidden" name="blogname" value="${escapeHtml(title)}"><div class="form-group"><label for="diary_pwd">访问密码</label><input type="password" id="diary_pwd" name="diary_pwd" placeholder="请输入博客访问密码" required autofocus autocomplete="current-password"></div><button type="submit" class="submit-btn">🔓 验证并访问</button></form>
    <a href="/main" class="back-link">← 返回主页</a>
  </main>`, uiScript)
}

function protectedErrorPage(title: string) {
  const retry = `/get?blogname=${encodeURIComponent(title)}`
  return documentPage('diary-password-error', '密码错误 - GUCCANG', `<main class="error-container diary-access-card site-paper-panel">
    <div class="diary-access-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="error"></span><span class="site-status-mark">ACCESS DENIED</span></div>
    <h1 class="title">密码错误</h1><p class="subtitle">访问密码不正确，请重新输入</p>
    <div class="blog-name">${escapeHtml(title)}</div><div class="error-message"><strong>错误：</strong> 您输入的密码不正确，无法访问此博客。</div>
    <div class="tips"><strong>提示：</strong><ul><li>请确认密码输入正确</li><li>密码区分大小写</li><li>如果忘记密码，请联系管理员</li></ul></div>
    <a href="${retry}" class="retry-btn">🔄 重新输入密码</a><a href="/main" class="back-link">← 返回主页</a>
  </main>`, uiScript)
}

function loginPage(runtime: Runtime) {
  if (!runtime.password) return page(runtime, '免登录模式', '<p>当前为仅限本机的免登录学习模式。</p>', true)
  return documentPage('login', 'GUCCANG/LOGIN', `<div class="background-animation" aria-hidden="true"></div><section class="login-container site-paper-panel">
    <div class="login-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="account"></span><span class="site-status-mark">PRIVATE ENTRY</span></div>
    <h1 class="login-title">登录</h1><div class="login-tabs"><button class="tab-button active" type="button">账号密码</button><button class="tab-button" type="button" disabled>短信登录</button><button class="tab-button" type="button" disabled>注册账号</button></div>
    <form class="login-form" method="post" action="/login"><div class="form-group"><label>账号</label><input name="account" placeholder="请输入账号" required autofocus autocomplete="username"><span class="icon" aria-hidden="true">♟</span></div><div class="form-group"><label>密码</label><input type="password" name="password" placeholder="请输入密码" required autocomplete="current-password"><span class="icon" aria-hidden="true">▣</span></div><button class="login-button" type="submit">登 录</button></form>
  </section>`, uiScript)
}

function sharePage(runtime: Runtime, title: string, url: string, days: number) {
  return page(runtime, '分享链接', `
    <section class="narrow-card site-paper-panel"><p class="site-kicker">TEMPORARY READING TICKET</p><h1>分享“${escapeHtml(title)}”</h1>
      <p>链接 ${days} 天内有效，持有链接者无需登录即可阅读。</p>
      <input class="share-url" data-share-url readonly value="${escapeHtml(url)}" onclick="this.select()">
      <p><a href="${escapeHtml(url)}">验证分享链接</a></p>
    </section>`, true)
}

function page(runtime: Runtime, title: string, body: string, admin: boolean) {
  return documentPage('document', `${title} - Cordis Blog`, `${archiveHeader(runtime, admin)}<main class="auth-page">${body}</main>`, uiScript)
}

function archiveHeader(runtime: Runtime, admin: boolean) {
  return `<header class="library-header site-shell site-hanging-nav"><a class="library-brand" href="/main"><span>G</span><strong>BLOG</strong></a><nav>${admin ? '<a class="library-write" href="/editor">写博客</a>' : ''}<a href="/public">公开博客</a><a href="/main">返回主页</a>${authLink(runtime, admin)}</nav></header>`
}

function libraryHeader(runtime: Runtime, admin: boolean) {
  const account = !runtime.password
    ? '<span class="library-account" title="本机免登录" aria-label="本机免登录账户">L</span>'
    : admin
      ? '<form class="library-account-form" method="post" action="/logout"><button class="library-account" type="submit" title="退出登录" aria-label="退出管理员账户">A</button></form>'
      : '<a class="library-account" href="/login" title="登录" aria-label="登录管理员账户">A</a>'
  return `<header class="library-header site-shell site-hanging-nav"><a class="library-brand" href="/main"><span>G</span><strong>BLOG</strong></a><nav>${admin ? '<a class="library-write" href="/editor">写博客</a>' : ''}<a href="/main">返回主页</a>${account}</nav></header>`
}

function queryHeader(runtime: Runtime, admin: boolean) {
  const avatar = escapeHtml((runtime.username[0] || 'A').toUpperCase())
  const account = !runtime.password
    ? '<span class="query-account" title="本机免登录" aria-label="本机免登录账户">L</span>'
    : admin
      ? `<form class="query-account-form" method="post" action="/logout"><button class="query-account" type="submit" title="退出登录" aria-label="退出管理员账户">${avatar}</button></form>`
      : `<a class="query-account" href="/login" title="登录" aria-label="登录管理员账户">${avatar}</a>`
  return `<header class="query-header site-shell site-hanging-nav"><a class="query-brand" href="/main"><span>G</span><strong>搜索博客</strong></a><nav><a href="/link">BLOG</a>${account}</nav></header>`
}

function simpleIndexHeader() {
  return '<header class="site-shell site-hanging-nav"><a href="/main">GUCCANG</a><nav><a href="/link">博客档案</a></nav></header>'
}

function authLink(runtime: Runtime, admin: boolean) {
  if (!runtime.password) return '<span class="site-status-mark">LOCAL</span>'
  return admin
    ? '<form method="post" action="/logout"><button class="site-ticket" type="submit">退出</button></form>'
    : '<a href="/login">登录</a>'
}

function documentPage(pageName: string, title: string, body: string, script = '', bodyClass = '') {
  return `<!doctype html><html lang="zh-CN" data-page="${escapeHtml(pageName)}" data-theme="classic"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='28' fill='%23c84f35'/%3E%3Ctext x='32' y='42' text-anchor='middle' font-size='31' fill='white'%3EG%3C/text%3E%3C/svg%3E"><style>${uiStyles}</style></head><body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ''}>${body}${script ? `<script>${script}</script>` : ''}</body></html>`
}

function accessLabel(access: BlogAccess) {
  return access === 'public' ? '公开' : access === 'private' ? '私有' : '密码保护'
}

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? escapeHtml(value) : escapeHtml(date.toLocaleString('zh-CN'))
}

function formatClock(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return escapeHtml(value)
  return escapeHtml(date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }))
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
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
  if (origin === 'null') {
    try {
      if (isLoopback(new URL(`http://${req.headers.host ?? ''}`).hostname)) return
    } catch {}
    throw new HttpError(403, '拒绝来源不明的非本机写操作')
  }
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

async function readMultipartFile(req: IncomingMessage, limit: number) {
  const contentType = req.headers['content-type'] ?? ''
  const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)?.slice(1).find(Boolean)
  if (!boundary || boundary.length > 70) throw new HttpError(415, '上传必须使用 multipart/form-data')
  const body = await readBody(req, limit + 1024 * 1024)
  const marker = Buffer.from(`--${boundary}`)
  const nextMarker = Buffer.from(`\r\n--${boundary}`)
  const separator = Buffer.from('\r\n\r\n')
  let cursor = 0
  while (cursor < body.length) {
    const boundaryStart = body.indexOf(marker, cursor)
    if (boundaryStart < 0) break
    let headerStart = boundaryStart + marker.length
    if (body.subarray(headerStart, headerStart + 2).toString() === '--') break
    if (body.subarray(headerStart, headerStart + 2).toString() === '\r\n') headerStart += 2
    const headerEnd = body.indexOf(separator, headerStart)
    if (headerEnd < 0) break
    const headers = body.subarray(headerStart, headerEnd).toString('utf8')
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] ?? ''
    const field = disposition.match(/(?:^|;)\s*name="([^"]+)"/i)?.[1]
    const filename = disposition.match(/(?:^|;)\s*filename="([^"]*)"/i)?.[1]
    const dataStart = headerEnd + separator.length
    const dataEnd = body.indexOf(nextMarker, dataStart)
    if (dataEnd < 0) break
    cursor = dataEnd + 2
    if ((field !== 'file' && field !== 'image') || filename === undefined) continue
    const fileBody = body.subarray(dataStart, dataEnd)
    if (!fileBody.length || fileBody.length > limit) throw new HttpError(413, '文件不能为空且不能超过上传上限')
    const extension = filename.toLowerCase().match(/\.([a-z\d]+)$/)?.[1] ?? ''
    const declared = headers.match(/content-type:\s*([^;\r\n]+)/i)?.[1].trim().toLowerCase() ?? ''
    const detected = mediaExtensions[declared] ? declared : mediaTypes[extension]
    if (!detected) throw new HttpError(415, '不支持的媒体类型')
    return { filename: cleanFilename(filename), contentType: detected, body: fileBody }
  }
  throw new HttpError(400, '缺少上传文件')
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
  const cleaned = [...filename]
    .map(char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char)
    .join('')
    .trim()
  return cleaned.slice(0, 120) || 'asset'
}

function setSecurityHeaders(res: ServerResponse) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
}

function html(res: ServerResponse, body: string, status = 200) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body)
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function text(res: ServerResponse, value: string, status = 200) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(value)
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
  'text/html': 'html',
  'text/csv': 'csv',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'text/yaml': 'yaml',
  'application/yaml': 'yaml',
  'application/x-yaml': 'yaml',
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
}

const mediaTypes = Object.fromEntries(Object.entries(mediaExtensions).map(([type, extension]) => [extension, type]))

// Re-export renderer helpers so学习测试可以直接验证 XSS 边界和 Markdown 结果。
export { escapeHtml, excerpt, renderMarkdown } from './markdown.ts'

export default { name, inject, apply }

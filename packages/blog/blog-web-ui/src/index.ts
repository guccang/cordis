import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import type { Blog, BlogAccess, BlogMeta } from '@cordisjs/example-blog'
import { escapeHtml, renderMarkdown } from './markdown.ts'
import { uiScript, uiStyles } from './ui.ts'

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
  if (method === 'GET' && segments[0] === 'main') return renderPortal(runtime, req, res)
  if (method === 'GET' && segments[0] === 'public') return renderPublic(runtime, res, url)
  if (method === 'GET' && segments[0] === 'link') return renderHome(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'editor') return renderEditor(runtime, req, res)
  if (method === 'GET' && segments[0] === 'search') return renderSearch(runtime, req, res, url)
  if (method === 'GET' && segments[0] === 'list') return renderIndex(runtime, req, res)
  if (method === 'GET' && segments[0] === 'tags') return renderTagIndex(runtime, req, res)
  if (method === 'GET' && segments[0] === 'get') {
    const title = url.searchParams.get('blogname') ?? ''
    if (!title) throw new HttpError(400, 'blogname 参数不能为空')
    return renderBlog(runtime, req, res, title, url.searchParams.get('password') ?? '')
  }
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
  if (method === 'GET' && segments[0] === 'media' && segments[2] === 'view' && segments.length === 3) {
    return renderMediaViewer(runtime, res, segments[1])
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
  const recent = await runtime.ctx.blog.query({ access: admin ? undefined : 'public', offset: 0, limit: 3 })
  html(res, portalPage(runtime, recent.items, admin))
}

/** 独立写作页面，对齐 go_blog `/editor` 的双栏编辑工作台。 */
async function renderEditor(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  if (!admin) return redirect(res, '/login')
  html(res, editorPage(runtime))
}

async function renderSearch(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL) {
  const admin = isAdmin(runtime, req)
  const keyword = url.searchParams.get('q') ?? url.searchParams.get('query') ?? ''
  const result = await runtime.ctx.blog.query({ keyword, access: admin ? undefined : 'public', offset: 0, limit: 50 })
  html(res, searchPage(runtime, result.items, result.total, keyword, admin))
}

async function renderIndex(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  const result = await runtime.ctx.blog.query({ access: admin ? undefined : 'public', offset: 0, limit: 100 })
  html(res, indexPage(runtime, 'list', 'INDEX · ALL ITEMS', '博客条目', '按修改时间陈列当前集合中的全部记录。', 'archive',
    result.items.map(meta => `<a href="/blog/${encodeURIComponent(meta.title)}">${escapeHtml(meta.title)}<small>${formatTime(meta.modifyTime)}</small></a>`), admin))
}

async function renderTagIndex(runtime: Runtime, req: IncomingMessage, res: ServerResponse) {
  const admin = isAdmin(runtime, req)
  const tags = await runtime.ctx.blog.tags(admin ? undefined : 'public')
  html(res, indexPage(runtime, 'tags', 'INDEX · TAGS', '标签索引', '沿着主题线索回到相关的文章与记录。', 'search',
    tags.map(tag => `<a href="/tag/${encodeURIComponent(tag.name)}"><strong>#${escapeHtml(tag.name)}</strong><small>${tag.count} 篇记录</small></a>`), admin))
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
  const metadata: MediaMetadata = { filename: originalName, contentType, size: body.length }
  await writeFile(join(runtime.mediaDir, `${id}.meta.json`), JSON.stringify(metadata), { flag: 'wx' })
  json(res, {
    id,
    url: `/media/${id}`,
    viewUrl: `/media/${id}/view`,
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

async function renderMediaViewer(runtime: Runtime, res: ServerResponse, id: string) {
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
  if (!/^visual-symbols-(05|06|09|10)\.webp$/.test(name)) throw new HttpError(404, '视觉资源不存在')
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
  metas: BlogMeta[],
  total: number,
  pageNumber: number,
  limit: number,
  keyword: string,
  tag: string,
  tags: { name: string; count: number }[],
  admin: boolean,
) {
  const items = metas.map(meta => `
    <article class="blog-card" data-title="${escapeHtml(meta.title)}">
      <a href="/blog/${encodeURIComponent(meta.title)}" class="blog-card-link">
        <div class="blog-card-body">
          <div class="blog-card-meta">
            <span class="blog-date">${formatTime(meta.modifyTime)}</span>
            <span class="site-status-mark">${accessLabel(meta.access)}</span>
          </div>
          <h2 class="blog-card-title">${escapeHtml(meta.title)}</h2>
          <p class="blog-card-preview">${meta.tags.length ? meta.tags.map(tagName => `#${escapeHtml(tagName)}`).join(' · ') : `阅读 ${meta.accessCount} 次 · 修订 ${meta.modifyCount} 次`}</p>
        </div>
      </a>
    </article>`).join('') || `<div class="site-empty-state">
      <span class="site-symbol" data-symbol="empty" aria-hidden="true"></span>
      <h3>暂无博客</h3><p>没有找到符合当前条件的内容。</p>
      ${admin ? '<a class="site-ticket" href="/editor">写下第一篇博客</a>' : ''}
    </div>`
  const tagCloud = tags.map(item => `<a${tag === item.name ? ' class="is-active"' : ''} href="/tag/${encodeURIComponent(item.name)}">#${escapeHtml(item.name)} <small>${item.count}</small></a>`).join('')
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const query = new URLSearchParams()
  if (keyword) query.set('q', keyword)
  if (tag) query.set('tag', tag)
  const pageLink = (page: number, label: string) => {
    const next = new URLSearchParams(query)
    next.set('page', String(page))
    return `<a class="site-ticket" href="/?${next}">${label}</a>`
  }
  const pagination = `<nav class="pagination">
    ${pageNumber > 1 ? pageLink(pageNumber - 1, '← 上一页') : ''}
    <span>第 ${pageNumber} / ${totalPages} 页，共 ${total} 篇</span>
    ${pageNumber < totalPages ? pageLink(pageNumber + 1, '下一页 →') : ''}
  </nav>`
  const editor = admin ? `<details class="editor-drawer"><summary class="site-ticket">＋ 在当前页展开写作台</summary>${editorForm('/blog', '发布博客')}</details>` : ''
  return documentPage('link', '博客档案', `
    ${archiveHeader(runtime, admin)}
    <main class="library-shell site-shell">
      <section class="site-page-hero">
        <div class="site-page-hero__copy"><p class="site-kicker">PERSONAL WRITING ARCHIVE</p>
          <h1 class="site-page-title">博客档案</h1>
          <p class="site-page-description">在写下的文字里搜索、筛选和继续阅读。每一篇记录都是悬廊中的一份长期档案。</p>
        </div>
        <div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="archive"></span><strong class="library-count">${total} 篇</strong></div>
      </section>
      <form class="library-toolbar site-paper-panel" method="get" action="/">
        <div class="search-wrapper"><span class="search-glyph">⌕</span><input id="search" name="q" value="${escapeHtml(keyword)}" placeholder="搜索博客或输入高级命令…"></div>
        <button class="site-ticket" type="submit">搜索</button>
        <button class="btn-icon" type="button" data-toggle-view title="切换视图" aria-label="切换内容视图">▦</button>
      </form>
      <section class="site-section">
        <nav class="filter-tags"><a${!tag ? ' class="is-active"' : ''} href="/">全部</a>${tagCloud}</nav>
        <div class="blog-grid">${items}</div>${pagination}${editor}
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
    <main class="blog-main site-shell site-section"><div class="blog-grid">${content}</div></main>
    <footer class="page-footer"><div class="footer-inner"><span>公开博客数量: ${total}</span><span>·</span><span>版本: Cordis Blog</span></div></footer>`, uiScript)
}

function portalPage(runtime: Runtime, recent: BlogMeta[], admin: boolean) {
  const recentCards = recent.map(meta => `<a class="recent-card" href="/blog/${encodeURIComponent(meta.title)}"><time>${formatTime(meta.modifyTime)}</time><strong>${escapeHtml(meta.title)}</strong><p>${meta.tags.length ? meta.tags.map(tag => `#${escapeHtml(tag)}`).join(' ') : `${accessLabel(meta.access)} · 阅读 ${meta.accessCount}`}</p></a>`).join('')
    || '<div class="site-empty-state"><span class="site-symbol" data-symbol="empty"></span><p>还没有阅读记录。</p><a href="/link">去 BLOG 看看</a></div>'
  return documentPage('main', 'GUCCANG', `
    <header class="main-header site-shell site-hanging-nav"><a class="brand" href="/main"><span>G</span><strong>GUCCANG</strong></a><nav><a href="/link">BLOG</a><a href="/public">公开博客</a>${authLink(runtime, admin)}</nav></header>
    <main class="main-shell site-shell">
      <section class="site-page-hero"><div class="site-page-hero__copy"><p class="site-kicker">PERSONAL KNOWLEDGE PORTAL</p><h1 class="site-page-title">今天想继续什么？</h1><p class="site-page-description">从一条搜索、一篇记录或一个正在推进的目标开始，让知识沿着今天继续生长。</p>
        <form class="query-form site-paper-panel" method="get" action="/search"><label class="sr-only" for="workspaceQuery">搜索博客</label><input id="workspaceQuery" name="q" type="search" maxlength="120" placeholder="搜索博客，或输入一个想查找的问题"><div class="query-actions"><button class="site-ticket" type="submit">搜索博客</button><a class="site-ticket" href="/editor">写一篇</a></div></form>
      </div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="portal"></span></div></section>
      <section class="site-section"><div class="site-section-heading"><div><p class="site-kicker">SHORTCUT TICKETS</p><h2>快速开始</h2></div><p>选择一张行动签，直接进入今天要处理的事情。</p></div>
        <div class="quick-grid"><a class="quick-item" href="/editor"><span>＋</span><strong>写博客</strong><small>记录现在的想法</small></a><a class="quick-item" href="/link"><span>⌕</span><strong>博客档案</strong><small>搜索长期记录</small></a><a class="quick-item" href="/public"><span>◎</span><strong>公开博客</strong><small>查看对外内容</small></a></div>
      </section>
      <section class="site-section"><div class="site-section-heading"><div><p class="site-kicker">RECENT ARCHIVE</p><h2>继续阅读</h2></div><a href="/link">查看全部</a></div><div class="recent-grid">${recentCards}</div></section>
    </main>`, uiScript)
}

function searchPage(runtime: Runtime, metas: BlogMeta[], total: number, keyword: string, admin: boolean) {
  const results = metas.map(meta => `<a class="search-result site-paper-panel" href="/blog/${encodeURIComponent(meta.title)}">
    <span><small>${accessLabel(meta.access)} · ${formatTime(meta.modifyTime)}</small><strong>${escapeHtml(meta.title)}</strong></span><i>→</i>
  </a>`).join('') || `<div class="site-empty-state"><span class="site-symbol" data-symbol="empty"></span><h3>没有找到结果</h3><p>换一个标题、标签或正文关键词再试一次。</p></div>`
  return documentPage('search', '搜索博客 - GUCCANG', `
    ${archiveHeader(runtime, admin)}<main class="site-shell">
      <section class="site-page-hero"><div class="site-page-hero__copy"><a class="back-link" href="/main">← 返回主页</a><p class="site-kicker">ARCHIVE · RETRIEVAL</p><h1 class="site-page-title">搜索你的博客</h1><p class="site-page-description">从个人档案中检索标题、关键词与记忆片段。</p></div><div class="site-page-hero__exhibit"><span class="site-page-symbol" data-symbol="search"></span></div></section>
      <section class="search-workspace site-section"><form class="standalone-query site-paper-panel" method="get" action="/search"><input name="q" type="search" maxlength="120" value="${escapeHtml(keyword)}" placeholder="输入标题、关键词或一句话" autocomplete="off"><button class="site-ticket">搜索</button></form><p class="query-status">${keyword ? `“${escapeHtml(keyword)}”找到 ${total} 条结果` : `档案中共有 ${total} 篇记录`}</p><div class="search-results">${results}</div></section>
    </main>`, uiScript)
}

function indexPage(
  runtime: Runtime,
  pageName: string,
  kicker: string,
  title: string,
  description: string,
  symbol: string,
  items: string[],
  admin: boolean,
) {
  return documentPage(pageName, `${title} - GUCCANG`, `${archiveHeader(runtime, admin)}<main class="site-shell">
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
  if (extension === 'md') return `<article class="viewer-render markdown">${renderMarkdown(body.toString('utf8'))}</article>`
  if (extension === 'json') {
    let content = body.toString('utf8')
    try { content = JSON.stringify(JSON.parse(content), null, 2) } catch {}
    return `<pre class="viewer-render text-preview"><code>${escapeHtml(content)}</code></pre>`
  }
  if (contentType.startsWith('text/')) return `<pre class="viewer-render text-preview"><code>${escapeHtml(body.toString('utf8'))}</code></pre>`
  return `<div class="site-empty-state"><span class="site-symbol" data-symbol="article"></span><h3>此文件需要下载后查看</h3><a class="site-ticket" href="${source}" download>下载文件</a></div>`
}

function articlePage(runtime: Runtime, blog: Blog, admin: boolean, shared = false) {
  const tags = blog.tags.map(tag => `#${escapeHtml(tag)}`).join(' · ')
  const controls = admin && !shared ? `
    <details class="reader-controls site-paper-panel"><summary>编辑文章</summary>
      ${editorForm(`/blog/${encodeURIComponent(blog.title)}`, '保存修改', blog)}
      <div class="danger-row">
        <form method="post" action="/blog/${encodeURIComponent(blog.title)}/share"><button class="site-ticket">生成 ${clamp(runtime.config.shareDays, 1, 365, 7)} 天分享链接</button></form>
        <form method="post" action="/blog/${encodeURIComponent(blog.title)}/delete" onsubmit="return confirm('确定删除？')"><button class="site-ticket danger">删除</button></form>
      </div>
    </details>` : ''
  const back = admin && !shared ? '/link' : '/public'
  return documentPage('get-public', blog.title, `
    <div id="sidebar-container" class="sidebar-container hide-sidebar"><aside class="sidebar">
      <a href="/main"><div class="img-cycle">G</div></a><a href="/main">主页</a>
      <div class="reader-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="article"></span><span class="site-status-mark">${shared ? 'SHARED READING' : 'PUBLIC READING'}</span></div>
      <div class="separator"></div><h2>${escapeHtml(blog.title)}</h2><div class="separator"></div>
      <p class="meta-row">创建 ${formatTime(blog.createTime)}<br>修改 ${formatTime(blog.modifyTime)}<br>阅读 ${blog.accessCount} · 修订 ${blog.modifyCount}</p>
      <div class="separator"></div><label>标签</label><input readonly value="${escapeHtml(tags)}"><a class="site-ticket back-ticket" href="${back}">返回列表</a>
    </aside><button class="bubble" id="bubble" type="button" aria-label="展开或收起文章信息" aria-expanded="false">≡</button></div>
    <main class="reader-workspace"><article class="reader-paper site-paper-panel"><div class="markdown">${renderMarkdown(blog.content)}</div></article>${controls}</main>`, uiScript, 'reader-body')
}

function editorForm(action: string, submitLabel: string, blog?: Blog) {
  const access = blog?.access ?? 'private'
  return `<div class="editor-panel"><form class="editor-form site-paper-panel" method="post" action="${action}">
      ${blog ? '' : '<label>标题<input name="title" required maxlength="120" placeholder="给这篇记录一个清楚的标题"></label>'}
      <label>标签<input name="tags" value="${escapeHtml(blog?.tags.join(', ') ?? '')}" placeholder="技术, cordis, 日记"></label>
      <label>访问级别<select name="access">${accessOption('private', '私有（仅管理员）', access)}${accessOption('public', '公开', access)}${accessOption('protected', '密码保护', access)}</select></label>
      <label>访问密码<input name="password" type="password" placeholder="密码保护时填写；编辑留空表示不修改"></label>
      <label>Markdown 正文<textarea name="content" required placeholder="从这里开始写作…">${escapeHtml(blog?.content ?? '')}</textarea></label>
      <div class="editor-actions"><button class="site-ticket" type="submit">${submitLabel}</button><label class="upload site-ticket">插入图片/文件<input class="media-input" type="file"></label></div>
    </form><section class="editor-preview site-paper-panel"><p class="site-kicker">LIVE PREVIEW</p><h2>实时预览</h2><div class="markdown preview">${renderMarkdown(blog?.content ?? '')}</div></section></div>`
}

function editorPage(_runtime: Runtime) {
  return documentPage('markdown-editor', '写博客 · GUCCANG', `<form class="writing-shell editor-form" method="post" action="/blog">
    <header class="writing-header site-hanging-nav"><a class="brand-back" href="/main"><span>G</span> 内容工作台</a><div class="header-actions"><label class="quiet-action upload">试用图片粘贴<input class="media-input" type="file" accept="image/*,.txt,.md,.csv,.json,.zip,.pdf"></label><button class="save-action" type="submit">保存博客</button></div></header>
    <section class="article-meta site-page-hero"><div class="site-page-hero__copy"><p class="section-kicker site-kicker">新建博客</p><input id="title" name="title" placeholder="给这篇内容起个标题" aria-label="博客标题" required maxlength="120"><input id="tags" name="tags" placeholder="添加标签，用 | 分隔" aria-label="博客标签"></div><div class="site-page-hero__exhibit" aria-hidden="true"><span class="site-page-symbol" data-symbol="editor"></span></div></section>
    <details class="access-panel site-paper-panel"><summary><span>访问设置</span><small>私有、公开和密码保护</small></summary><div class="access-grid"><fieldset><legend>可见范围</legend><label class="choice"><input type="radio" name="access" value="private" checked><span>私有</span><small>仅管理员可见</small></label><label class="choice"><input type="radio" name="access" value="public"><span>公开</span><small>任何人可访问</small></label></fieldset><fieldset><legend>额外保护</legend><label class="choice"><input type="radio" name="access" value="protected"><span>访问密码</span><small>访客输入密码后阅读</small></label></fieldset><div class="password-field"><label for="editor-password">访问密码</label><input id="editor-password" type="password" name="password" placeholder="选择密码保护后填写"><small>密码只在服务端校验，不会进入页面数据。</small></div></div></details>
    <nav class="writing-toolbar site-paper-panel" aria-label="Markdown 工具栏"><div class="format-tools"><button type="button" data-format="bold"><b>B</b></button><button type="button" data-format="italic"><i>I</i></button><button type="button" data-format="heading">H</button><button type="button" data-format="link">链接</button><button type="button" data-format="image">图片链接</button><label class="upload-image-action upload">上传文件<input class="media-input" type="file" accept="image/*,.txt,.md,.csv,.json,.zip,.pdf"></label><button type="button" data-format="code">&lt;/&gt;</button><button type="button" data-format="list">列表</button><button type="button" data-format="quote">引用</button></div><div class="view-switcher" aria-label="显示模式"><button class="view-mode-btn" data-view-mode="editor-only" type="button">编辑</button><button class="view-mode-btn active" data-view-mode="split" type="button">双栏</button><button class="view-mode-btn" data-view-mode="preview-only" type="button">预览</button></div></nav>
    <section class="editor-content site-paper-panel" data-editor-view="split"><div class="editor-wrapper"><div class="pane-title"><span class="pane-dot"></span> Markdown <span class="word-count">0 字符</span></div><textarea class="editor" name="content" spellcheck="false" aria-label="博客正文" required></textarea><p class="paste-hint">支持图片、TXT、Markdown、HTML、CSV、JSON、XML、YAML、ZIP、PDF（最大 10MB）；也可粘贴截图或拖入文件，上传后会自动插入 Markdown。</p></div><div class="preview-wrapper"><div class="pane-title">阅读预览 <span class="preview-badge">实时</span></div><div class="markdown preview"></div></div></section>
  </form>`, uiScript, 'workspace-page')
}

function protectedPage(runtime: Runtime, title: string) {
  return page(runtime, '密码保护', `
    <section class="narrow-card site-paper-panel"><p class="site-kicker">PROTECTED ARCHIVE</p><h1>${escapeHtml(title)}</h1><p>这篇博客需要访问密码。</p>
    <form method="get" action="/blog/${encodeURIComponent(title)}">
      <div class="form-group"><label>访问密码</label><input type="password" name="password" required autofocus></div><button class="site-ticket">打开</button>
    </form></section>`, false)
}

function loginPage(runtime: Runtime) {
  if (!runtime.password) return page(runtime, '免登录模式', '<p>当前为仅限本机的免登录学习模式。</p>', true)
  return documentPage('login', 'GUCCANG/LOGIN', `<div class="background-animation" aria-hidden="true"></div><section class="login-container site-paper-panel">
    <div class="login-artifact" aria-hidden="true"><span class="site-symbol" data-symbol="account"></span><span class="site-status-mark">PRIVATE ENTRY</span></div>
    <h1 class="login-title">登录</h1><div class="login-tabs"><button class="tab-button active" type="button">账号密码</button><button class="tab-button" type="button" disabled>短信登录</button><button class="tab-button" type="button" disabled>注册账号</button></div>
    <form class="login-form" method="post" action="/login"><div class="form-group"><label>账号</label><input name="username" placeholder="请输入账号" required autofocus autocomplete="username"><span class="icon" aria-hidden="true">♟</span></div><div class="form-group"><label>密码</label><input type="password" name="password" placeholder="请输入密码" required autocomplete="current-password"><span class="icon" aria-hidden="true">▣</span></div><button class="login-button" type="submit">登 录</button></form>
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

function authLink(runtime: Runtime, admin: boolean) {
  if (!runtime.password) return '<span class="site-status-mark">LOCAL</span>'
  return admin
    ? '<form method="post" action="/logout"><button class="site-ticket" type="submit">退出</button></form>'
    : '<a href="/login">登录</a>'
}

function documentPage(pageName: string, title: string, body: string, script = '', bodyClass = '') {
  return `<!doctype html><html lang="zh-CN" data-page="${escapeHtml(pageName)}" data-theme="classic"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='28' fill='%23c84f35'/%3E%3Ctext x='32' y='42' text-anchor='middle' font-size='31' fill='white'%3EG%3C/text%3E%3C/svg%3E"><style>${uiStyles}</style></head><body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ''}>${body}${script ? `<script>${script}</script>` : ''}</body></html>`
}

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

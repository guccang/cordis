import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { Context, Service } from 'cordis'
import { BlogStore } from './store.ts'

export { BlogStore } from './store.ts'

const scrypt = promisify(scryptCallback)

/**
 * 博客访问级别，对应 go blog-agent 的主要权限用法。
 *
 * - `private`：只有已登录的管理者可以查看。
 * - `public`：任何访问者都可以查看。
 * - `protected`：管理者可直接查看，访客需要文章密码。
 *
 * go blog-agent 还把“日记”作为独立位标记；本案例用 private/protected
 * 表达相同的实际访问结果，日记仍可通过 `日记` 标签分类。
 */
export type BlogAccess = 'private' | 'public' | 'protected'

/** 博客元数据。事件、列表和搜索只返回这些字段，不泄露正文和密码摘要。 */
export interface BlogMeta {
  title: string
  createTime: string
  modifyTime: string
  accessTime?: string
  accessCount: number
  modifyCount: number
  access: BlogAccess
  tags: string[]
  passwordProtected: boolean
}

/** 提供给普通消费者的完整博客：公开元数据 + Markdown 正文。 */
export interface Blog extends BlogMeta {
  content: string
}

/**
 * 存储层使用的内部模型。密码只保存 scrypt 摘要，不保存明文；BlogService
 * 返回 Blog 时会剥离本字段，事件和 Web API 也永远不会包含它。
 */
export interface StoredBlog extends Blog {
  passwordHash?: string
}

/** 创建或更新博客时可以同时维护的内容属性。 */
export interface BlogWriteOptions {
  access?: BlogAccess
  tags?: string[]
  /** protected 博客的访问密码；更新时省略表示保留原密码。 */
  password?: string
}

/** 打开博客时由 HTTP 等边界层传入的访问证明。 */
export interface BlogOpenOptions {
  /** 已登录管理者可访问所有级别。 */
  authenticated?: boolean
  /** protected 博客的访客密码。 */
  password?: string
  /** false 时只做权限校验和读取，不重复增加分块请求的访问次数。 */
  track?: boolean
}

/** 博客分页、搜索与标签过滤条件。 */
export interface BlogQuery {
  keyword?: string
  tag?: string
  access?: BlogAccess
  offset?: number
  limit?: number
}

/** query() 的稳定分页返回值，便于 Web 页面和 JSON API 共用。 */
export interface BlogPage {
  items: BlogMeta[]
  total: number
  offset: number
  limit: number
}

/** 标签及其文章数量。 */
export interface BlogTag {
  name: string
  count: number
}

declare module 'cordis' {
  interface Context {
    blog: BlogService
  }

  interface Events {
    /** 新博客创建后触发，只携带元数据。 */
    'blog/created'(meta: BlogMeta): void
    /** 博客正文或属性更新后触发，只携带元数据。 */
    'blog/updated'(meta: BlogMeta): void
    /** 博客删除后触发。 */
    'blog/deleted'(title: string): void
    /** 博客通过阅读入口成功打开后触发。 */
    'blog/opened'(meta: BlogMeta): void
  }
}

/**
 * 博客领域服务。
 *
 * 它对齐 go blog-agent 的博客主链路：CRUD、访问权限、标签、分页搜索、
 * 访问/修改统计与 Hook。HTTP、AI 和具体存储都是外围 package，只依赖
 * 本服务的公开 API。
 */
export class BlogService extends Service {
  static inject = ['blog-store']

  /** 同一标题的写操作排进同一 Promise 链，避免跨 await 的竞态。 */
  private writes = new Map<string, Promise<unknown>>()

  constructor(ctx: Context) {
    super(ctx, 'blog')
  }

  private get store(): BlogStore {
    return this.ctx['blog-store']
  }

  /** 把同标题操作串行化；不同标题仍可并行读写。 */
  private enqueue<T>(title: string, action: () => Promise<T>): Promise<T> {
    const previous = this.writes.get(title) ?? Promise.resolve()
    const next = previous.then(action, action)
    this.writes.set(title, next)
    const cleanup = () => {
      if (this.writes.get(title) === next) this.writes.delete(title)
    }
    next.then(cleanup, cleanup)
    return next
  }

  /** 列出所有博客元数据，按最近修改时间倒序。 */
  async list(): Promise<BlogMeta[]> {
    const blogs = await this.store.list()
    return blogs.sort(compareRecent).map(toMeta)
  }

  /**
   * 分页查询博客。关键词采用大小写不敏感的 AND 匹配：每个词至少出现在
   * 标题、正文或标签之一；tag 和 access 再做精确过滤。
   */
  async query(query: BlogQuery = {}): Promise<BlogPage> {
    const offset = clampInteger(query.offset, 0, Number.MAX_SAFE_INTEGER, 0)
    const limit = clampInteger(query.limit, 1, 100, 20)
    const words = (query.keyword ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
    const tag = query.tag?.trim().toLowerCase()
    const blogs = (await this.store.list())
      .filter((blog) => !query.access || blog.access === query.access)
      .filter((blog) => !tag || blog.tags.includes(tag))
      .filter((blog) => {
        if (!words.length) return true
        const haystack = `${blog.title}\n${blog.content}\n${blog.tags.join(' ')}`.toLowerCase()
        return words.every(word => haystack.includes(word))
      })
      .sort(compareRecent)
    return {
      items: blogs.slice(offset, offset + limit).map(toMeta),
      total: blogs.length,
      offset,
      limit,
    }
  }

  /** 汇总标签，按文章数倒序、同数量时按名称排序。 */
  async tags(access?: BlogAccess): Promise<BlogTag[]> {
    const counts = new Map<string, number>()
    for (const blog of await this.store.list()) {
      if (access && blog.access !== access) continue
      for (const tag of blog.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }

  /** 创建博客；默认 public 保持旧版 08-blog 编程接口的行为。 */
  async create(title: string, content: string, options: BlogWriteOptions = {}): Promise<BlogMeta> {
    title = validateTitle(title)
    return this.enqueue(title, async () => {
      if (await this.store.get(title)) throw new Error(`博客 "${title}" 已存在`)
      const access = normalizeAccess(options.access)
      const now = new Date().toISOString()
      const blog: StoredBlog = {
        title,
        content,
        createTime: now,
        modifyTime: now,
        accessCount: 0,
        modifyCount: 0,
        access,
        tags: normalizeTags(options.tags),
        passwordProtected: access === 'protected',
        passwordHash: access === 'protected' ? await createPasswordHash(options.password) : undefined,
      }
      await this.store.save(blog)
      const result = toMeta(blog)
      this.ctx.emit('blog/created', result)
      return result
    })
  }

  /** 内部读取接口：不做访客权限判断、不增加访问次数，也不返回密码摘要。 */
  async read(title: string): Promise<Blog | undefined> {
    const blog = await this.store.get(validateTitle(title))
    return blog && toBlog(blog)
  }

  /**
   * 阅读入口。验证 public/private/protected 权限后增加访问次数并发出
   * blog/opened；未获授权与不存在统一返回 undefined，避免泄露私有标题。
   */
  async open(title: string, options: BlogOpenOptions = {}): Promise<Blog | undefined> {
    title = validateTitle(title)
    return this.enqueue(title, async () => {
      const blog = await this.store.get(title)
      if (!blog || !await canOpen(blog, options)) return undefined
      if (options.track === false) return toBlog(blog)
      const next: StoredBlog = {
        ...blog,
        accessTime: new Date().toISOString(),
        accessCount: blog.accessCount + 1,
      }
      await this.store.save(next)
      this.ctx.emit('blog/opened', toMeta(next))
      return toBlog(next)
    })
  }

  /** 更新正文或属性；省略 tags/access/password 时保留原值。 */
  async update(title: string, content: string, options: BlogWriteOptions = {}): Promise<BlogMeta> {
    title = validateTitle(title)
    return this.enqueue(title, async () => {
      const blog = await this.store.get(title)
      if (!blog) throw new Error(`博客 "${title}" 不存在`)
      const access = options.access ? normalizeAccess(options.access) : blog.access
      let passwordHash = blog.passwordHash
      if (access === 'protected') {
        if (options.password !== undefined && options.password !== '') {
          passwordHash = await createPasswordHash(options.password)
        }
        if (!passwordHash) throw new Error('密码保护博客必须设置访问密码')
      } else {
        passwordHash = undefined
      }
      const next: StoredBlog = {
        ...blog,
        content,
        access,
        tags: options.tags ? normalizeTags(options.tags) : blog.tags,
        passwordProtected: access === 'protected',
        passwordHash,
        modifyTime: new Date().toISOString(),
        modifyCount: blog.modifyCount + 1,
      }
      await this.store.save(next)
      const result = toMeta(next)
      this.ctx.emit('blog/updated', result)
      return result
    })
  }

  /** 删除博客；不存在时返回 false 且不发事件。 */
  async remove(title: string): Promise<boolean> {
    title = validateTitle(title)
    return this.enqueue(title, async () => {
      const removed = await this.store.remove(title)
      if (removed) this.ctx.emit('blog/deleted', title)
      return removed
    })
  }

  /** 兼容旧接口：搜索标题、正文和标签，返回全部匹配元数据。 */
  async search(keyword: string): Promise<BlogMeta[]> {
    const page = await this.query({ keyword, limit: 100 })
    return page.items
  }
}

/** Loader 从配置文件加载模块时使用的默认插件导出。 */
export default BlogService

function toMeta(blog: StoredBlog): BlogMeta {
  return {
    title: blog.title,
    createTime: blog.createTime,
    modifyTime: blog.modifyTime,
    accessTime: blog.accessTime,
    accessCount: blog.accessCount,
    modifyCount: blog.modifyCount,
    access: blog.access,
    tags: [...blog.tags],
    passwordProtected: blog.access === 'protected',
  }
}

function toBlog(blog: StoredBlog): Blog {
  return { ...toMeta(blog), content: blog.content }
}

function compareRecent(a: StoredBlog, b: StoredBlog) {
  return b.modifyTime.localeCompare(a.modifyTime) || a.title.localeCompare(b.title)
}

function normalizeAccess(access: BlogAccess | undefined): BlogAccess {
  if (!access) return 'public'
  if (access !== 'private' && access !== 'public' && access !== 'protected') {
    throw new Error(`不支持的博客访问级别: ${access}`)
  }
  return access
}

function normalizeTags(tags: string[] | undefined): string[] {
  const normalized = [...new Set((tags ?? [])
    .map(tag => tag.trim().toLowerCase())
    .filter(Boolean))]
  if (normalized.length > 20) throw new Error('每篇博客最多设置 20 个标签')
  if (normalized.some(tag => tag.length > 40)) throw new Error('单个标签不能超过 40 个字符')
  return normalized
}

function validateTitle(title: string): string {
  title = title.trim()
  if (!title) throw new Error('博客标题不能为空')
  if (title.length > 120) throw new Error('博客标题不能超过 120 个字符')
  if (/[\u0000-\u001f<>:"/\\|?*]/.test(title) || /[. ]$/.test(title)) {
    throw new Error('博客标题包含文件系统不支持的字符')
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title)) {
    throw new Error('博客标题不能使用 Windows 保留名称')
  }
  return title
}

function clampInteger(value: number | undefined, min: number, max: number, fallback: number) {
  if (!Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value!))
}

async function createPasswordHash(password: string | undefined): Promise<string> {
  if (!password || password.length < 4) throw new Error('访问密码至少需要 4 个字符')
  if (password.length > 256) throw new Error('访问密码不能超过 256 个字符')
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, 32) as Buffer
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`
}

async function verifyPassword(password: string | undefined, encoded: string | undefined) {
  if (!password || !encoded) return false
  const [algorithm, saltText, hashText] = encoded.split('$')
  if (algorithm !== 'scrypt' || !saltText || !hashText) return false
  try {
    const expected = Buffer.from(hashText, 'base64url')
    const salt = Buffer.from(saltText, 'base64url')
    if (expected.length < 16 || expected.length > 64 || salt.length < 8 || salt.length > 64) return false
    const actual = await scrypt(password, salt, expected.length) as Buffer
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    // 元数据文件可以被用户手动编辑；损坏的摘要应表现为密码错误，而不是 500。
    return false
  }
}

async function canOpen(blog: StoredBlog, options: BlogOpenOptions) {
  if (options.authenticated || blog.access === 'public') return true
  if (blog.access === 'private') return false
  return verifyPassword(options.password, blog.passwordHash)
}

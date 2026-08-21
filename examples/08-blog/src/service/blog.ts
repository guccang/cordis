import { Context, Service } from 'cordis'

/**
 * 博客元数据。hook 事件只携带元数据,绝不携带正文——
 * 与 go_blog 的约定一致:“Bodies are never included in hook events”,
 * 这样订阅者(统计、AI、审计)不会因事件而接触用户内容。
 */
export interface BlogMeta {
  title: string
  createTime: string
  modifyTime: string
}

/** 完整博客:元数据 + 正文。 */
export interface Blog extends BlogMeta {
  content: string
}

declare module 'cordis' {
  interface Context {
    blog: BlogService
    'blog-store': BlogStore
  }

  interface Events {
    /** 新博客创建后触发,只携带元数据。 */
    'blog/created'(meta: BlogMeta): void
    /** 博客正文更新后触发,只携带元数据。 */
    'blog/updated'(meta: BlogMeta): void
    /** 博客删除后触发。 */
    'blog/deleted'(title: string): void
    /** 博客被打开阅读后触发(对应 go_blog 的 page.opened)。 */
    'blog/opened'(meta: BlogMeta): void
  }
}

/**
 * 博客存储提供者。blog 服务只面向这个抽象编程,
 * 内存、文件系统、SQLite 等实现都以插件形式注册到 `blog-store` 服务名。
 * 存储是唯一事实来源:BlogService 自身不缓存任何正文。
 */
export abstract class BlogStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'blog-store')
  }

  abstract list(): Promise<Blog[]>
  abstract get(title: string): Promise<Blog | undefined>
  abstract save(blog: Blog): Promise<void>
  /** @returns 是否确实删除了一篇存在的博客。 */
  abstract remove(title: string): Promise<boolean>
}

/**
 * 博客核心服务:CRUD + 搜索 + hook 事件。
 *
 * `static inject` 声明对存储的依赖:任何 `blog-store` 提供者
 * (内存/文件/数据库)就绪后本服务才可用;提供者消失时本服务
 * 随 fiber 自动下线,消费者无需处理“存储突然消失”的状态。
 */
export class BlogService extends Service {
  static inject = ['blog-store']

  /**
   * 每个标题一条 promise 链:同一标题的写操作严格串行,不同标题互不阻塞。
   *
   * Node 的单个同步代码段不会被打断,但 create/update 这类
   * “先 get 判断、再 save 写入”的方法跨了 await,并发调用会在
   * 判断和写入之间交错(例如两个并发 create 都通过存在性检查,
   * 或 update 把刚删除的博客复活)。串行化之后,检查-写入重新成为
   * 一个不可分割的整体。这对应 go_blog 中 sync.RWMutex 的角色。
   */
  private writes = new Map<string, Promise<unknown>>()

  constructor(ctx: Context) {
    super(ctx, 'blog')
  }

  private get store(): BlogStore {
    return this.ctx['blog-store']
  }

  /** 把对同一标题的写操作排进队列,上一条 settle(无论成败)后才执行。 */
  private enqueue<T>(title: string, action: () => Promise<T>): Promise<T> {
    const previous = this.writes.get(title) ?? Promise.resolve()
    const next = previous.then(action, action)
    this.writes.set(title, next)
    // 链尾 settle 后清理,避免 Map 随标题数量无限增长。
    const cleanup = () => {
      if (this.writes.get(title) === next) this.writes.delete(title)
    }
    next.then(cleanup, cleanup)
    return next
  }

  /** 列出全部博客的元数据。 */
  async list(): Promise<BlogMeta[]> {
    const blogs = await this.store.list()
    return blogs.map(({ content, ...meta }) => meta)
  }

  /** 创建新博客;标题已存在时报错,避免静默覆盖。 */
  async create(title: string, content: string): Promise<BlogMeta> {
    return this.enqueue(title, async () => {
      if (await this.store.get(title)) {
        throw new Error(`博客 "${title}" 已存在`)
      }
      const now = new Date().toISOString()
      const blog: Blog = { title, content, createTime: now, modifyTime: now }
      await this.store.save(blog)
      this.ctx.emit('blog/created', meta(blog))
      return meta(blog)
    })
  }

  /** 读取正文,不产生事件。供 AI 摘要等内部消费者使用。 */
  async read(title: string): Promise<Blog | undefined> {
    return this.store.get(title)
  }

  /** 打开博客:读取正文并发出 `blog/opened` 事件。 */
  async open(title: string): Promise<Blog | undefined> {
    const blog = await this.store.get(title)
    if (blog) this.ctx.emit('blog/opened', meta(blog))
    return blog
  }

  /** 更新正文;博客不存在时报错。 */
  async update(title: string, content: string): Promise<BlogMeta> {
    return this.enqueue(title, async () => {
      const blog = await this.store.get(title)
      if (!blog) throw new Error(`博客 "${title}" 不存在`)
      const next: Blog = { ...blog, content, modifyTime: new Date().toISOString() }
      await this.store.save(next)
      this.ctx.emit('blog/updated', meta(next))
      return meta(next)
    })
  }

  /** 删除博客;不存在时返回 false 且不发出事件。 */
  async remove(title: string): Promise<boolean> {
    return this.enqueue(title, async () => {
      const removed = await this.store.remove(title)
      if (removed) this.ctx.emit('blog/deleted', title)
      return removed
    })
  }

  /** 在标题和正文中做大小写不敏感的子串搜索。 */
  async search(keyword: string): Promise<BlogMeta[]> {
    const needle = keyword.toLowerCase()
    const blogs = await this.store.list()
    return blogs
      .filter(blog =>
        blog.title.toLowerCase().includes(needle)
        || blog.content.toLowerCase().includes(needle))
      .map(({ content, ...meta }) => meta)
  }
}

/** 从完整博客中剥离正文,得到事件使用的元数据。 */
function meta(blog: Blog): BlogMeta {
  const { content, ...rest } = blog
  return rest
}

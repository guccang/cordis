import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from 'cordis'
import { BlogStore, type BlogAccess, type StoredBlog } from '@cordisjs/example-blog'

export interface Config {
  /** 博客目录；每篇博客仍然保存为一个可直接备份的 `<title>.md`。 */
  dir: string
}

const metadataPrefix = '<!-- cordis-blog-meta:'
const metadataSuffix = ' -->\n'
let tmpCounter = 0

/**
 * 文件系统存储。
 *
 * 正文仍是普通 Markdown。访问级别、标签和统计数据编码在文件首行的 HTML
 * 注释中，Markdown 阅读器不会显示它；旧版没有元数据注释的 `.md` 文件会
 * 自动按 public 博客读取，第一次修改后升级成新格式。
 */
export class FsBlogStore extends BlogStore {
  private dir: string

  constructor(ctx: Context, config: Config) {
    super(ctx)
    this.dir = isAbsolute(config.dir)
      ? config.dir
      : ctx.baseUrl
        ? fileURLToPath(new URL(config.dir, ctx.baseUrl))
        : resolve(config.dir)
  }

  /** 目录就绪前不发布 blog-store 服务，避免 BlogService 读到半初始化状态。 */
  async [Service.init]() {
    await mkdir(this.dir, { recursive: true })
  }

  private fileOf(title: string): string {
    if (/[/\\]/.test(title)) throw new Error('FsBlogStore: 标题不能包含路径分隔符')
    return join(this.dir, `${title}.md`)
  }

  /** 读取新格式元数据；没有元数据时根据文件时间构造向后兼容默认值。 */
  private async readBlog(title: string, file: string): Promise<StoredBlog | undefined> {
    try {
      const [document, info] = await Promise.all([readFile(file, 'utf8'), stat(file)])
      const parsed = parseDocument(document)
      const createTime = stringValue(parsed.metadata?.createTime) ?? info.birthtime.toISOString()
      const modifyTime = stringValue(parsed.metadata?.modifyTime) ?? info.mtime.toISOString()
      const access = validAccess(parsed.metadata?.access) ? parsed.metadata.access : 'public'
      return {
        title,
        content: parsed.content,
        createTime,
        modifyTime,
        accessTime: stringValue(parsed.metadata?.accessTime),
        accessCount: numberValue(parsed.metadata?.accessCount),
        modifyCount: numberValue(parsed.metadata?.modifyCount),
        access,
        tags: stringArray(parsed.metadata?.tags),
        passwordProtected: access === 'protected',
        passwordHash: stringValue(parsed.metadata?.passwordHash),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async list(): Promise<StoredBlog[]> {
    const files = (await readdir(this.dir)).filter(file => file.endsWith('.md'))
    const blogs = await Promise.all(files.map(file =>
      this.readBlog(file.slice(0, -3), join(this.dir, file))))
    return blogs.filter((blog): blog is StoredBlog => !!blog)
  }

  async get(title: string): Promise<StoredBlog | undefined> {
    return this.readBlog(title, this.fileOf(title))
  }

  async save(blog: StoredBlog): Promise<void> {
    const file = this.fileOf(blog.title)
    const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`
    try {
      await writeFile(tmp, serializeDocument(blog), 'utf8')
      // 同目录 rename 保证读者只会看到完整旧版本或完整新版本。
      await rename(tmp, file)
    } catch (error) {
      // 写入或替换失败时尽力清理临时文件，原 Markdown 文件保持不变。
      await unlink(tmp).catch(() => undefined)
      throw error
    }
  }

  async remove(title: string): Promise<boolean> {
    try {
      await unlink(this.fileOf(title))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }
}

export default FsBlogStore

/** 文件头只保存非正文数据；title 继续由文件名表达，移动和备份都直观。 */
function serializeDocument(blog: StoredBlog): string {
  const metadata = {
    version: 1,
    createTime: blog.createTime,
    modifyTime: blog.modifyTime,
    accessTime: blog.accessTime,
    accessCount: blog.accessCount,
    modifyCount: blog.modifyCount,
    access: blog.access,
    tags: blog.tags,
    passwordHash: blog.passwordHash,
  }
  const encoded = Buffer.from(JSON.stringify(metadata)).toString('base64url')
  return `${metadataPrefix}${encoded}${metadataSuffix}${blog.content}`
}

/** 元数据损坏时把文件整体作为旧版正文读取，绝不静默丢失用户内容。 */
function parseDocument(document: string): { content: string; metadata?: Record<string, unknown> } {
  if (!document.startsWith(metadataPrefix)) return { content: document }
  const end = document.indexOf(metadataSuffix, metadataPrefix.length)
  if (end < 0) return { content: document }
  try {
    const encoded = document.slice(metadataPrefix.length, end)
    const metadata = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return { content: document }
    return { metadata, content: document.slice(end + metadataSuffix.length) }
  } catch {
    return { content: document }
  }
}

function validAccess(value: unknown): value is BlogAccess {
  return value === 'private' || value === 'public' || value === 'protected'
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from 'cordis'
import type { Blog } from '../service/blog.ts'
import { BlogStore } from '../service/blog-store.ts'

export interface Config {
  /** 博客目录;每篇博客保存为 `<title>.md`。 */
  dir: string
}

/** 临时文件序号,配合 pid 保证并发写不同标题时临时文件名不冲突。 */
let tmpCounter = 0

/**
 * 文件系统存储:每篇博客一个 Markdown 文件,与 go_blog 的
 * “博客即目录中的 .md 文件”模型一致。创建/修改时间取自文件时间戳,
 * 目录是唯一事实来源,进程重启后数据仍在。
 *
 * 用法:`root.plugin(FsBlogStore, { dir: './blogs' })`。
 */
export class FsBlogStore extends BlogStore {
  private dir: string

  constructor(
    ctx: Context,
    config: Config,
  ) {
    super(ctx)
    // Loader/Include 会把 ctx.baseUrl 设置为配置文件所在目录。这样配置中的
    // `./data/blogs` 不依赖启动命令的 cwd；直接编程注册时仍支持绝对路径，
    // 没有 baseUrl 的普通 Context 则沿用 Node 的 cwd 解析规则。
    this.dir = isAbsolute(config.dir)
      ? config.dir
      : ctx.baseUrl
        ? fileURLToPath(new URL(config.dir, ctx.baseUrl))
        : resolve(config.dir)
  }

  /** 目录不存在时创建;初始化完成前 blog 服务保持等待。 */
  async [Service.init]() {
    await mkdir(this.dir, { recursive: true })
  }

  private fileOf(title: string): string {
    if (/[/\\]/.test(title)) {
      throw new Error('FsBlogStore: 标题不能包含路径分隔符')
    }
    return join(this.dir, `${title}.md`)
  }

  private async readFile(title: string, file: string): Promise<Blog | undefined> {
    try {
      const [content, info] = await Promise.all([
        readFile(file, 'utf8'),
        stat(file),
      ])
      return {
        title,
        content,
        createTime: info.birthtime.toISOString(),
        modifyTime: info.mtime.toISOString(),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async list(): Promise<Blog[]> {
    const files = await readdir(this.dir)
    const blogs: Blog[] = []
    for (const file of files) {
      if (!file.endsWith('.md')) continue
      const blog = await this.readFile(file.slice(0, -3), join(this.dir, file))
      if (blog) blogs.push(blog)
    }
    return blogs
  }

  async get(title: string): Promise<Blog | undefined> {
    return this.readFile(title, this.fileOf(title))
  }

  async save(blog: Blog): Promise<void> {
    const file = this.fileOf(blog.title)
    // 先写临时文件再 rename:同一目录下的 rename 是原子操作,
    // 读者要么看到旧版本、要么看到新版本,永远不会读到写了一半的正文;
    // 进程中途崩溃也只会留下 .tmp 残片,不会损坏原文件。
    const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`
    await writeFile(tmp, blog.content, 'utf8')
    await rename(tmp, file)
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

/** Loader 从配置文件加载模块时使用的默认插件导出。 */
export default FsBlogStore

import { Context, Service } from 'cordis'
import type { StoredBlog } from './index.ts'

declare module 'cordis' {
  interface Context {
    'blog-store': BlogStore
  }
}

/**
 * 博客存储能力契约。
 *
 * 业务服务只依赖这四个操作。文件、内存或未来的 SQLite package 只需实现
 * 本契约，即可在配置中替换，不需要修改 BlogService、Web UI 或 AI 插件。
 */
export abstract class BlogStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'blog-store')
  }

  abstract list(): Promise<StoredBlog[]>
  abstract get(title: string): Promise<StoredBlog | undefined>
  abstract save(blog: StoredBlog): Promise<void>
  /** @returns 是否确实删除了一篇存在的博客。 */
  abstract remove(title: string): Promise<boolean>
}

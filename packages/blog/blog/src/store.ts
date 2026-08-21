import { Context, Service } from 'cordis'
import type { Blog } from './index.ts'

declare module 'cordis' {
  interface Context {
    'blog-store': BlogStore
  }
}

/**
 * 博客存储能力定义。
 *
 * 该抽象类只规定 provider 必须实现的操作，不包含任何存储策略。
 * 内存、文件系统、SQLite 等 provider 通过继承它注册为
 * `blog-store` 服务，BlogService 只依赖这个稳定接口。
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

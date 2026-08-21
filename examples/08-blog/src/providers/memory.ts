import type { Blog } from '../service/blog.ts'
import { BlogStore } from '../service/blog-store.ts'

/**
 * 内存存储:进程退出即丢失,适合测试和演示。
 * 作为插件直接 `root.plugin(MemoryBlogStore)` 注册。
 */
export class MemoryBlogStore extends BlogStore {
  private blogs = new Map<string, Blog>()

  async list(): Promise<Blog[]> {
    return [...this.blogs.values()].map(blog => ({ ...blog }))
  }

  async get(title: string): Promise<Blog | undefined> {
    const blog = this.blogs.get(title)
    return blog && { ...blog }
  }

  async save(blog: Blog): Promise<void> {
    this.blogs.set(blog.title, { ...blog })
  }

  async remove(title: string): Promise<boolean> {
    return this.blogs.delete(title)
  }
}

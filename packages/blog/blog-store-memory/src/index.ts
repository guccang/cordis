import { BlogStore, type StoredBlog } from '@cordisjs/example-blog'

/** 内存存储：进程退出即丢失，适合测试、演示和临时工作区。 */
export class MemoryBlogStore extends BlogStore {
  private blogs = new Map<string, StoredBlog>()

  async list(): Promise<StoredBlog[]> {
    return [...this.blogs.values()].map(clone)
  }

  async get(title: string): Promise<StoredBlog | undefined> {
    const blog = this.blogs.get(title)
    return blog && clone(blog)
  }

  async save(blog: StoredBlog): Promise<void> {
    this.blogs.set(blog.title, clone(blog))
  }

  async remove(title: string): Promise<boolean> {
    return this.blogs.delete(title)
  }
}

export default MemoryBlogStore

/** 深拷贝可变的 tags，避免消费者绕过 BlogService 修改内存中的持久状态。 */
function clone(blog: StoredBlog): StoredBlog {
  return { ...blog, tags: [...blog.tags] }
}

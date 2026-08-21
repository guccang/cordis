/** 博客存储能力定义。 */
export * from './service/blog-store.ts'

/** 博客领域服务与公开数据类型。 */
export * from './service/blog.ts'

/** 内存存储提供者，适合测试和演示。 */
export { MemoryBlogStore } from './providers/memory.ts'

/** 文件系统存储提供者及其配置。 */
export {
  FsBlogStore,
  type Config as FsBlogStoreConfig,
} from './providers/filesystem.ts'

/** Web UI consumer 插件。 */
export * as webUi from './consumers/web-ui.ts'

/** AI 摘要 consumer 插件。 */
export * as aiSummary from './consumers/ai-summary.ts'

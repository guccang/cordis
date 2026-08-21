import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from 'cordis'
import { BlogService, FsBlogStore, webUi } from './src/index.ts'

/**
 * 独立启动脚本:在浏览器里体验 08 的博客 Web UI。
 *
 * 与 index.ts(演示完即销毁)不同,这个脚本会一直运行:
 * - 博客持久化到本目录下的 data/blogs/ 文件夹(每篇一个 .md 文件);
 * - 默认监听 http://127.0.0.1:3000,可用 PORT 环境变量覆盖;
 * - 设置了 DEEPSEEK_API_KEY 时,自动挂载 AI 摘要插件
 *   (摘要内容会打印到终端);
 * - Ctrl+C 优雅退出:先销毁根 fiber,再结束进程。
 *
 * 运行:
 *
 *   node --import tsx examples/08-blog/start.ts
 */
const root = new Context()

root.plugin(BlogService)
root.plugin(FsBlogStore, {
  dir: join(dirname(fileURLToPath(import.meta.url)), 'data', 'blogs'),
})
root.plugin(webUi, { port: Number(process.env.PORT) || 3000 })

if (process.env.DEEPSEEK_API_KEY) {
  const llmUrl = new URL('../07-llm-deepseek/llm.ts', import.meta.url).href
  const deepseekUrl = new URL('../07-llm-deepseek/deepseek.ts', import.meta.url).href
  const [{ LlmRuntime }, deepseek] = await Promise.all([
    import(llmUrl),
    import(deepseekUrl),
  ])
  const { aiSummary } = await import('./src/index.ts')
  root.plugin(LlmRuntime)
  root.plugin(deepseek)
  root.plugin(aiSummary)
  root.on('blog/summarized', (title, summary) => {
    console.log(`[AI 摘要] ${title}: ${summary}`)
  })
  console.log('已启用 AI 摘要(DeepSeek)')
}

root.on('blog/web-ready', (url) => {
  console.log(`博客 Web UI 已启动,在浏览器打开:${url}`)
  console.log('按 Ctrl+C 停止')
})

process.on('SIGINT', async () => {
  await root.fiber.dispose()
  process.exit(0)
})

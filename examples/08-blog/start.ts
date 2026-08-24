// HMR 的本地化资源使用 .yml。由启动入口主动注册加载器，调用者只需
// `--import tsx`，不必再记住额外的 `--import @cordisjs/unyaml` 参数。
import '@cordisjs/unyaml'
import { Context } from 'cordis'
import Loader from '../../packages/loader/src/index.ts'
import type {} from '../../packages/hmr/src/index.ts'

/**
 * 独立启动脚本:在浏览器里体验 08 的博客 Web UI。
 *
 * 与 index.ts(演示完即销毁)不同,这个脚本会一直运行:
 * - `cordis.yml` 组合 BlogService、文件存储和 Web UI;
 * - 保存配置文件后只重启配置发生变化的插件;
 * - 保存 `packages/blog/` 中的插件源码后执行 HMR,不重启 Node 进程;
 * - 博客持久化到 data/blogs/(每篇一个 .md 文件),数据变更不会触发 HMR;
 * - 设置 BLOG_ADMIN_PASSWORD 后启用管理员登录,访客只能读取公开内容;
 * - Web UI 支持标签/分页/Markdown 预览/分享/媒体上传和 JSON API;
 * - Ctrl+C 优雅退出:先销毁根 fiber,再结束进程。
 *
 * 运行:
 *
 *   node --expose-internals --import tsx examples/08-blog/start.ts
 */
const root = new Context()

root.on('blog/web-ready', (url) => {
  console.log(`博客 Web UI 已启动，在浏览器打开：${url}`)
  console.log('按 Ctrl+C 停止')
})

root.on('hmr/reload', (reloads) => {
  const files = [...reloads.values()].map(item => item.filename)
  console.log(`源码热更新完成：${files.join(', ')}`)
})

root.on('hmr/change', (url) => {
  console.log(`检测到未被插件引用的文件变化：${url}`)
})

// Loader 负责插件配置树，Include 读取 cordis.yml，HMR 则监听该配置文件。
// baseUrl 使用 start.ts 的 URL，因此无论从哪个工作目录启动都能找到配置。
const loaderFiber = await root.plugin(Loader, { baseUrl: import.meta.url })
if (!root.loader.internal) {
  throw new Error('HMR 需要 Node 内部模块接口：请使用 --expose-internals 运行 start.ts')
}
await root.loader.create({
  name: '../../packages/include/src/index.ts',
  config: { path: './cordis.yml', enableLogs: true },
})

// 配置条目并行创建，HMR 还需要等待 timer 注入完成，因此不能在
// loader.create() 返回的同一时刻假定服务已经可见。
const hmrDeadline = Date.now() + 5000
while (!root.hmr && Date.now() < hmrDeadline) {
  await new Promise(resolve => setTimeout(resolve, 50))
}
if (!root.hmr) {
  throw new Error('HMR 插件加载失败：请检查 cordis.yml 与上方加载日志')
}

// API key 仍然只来自环境变量，不写入可提交的 cordis.yml。AI consumer
// 作为可选外围能力接入；缺少密钥时博客主流程完全不受影响。
if (process.env.DEEPSEEK_API_KEY) {
  const llmUrl = new URL('../07-llm-deepseek/llm.ts', import.meta.url).href
  const deepseekUrl = new URL('../07-llm-deepseek/deepseek.ts', import.meta.url).href
  const [{ LlmRuntime }, deepseek] = await Promise.all([
    import(llmUrl),
    import(deepseekUrl),
  ])
  const aiSummary = await import('@cordisjs/example-blog-ai-summary')
  root.plugin(LlmRuntime)
  root.plugin(deepseek)
  root.plugin(aiSummary)
  root.on('blog/summarized', (title, summary) => {
    console.log(`[AI 摘要] ${title}: ${summary}`)
  })
  console.log('已启用 AI 摘要（DeepSeek）')
}

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await loaderFiber.dispose()
  await root.fiber.dispose()
  process.exit(0)
}

process.once('SIGINT', () => void stop())
process.once('SIGTERM', () => void stop())

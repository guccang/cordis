import { Context } from 'cordis'
import type {} from '@cordisjs/example-blog'

/** AI consumer 使用的最小 LLM 能力，避免博客领域依赖案例 07 的实现类型。 */
interface LlmClient {
  chat(options: {
    provider: string
    model: string
    maxTokens?: number
    messages: Array<{ role: 'user'; content: string }>
  }): Promise<{ content: string }>
}

declare module 'cordis' {
  interface Events {
    /** AI 摘要完成后触发。由 blog-ai-summary 插件定义,核心服务无感知。 */
    'blog/summarized'(title: string, summary: string): void
  }
}

export const name = 'blog-ai-summary'
export const inject = ['blog', 'llm']

/**
 * AI 摘要插件:订阅 `blog/created`,调用 07 案例的 llm 服务
 * 为新博客生成一句话摘要,完成后发出 `blog/summarized`。
 *
 * 这正是 go_blog hook 系统的设计意图:AI 能力通过事件订阅接入,
 * 博客核心与 HTTP 层都不需要反向依赖 AI 模块。摘要失败只记录日志,
 * 不影响博客主流程。
 */
export function apply(ctx: Context) {
  ctx.on('blog/created', (meta) => {
    void summarize(ctx, meta.title).catch((error) => {
      ctx.logger.warn('blog-ai-summary: 摘要生成失败')
      ctx.logger.warn(error)
    })
  })
}

async function summarize(ctx: Context, title: string) {
  const blog = await ctx.blog.read(title)
  if (!blog) return
  const llm = (ctx as Context & { llm: LlmClient }).llm
  const result = await llm.chat({
    provider: 'deepseek',
    model: 'deepseek-chat',
    maxTokens: 64,
    messages: [{
      role: 'user',
      content: `用一句话概括下面这篇博客的内容:\n\n${blog.content}`,
    }],
  })
  ctx.emit('blog/summarized', title, result.content.trim())
}

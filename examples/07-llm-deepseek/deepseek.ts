import { Context } from 'cordis'
import { GenerateOptions, LlmAdapter, LlmError, StreamChunk } from './llm.ts'
import {success} from '../shared.ts'

/**
 * DeepSeek 适配器插件的配置。
 *
 * 注意:API key 不在配置里,而是每次请求时从环境变量解析。
 * 这样密钥轮换不需要重启,缺少密钥也只影响调用本身,
 * 不影响插件加载(对齐 deepseek-harness 的“请求时发现 MISSING_CREDENTIAL”)。
 */
export interface Config {
  /** 存放 API key 的环境变量名,默认 `DEEPSEEK_API_KEY`。 */
  apiKeyEnv?: string
  /** API 端点,默认官方地址;兼容网关可以指向自己的地址。 */
  baseURL?: string
}

export const name = 'llm-deepseek'
export const inject = ['llm']

const PUBLIC_BASE_URL = 'https://api.deepseek.com'

/** 按 HTTP 状态码映射稳定的错误 code。 */
function codeOf(status: number): string {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  return 'PROVIDER_ERROR'
}

/**
 * DeepSeek 直连适配器:零依赖,只用全局 fetch + SSE 逐行解析,
 * 把 OpenAI 兼容协议翻译成统一的 StreamChunk 序列。
 */
export class DeepSeekAdapter extends LlmAdapter {
  constructor(private config: Required<Config>) {
    super()
    success('DeepSeekAdapter constructor')
  }

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    success('DeepSeekAdapter stream')
    // 密钥按请求解析:缺失时在请求边界报错,而不是插件加载时报错。
    const apiKey = process.env[this.config.apiKeyEnv]?.trim()
    if (!apiKey) {
      success('DeepSeekAdapter stream apiKey not find')
      throw new LlmError(
        `未找到 API key,请设置环境变量 ${this.config.apiKeyEnv}`,
        'MISSING_CREDENTIAL',
      )
    }

    success('DeepSeekAdapter stream fetch')
    const response = await fetch(`${this.config.baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: options.model,
        messages: options.messages,
        temperature: options.temperature,
        max_tokens: options.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: options.signal,
    })
    if (!response.ok || !response.body) {
      throw new LlmError(`DeepSeek API 返回 HTTP ${response.status}`, codeOf(response.status), response.status)
    }

    // SSE 协议:每个事件一行 `data: <json>`,以 `data: [DONE]` 结束。
    // 一个 TCP 分片可能包含多行或半行,所以用 buffer 按行切分。
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index: number
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') {
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          const event = JSON.parse(data)
          const text: string | undefined = event.choices?.[0]?.delta?.content
          if (text) yield { type: 'text-delta', text }
          if (event.usage) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: event.usage.prompt_tokens,
                outputTokens: event.usage.completion_tokens,
              },
            }
          }
        }
      }
      // 连接正常结束但没有收到 [DONE](部分兼容网关的行为),按成功收尾。
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      // 消费者提前中断(例如 signal abort)时释放底层连接。
      await reader.cancel().catch(() => {})
    }
  }
}

/**
 * 插件入口:把 DeepSeek 适配器注册到 `deepseek` 路由。
 * `inject = ['llm']` 保证 llm 服务就绪后本插件才启动。
 */
export function apply(ctx: Context, config: Config = {}) {
  success('deepseek apply')
  const adapter = new DeepSeekAdapter({
    apiKeyEnv: config.apiKeyEnv ?? 'DEEPSEEK_API_KEY',
    baseURL: config.baseURL ?? PUBLIC_BASE_URL,
  })
  ctx.llm.registerAdapter(['deepseek'], adapter)
}

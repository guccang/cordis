import { Context, Service } from 'cordis'
import { success } from '../shared.ts'

/**
 * 统一的聊天消息。本案例只保留 text 一种内容,真实产品中可以扩展
 * 图片、工具调用等块(参考 deepseek-harness 的 ContentBlockMap)。
 */
export interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** 一次完整的模型请求。`provider` 选择路由,其余字段直接透传给适配器。 */
export interface GenerateOptions {
  provider: string
  model: string
  messages: Message[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

/** 一次调用的 token 用量,由适配器在流末尾上报。 */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

/**
 * 可序列化的失败事实。适配器抛出的一切异常都会在 LlmRuntime 边界
 * 被归一化成这个结构,调用方用 `code` 判断错误类别,而不是解析 message。
 *
 * 约定的 code:
 * - `MISSING_CREDENTIAL` 缺少 API key(请求时才发现,不影响插件加载)。
 * - `AUTH` / `RATE_LIMIT` 供应商返回的鉴权或限流错误。
 * - `NO_ADAPTER` 路由没有注册任何适配器。
 * - `PROVIDER_ERROR` 其他供应商或网络错误。
 */
export interface LlmFailure {
  message: string
  code: string
  status?: number
}

/**
 * 适配器与中间件之间流转的流式协议。
 *
 * 错误不重抛:一次失败的调用以 `finish` + `error` 终止 chunk 结束,
 * 因此中间件可以统一观察成功和失败两种结局。
 */
export type StreamChunk =
  | { type: 'text-delta'; text: string }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: { kind: 'stop' } | { kind: 'error'; failure: LlmFailure } }

/** 带机器可读 code 的 LLM 错误,供适配器抛出、chat() 重新抛出。 */
export class LlmError extends Error {
  constructor(
    message: string,
    public code: string,
    public status?: number,
  ) {
    super(message)
    this.name = 'LlmError'
  }
}

/** 把任意异常归一化为 LlmFailure。 */
export function normalizeFailure(error: unknown): LlmFailure {
  if (error instanceof LlmError) {
    return { message: error.message, code: error.code, status: error.status }
  }
  return { message: String(error), code: 'PROVIDER_ERROR' }
}

/**
 * 供应商适配器。每个供应商(DeepSeek、OpenAI……)实现一个适配器,
 * 只需要实现 `stream()` 一个方法,然后由插件注册到 LlmRuntime。
 */
export abstract class LlmAdapter {
  /**
   * 发起一次流式调用。实现必须:
   * - 文本增量以 `text-delta` 逐个产出;
   * - 结束时产出一次 `finish`;抛出的异常由 LlmRuntime 兜底归一化。
   */
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}

declare module 'cordis' {
  interface Context {
    llm: LlmRuntime
  }

  interface Events {
    /**
     * 每一次模型调用都会经过的 waterfall 中间件链。
     *
     * 监听者调用 `next()` 进入真实适配器,也可以自己产出 chunk 短路
     * (例如缓存命中时完全不触达网络)。
     */
    'llm/stream'(this: LlmRuntime, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>

    /** 路由表发生变化(适配器注册或随 fiber 注销)时的纯通知事件。 */
    'llm/adapters-updated'(): void
  }
}

/** chat() 的聚合结果。 */
export interface ChatResult {
  content: string
  usage?: TokenUsage
}

/**
 * LLM 核心服务:适配器注册表 + 唯一的流式调用入口。
 *
 * 核心服务不认识任何供应商;适配器由各自的插件通过
 * `registerAdapter()` 注册,并随插件 fiber 的销毁自动摘除。
 */
export class LlmRuntime extends Service {
  private adapters = new Map<string, LlmAdapter>()

  constructor(ctx: Context) {
    super(ctx, 'llm')
    success('LLMRuntime constructor')
  }

  /**
   * 把适配器注册到一组 provider 路由上。
   *
   * 注册是一个 effect:宿主插件被 dispose(热更新、功能下线)时,
   * 路由自动摘除并再次发出 `llm/adapters-updated`,不需要手工清理。
   *
   * @returns 提前注销这组路由的 disposer。
   */
  registerAdapter(providers: string[], adapter: LlmAdapter): () => void {
    success('LLMRuntime registerAdapter')
    for (const provider of providers) {
      if (this.adapters.has(provider)) {
        throw new LlmError(`provider "${provider}" 已被其他适配器注册`, 'DUPLICATE_ADAPTER')
      }
    }
    return this.ctx.effect(() => {
      success('LLMRuntime ctx.effect')
      for (const provider of providers) this.adapters.set(provider, adapter)
      this.ctx.emit('llm/adapters-updated')
      return () => {
        success('LLMRuntime ctx.effect return dispose')
        for (const provider of providers) this.adapters.delete(provider)
        this.ctx.emit('llm/adapters-updated')
      }
    }, 'llm.registerAdapter()')
  }

  /** 当前已注册的 provider 路由。 */
  listProviders(): string[] {
    success('LLMRuntime listProviders')
    return [...this.adapters.keys()]
  }

  /**
   * 流式调用入口。所有请求都经过 `llm/stream` waterfall,
   * 因此日志、计费、缓存、重试等能力都以中间件形式外挂。
   */
  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    success('LLMRuntime stream')
    return this.ctx.waterfall(this, 'llm/stream', options, () => this.adapterStream(options))
  }

  /**
   * 适配器边界:路由缺失和适配器异常都在这里变成终止 chunk,
   * 保证中间件看到的永远是合法的 chunk 序列。
   */
  private async *adapterStream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    success('LLMRuntime adapterStream')
    const adapter = this.adapters.get(options.provider)
    if (!adapter) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { message: `provider "${options.provider}" 没有注册适配器`, code: 'NO_ADAPTER' },
        },
      }
      return
    }
    try {
      yield* adapter.stream(options)
    } catch (error) {
      yield { type: 'finish', reason: { kind: 'error', failure: normalizeFailure(error) } }
    }
  }

  /**
   * 非流式便捷方法:收集整条流,聚合成完整文本。
   * 失败结局被重新抛出为带 code 的 LlmError,方便调用方 catch。
   */
  async chat(options: GenerateOptions): Promise<ChatResult> {
    success('LLMRuntime chat')
    let content = ''
    let usage: TokenUsage | undefined
    for await (const chunk of this.stream(options)) {
      switch (chunk.type) {
        case 'text-delta':
          success('LLMRuntime chat text-delta')
          content += chunk.text
          break
        case 'usage':
          success('LLMRuntime chat usage')
          usage = chunk.usage
          break
        case 'finish':
          success('LLMRuntime chat finish '+chunk.reason.kind)
          if (chunk.reason.kind === 'error') {
            const { message, code, status } = chunk.reason.failure
            throw new LlmError(message, code, status)
          }
      }
    }
    return { content, usage }
  }
}

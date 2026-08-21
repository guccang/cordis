import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { section, sleep, success } from '../shared.ts'
import { LlmRuntime } from './llm.ts'
import * as deepseek from './deepseek.ts'

/**
 * 实例用途:用最小代码把 DeepSeek 接入 Cordis 服务体系。
 *
 * 学习目标:
 * - LLM 核心服务是“适配器注册表”,不认识任何供应商;
 * - 适配器随插件 fiber 注册和注销,业务代码只面向统一协议;
 * - `llm/stream` waterfall 是唯一的拦截点:日志、缓存、重试都是中间件;
 * - 错误是可序列化的数据(终止 chunk),密钥在请求时才发现缺失。
 *
 * 运行方式:
 * - 无密钥:全流程可运行,真实调用部分自动跳过;
 * - 有密钥:`$env:DEEPSEEK_API_KEY="sk-..."` 后会追加一次真实流式调用。
 */
async function main() {
  section('07 - LLM 服务:DeepSeek 最小接入')

  const root = new Context()

  // 第 1 幕:消费者声明依赖,等待 llm 服务就绪(同案例 03 的语义)。
  let consumerReady = false
  const consumer = root.inject(['llm'], () => {
    consumerReady = true
  })
  await sleep()
  assert.equal(consumerReady, false)

  root.plugin(LlmRuntime)
  await consumer
  assert.equal(consumerReady, true)
  success('消费者在 llm 服务就绪后才启动')

  // 第 2 幕:DeepSeek 插件把适配器注册到路由表,并发出拓扑通知。
  let topologyChanges = 0
  root.on('llm/adapters-updated', () => topologyChanges++)
  success("root.on llm/adapters-updated")

  root.plugin(deepseek)
  await sleep()
  assert.deepEqual(root.llm.listProviders(), ['deepseek'])
  assert.equal(topologyChanges, 1)
  success('适配器随插件注册,llm/adapters-updated 通知路由变化')

  // 第 3 幕:waterfall 中间件。
  let observedCalls = 0
  // 中间件一(先注册先执行):观察每次调用,并注入 system prompt。
  success("root.on llm/stream system prompt")
  root.on('llm/stream', (options, next) => {
    observedCalls++
    options.messages = [
      { role: 'system', content: '回答尽量简短。' },
      ...options.messages,
    ]
    return next()
  })
  // 中间件二:缓存式短路——命中时自己产出 chunk,完全不触达适配器。
  // 它还验证了中间件一的改写结果:链上后执行者能看到注入的 system 消息。
  success("root.on llm/stream cache message")
  root.on('llm/stream', async function* (options, next) {
    if (options.messages.at(-1)?.content === 'ping') {
      assert.equal(options.messages[0].role, 'system')
      yield { type: 'text-delta', text: 'pong' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* next()
  })

  success("root.on llm/stream call chat")
  const cached = await root.llm.chat({
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'ping' }],
  })
  assert.equal(cached.content, 'pong')
  assert.equal(observedCalls, 1)
  success('waterfall 中间件:注入 system prompt,缓存命中时短路真实调用')

  // 第 4 幕:错误即数据。缺少密钥时,失败在请求边界以 code 呈现,
  // 不影响插件加载,也不会抛出无法分类的异常。
  if (!process.env.DEEPSEEK_API_KEY) {
    const error = await root.llm.chat({
      provider: 'deepseek',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: '你好' }],
    }).catch((error: unknown) => error)
    assert(error instanceof Error)
    assert.equal((error as { code?: string }).code, 'MISSING_CREDENTIAL')
    success('无密钥时调用以 MISSING_CREDENTIAL 失败(设置 DEEPSEEK_API_KEY 可运行真实调用)')
  } else {
    // 第 5 幕:真实流式调用。逐 chunk 打印,验证协议序列完整。
    let chunks = 0
    let content = ''
    let finished = false
    let outputTokens = 0
    for await (const chunk of root.llm.stream({
      provider: 'deepseek',
      model: 'deepseek-chat',
      maxTokens: 128,
      messages: [{ role: 'user', content: '用一句话介绍 Cordis。' }],
    })) {
      switch (chunk.type) {
        case 'text-delta':
          chunks++
          content += chunk.text
          process.stdout.write(chunk.text)
          break
        case 'usage':
          outputTokens = chunk.usage.outputTokens
          break
        case 'finish':
          assert.equal(chunk.reason.kind, 'stop')
          finished = true
      }
    }
    process.stdout.write('\n')
    assert(finished)
    assert(chunks > 0 && content.length > 0)
    assert(outputTokens > 0)
    success('真实 DeepSeek 流式调用完成,收到文本、usage 与终止 chunk')
  }

  await root.fiber.dispose()
  success('根 fiber 销毁,适配器路由随之自动注销')
}

await main()

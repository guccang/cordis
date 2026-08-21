# 07 - LLM 服务:DeepSeek 最小接入

## 问题

应用要接入大模型 API。如果每个业务模块各自管理密钥、拼接 HTTP 请求、
解析流式响应,那么更换供应商、加缓存、加计费都要改动所有调用点;
密钥缺失这类配置问题也往往在进程启动很久、第一次调用时才暴露成
难以分类的异常。

## 方案

用 Cordis 把 LLM 调用拆成三层,每层只依赖机制,不依赖供应商:

1. **核心服务是注册表**(`llm.ts` 的 `LlmRuntime`)。它只定义统一的
   流式协议 `StreamChunk` 和路由表,不认识任何供应商。业务代码通过
   `ctx.inject(['llm'], ...)` 等待服务就绪,只面向协议编程。
2. **供应商是插件**(`deepseek.ts`)。适配器实现 `stream()` 一个方法,
   插件通过 `ctx.llm.registerAdapter()` 注册路由;插件被 dispose
   (热更新、功能下线)时路由随 fiber 自动摘除,并发出
   `llm/adapters-updated` 通知。密钥不在配置里,而是每次请求时从
   环境变量解析——轮换密钥不需要重启,缺失时在请求边界报
   `MISSING_CREDENTIAL`,不影响插件加载。
3. **横切能力是中间件**。所有调用经过 `llm/stream` waterfall:
   监听者调用 `next()` 进入真实适配器,或自己产出 chunk 短路
   (缓存命中时不触达网络)。日志、计费、重试、降级都以同样方式外挂,
   核心服务不需要为它们预留任何钩子。

错误处理遵循“错误即数据”:适配器抛出的异常在 runtime 边界被归一化为
`{ kind: 'error', failure }` 终止 chunk,`failure.code`
(`AUTH` / `RATE_LIMIT` / `NO_ADAPTER` / `MISSING_CREDENTIAL`……)
是稳定的机器可读分类,重试策略、告警规则都可以挂在 code 上。

这套结构是 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)
`packages/llm` 的最小教学版;生产级实现还包含模型目录、按请求解析的
配置分层、原子路由替换等,需要时可以在同一骨架上生长。

## 案例

`index.ts` 分五幕,每幕一个断言目标:

1. 消费者 `ctx.inject(['llm'])` 在服务就绪前保持等待(呼应案例 03)。
2. DeepSeek 插件注册 `deepseek` 路由,`llm/adapters-updated` 触发一次。
3. 两个 waterfall 中间件:一个注入 system prompt,一个在命中 `ping`
   时短路返回 `pong`——后者断言看到了前者注入的消息,证明链式改写生效。
4. 无密钥环境下,调用以 `MISSING_CREDENTIAL` 失败,错误可分类、可断言。
5. 设置 `DEEPSEEK_API_KEY` 后,执行一次真实流式调用,逐 chunk 打印,
   并验证收到文本、usage 和终止 chunk。

```powershell
# 无密钥:前四幕全部通过,真实调用自动跳过
node --import tsx examples/07-llm-deepseek/index.ts

# 有密钥:追加第五幕真实流式调用
$env:DEEPSEEK_API_KEY="sk-..."
node --import tsx examples/07-llm-deepseek/index.ts
```

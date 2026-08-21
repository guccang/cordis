/**
 * 实例用途：按学习顺序依次运行全部示例。
 *
 * 每个示例模块都在顶层调用自己的 `main()`。这里使用动态 import，
 * 可以保证前一个示例完整清理 Context 后，才开始运行下一个示例。
 */
const examples = [
  './01-plugin-lifecycle/index.ts',
  './02-event-modes/index.ts',
  './03-service-injection/index.ts',
  './04-context-isolation/index.ts',
  './05-managed-timers/index.ts',
  './06-config-and-hmr/index.ts',
  './07-llm-deepseek/index.ts',
  './08-blog/index.ts',
]

for (const example of examples) {
  // URL 基于当前文件计算，因此命令可以从仓库根目录安全执行。
  await import(new URL(example, import.meta.url).href)
}

console.log('\n全部 8 个学习案例运行成功。')

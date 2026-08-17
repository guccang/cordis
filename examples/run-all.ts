const examples = [
  './01-plugin-lifecycle/index.ts',
  './02-event-modes/index.ts',
  './03-service-injection/index.ts',
  './04-context-isolation/index.ts',
  './05-managed-timers/index.ts',
  './06-config-and-hmr/index.ts',
]

for (const example of examples) {
  await import(new URL(example, import.meta.url).href)
}

console.log('\n全部 6 个学习案例运行成功。')

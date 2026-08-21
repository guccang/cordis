/**
 * `run-all.ts` 使用的兼容入口。
 *
 * 可执行验收场景放在 tests/，根目录只保留应用组合入口，
 * 与 deepseek-harness 的 examples 目录职责一致。
 */
export {}

await import('./tests/scenario.ts')
await import('./tests/config-reload.ts')

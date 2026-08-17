/**
 * 打印案例标题，让一次运行多个案例时的终端输出保持清晰。
 *
 * @param title 案例编号和名称。
 */
export function section(title: string) {
  console.log(`\n[学习案例] ${title}`)
}

/**
 * 输出已经通过的学习目标。
 *
 * 该函数不负责判断结果；调用它之前应先使用 `assert` 完成验证。
 *
 * @param message 已验证成功的行为说明。
 */
export function success(message: string) {
  console.log(`  ✓ ${message}`)
}

/**
 * 等待指定毫秒数，主要用于让 Fiber 状态切换、文件监听或真实定时器完成。
 *
 * @param ms 等待时间，默认为 0，即把后续代码放到下一轮事件循环。
 */
export function sleep(ms = 0) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/**
 * 反复检查条件，直到条件成立或超时。
 *
 * HMR 和文件监听是异步过程，不能假设写完文件后新模块会立即生效。
 * 使用轮询条件比写死一个很长的 `sleep()` 更快，也更稳定。
 *
 * @param predicate 每次轮询调用的同步条件函数；真值表示等待结束。
 * @param timeout 最大等待时间，超过后抛出异常。
 * @param interval 两次检查之间的间隔。
 */
export async function waitFor(
  predicate: () => unknown,
  timeout = 8000,
  interval = 50,
) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start >= timeout) {
      throw new Error(`waitFor timed out after ${timeout}ms`)
    }
    await sleep(interval)
  }
}

export function section(title: string) {
  console.log(`\n[学习案例] ${title}`)
}

export function success(message: string) {
  console.log(`  ✓ ${message}`)
}

export function sleep(ms = 0) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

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

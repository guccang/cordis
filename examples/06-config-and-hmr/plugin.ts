import { Context } from 'cordis'

/**
 * 实例用途：供 HMR 案例反复加载的最小业务插件。
 *
 * `value` 会被案例脚本改写为 v2/v3，用来证明模块确实重新导入；
 * `config.label` 则用来证明 HMR 后仍然保留 Loader 传入的配置。
 */
export interface Config {
  /** 由 YAML 提供，并可被 Include patch 覆盖。 */
  label: string
}

/** 当前模块版本标记；HMR 案例通过改写此字面量模拟源码更新。 */
export let value = 'v1'

/**
 * Cordis 函数式插件入口。
 *
 * @param ctx Loader 为本配置条目创建的 Context。
 * @param config 合并 YAML 与 Include patch 后得到的最终配置。
 *
 * `learning/hmr-value` 返回“源码版本:配置标签”，可以同时观察代码与配置。
 * effect disposer 发出事件，用于证明旧插件在成功 HMR 时已被正确销毁。
 */
export function apply(ctx: Context, config: Config) {
  ctx.on('learning/hmr-value', () => `${value}:${config.label}`)
  ctx.effect(() => () => {
    ctx.root.emit('learning/hmr-disposed')
  })
}

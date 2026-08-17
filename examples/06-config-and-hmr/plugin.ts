import { Context } from 'cordis'

export interface Config {
  label: string
}

export let value = 'v1'

export function apply(ctx: Context, config: Config) {
  ctx.on('learning/hmr-value', () => `${value}:${config.label}`)
  ctx.effect(() => () => {
    ctx.root.emit('learning/hmr-disposed')
  })
}

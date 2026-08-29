# Cordis 开发指南

## 环境准备

| 项 | 要求 | 依据 |
| --- | --- | --- |
| Node.js | ≥ 22，建议 24/26（与 CI 矩阵一致） | `packages/create/package.json`、`.github/workflows/build.yml` |
| 包管理器 | Yarn 4（`corepack enable`） | `package.json`（`packageManager`）、CI 流程 |
| 安装命令 | `yarn --no-immutable`（`yarn.lock` 被 `.gitignore` 忽略，不能用 immutable 模式） | `.gitignore`、`.github/workflows/build.yml` |

## 常用命令

`package.json` 的 scripts 与 yakumo 插件（`yakumo.yml`）：

| 命令 | 作用 |
| --- | --- |
| `yarn lint` | ESLint 校验（带缓存） |
| `yarn build` | `yakumo esbuild`（转译到各包 `lib/`）+ `yakumo tsc`（仅产出 `.d.ts`） |
| `yarn build core` | 只构建 `cordis` 核心包（CI 先构建它，再全量构建） |
| `yarn test` | `yakumo vitest --import tsx` 运行单测 |
| `yarn test:text` | 单测并输出文本覆盖率 |
| `yarn test:json` | 单测并输出 JSON 覆盖率（CI 使用） |
| `yarn test:html` | 单测并输出 HTML 覆盖率 |

构建产物说明：`tsconfig.base.json` 设置 `emitDeclarationOnly: true`、`composite: true`，因此转译交给 esbuild，`tsc` 仅做类型检查与声明生成。`packages/core` 是其余包的依赖，构建顺序上需先构建 core（对应 CI 的「Build (1)」→「Build (2)」）。

## 发布流程

CI（`.github/workflows/build.yml`）在 `push` 到 `main` 分支时执行「Publish」步骤：设置 npm registry 与 provenance 后运行 `yarn yakumo publish`，把各包按版本发布到 npm。发布依赖 GitHub Actions 的 OIDC `id-token: write` 权限做无密钥鉴权；lint / build / test（Node 24 与 26 矩阵）三个 job 并行运行，其中 build 先 `yarn build core` 再全量 `yarn build`。日常开发不直接接触发布，版本号由各包 `package.json` 维护。

## 测试

- 测试框架为 Vitest，`vitest.config.ts` 配置 `pool: 'forks'` 与 `execArgv: ['--expose-internals', '--import', 'tsx', '--import', '@cordisjs/unyaml']`；
- `@cordisjs/unyaml` 用于在测试中直接 import YAML 资源（见 `packages/hmr/src/locales/*.yml`）；
- 测试文件集中在 `packages/*/tests/*.spec.ts`，核心包覆盖 `plugin`、`service`、`fiber`、`events`、`reflect`、`decorator`、`dispose`、`isolate`、`associate`、`shadow`、`invoke`、`logger` 等主题（`packages/core/tests/`）。

## 调试

- **运行 TypeScript 源码**：仓库内直接使用 `tsx`（如 `node --import tsx ...`），`package.json` 的 `yakumo` 脚本即通过 `--import tsx` 加载。
- **访问 Node 内部 API**：`@cordisjs/plugin-loader` 与 `@cordisjs/plugin-hmr` 依赖 Node 内部的 ESM `ModuleLoader`，必须启用 `--expose-internals`（或用 `node-addon-require-builtin` 兜底，见 `packages/loader/src/internal.ts`）；HMR 构造函数在缺少内部加载器时会直接抛错（`packages/hmr/src/index.ts`）。
- **日志**：`ctx.logger` 使用 `LoggerService` + `ConsoleExporter`（`packages/logger-console/src/index.ts`）；HMR 对 esbuild 构建错误用 `@babel/code-frame` 渲染带行号的码框（`packages/hmr/src/error.ts`）。

## 常见风险

1. **Node 内部 API 版本差异**：`ModuleLoader` 在 Node 22/23（v1）与 24+（v2）接口不同（`resolve` 参数顺序、`loadCache.delete` 语义），代码按版本分支处理（`packages/loader/src/internal.ts`、`packages/hmr/src/index.ts`）。升级 Node 时需回归 loader 与 hmr 测试。
2. **HMR 缓存清理不彻底**：局部重载需同时清空 ESM `loadCache` 与 CJS `require.cache`，且 Node 24 的 `loadCache.delete` 只是把类型槽位置空，代码改用 `Map.prototype.delete` 确保彻底移除（`packages/hmr/src/index.ts` 的注释与实现）。
3. **异步配置校验不支持**：`Fiber.resolveConfig` 中若 Schema 校验返回 `then` 会抛 `TypeError('Async config validation is not supported')`（`packages/core/src/fiber.ts`）。
4. **effect 生命周期约束**：`ctx.effect`/`ctx.on`/`ctx.plugin` 只能在 active 上下文调用，卸载后调用会抛 `INACTIVE_EFFECT`（`packages/core/src/fiber.ts`、`packages/core/tests/plugin.spec.ts`）。
5. **锁文件不入库**：`yarn.lock` 被忽略，依赖版本由 `package.json` 的 semver 范围决定，因此 CI 与本地都用 `--no-immutable` 安装，可能出现本地与 CI 解析到不同版本的情况。
6. **`external/*` workspace 缺失**：`package.json` 声明了该 workspace 但仓库内无此目录（被 `.gitignore` 忽略），涉及 `loader.builtins` 与 `cordis:` 协议的用法**待确认**。
7. **平台差异**：CI 运行在 `ubuntu-latest`，而本仓库开发环境可能为 Windows；`loader`/`hmr` 依赖的 Node 内部路径与文件 URL 处理（`pathToFileURL`/`fileURLToPath`）在两平台需保持一致。

## 文档导航

- 项目目标、技术栈与目录职责：[overview.md](./overview.md)
- 模块边界与核心数据结构：[architecture.md](./architecture.md)
- 关键运行时流程与链路：[flows.md](./flows.md)

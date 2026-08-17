# Cordis 项目概览

## 项目目标

Cordis 是一个**元框架（Meta-Framework）**，用于构建现代 JavaScript/TypeScript 应用。官方自述将其定位为 *A Meta-Framework of Spatiotemporal Composability*（时空可组合性的元框架）：它不直接提供 HTTP、数据库等业务能力，而是提供一套**上下文（Context）驱动的插件组合、依赖注入与生命周期管理**机制，供上层框架在其上编排插件与服务。

依据：

- 仓库根 `README.md` 仅有一行引用，实际内容在 `packages/core/README.md`；
- `packages/core/package.json` 的 `"description": "Meta-Framework for Modern Applications"`，版本 `4.0.0-rc.8`。

> `packages/core/README.md` 明确标注 *Cordis is under active development. The API is not yet stable and may change without notice*，即当前 API 仍可能变化。

## 技术栈

| 维度 | 选型 | 依据 |
| --- | --- | --- |
| 语言 | TypeScript（`strict`、ESM、`target es2024`、`moduleResolution bundler`） | `tsconfig.base.json` |
| 运行时 | Node.js ≥ 22（`create-cordis` 声明 `node >=22`；CI 使用 24/26） | `packages/create/package.json`、`.github/workflows/build.yml` |
| 包管理 | Yarn 4.14.1（`nodeLinker: node-modules`） | `package.json`、`.yarnrc.yml` |
| 构建 | yakumo 编排 esbuild（转译）+ tsc（仅产出声明文件） | `package.json`、`yakumo.yml` |
| 测试 | Vitest（`forks` 进程池，`--expose-internals` + `tsx` + `unyaml`） | `vitest.config.ts` |
| 代码校验 | ESLint（`@cordisjs/eslint-config`） | `package.json` |
| 配置 Schema | Standard Schema（`@standard-schema/spec`）+ Schemastery | `packages/core/package.json`、`packages/hmr/src/index.ts` |
| 共享工具库 | cosmokit（`Dict`/`Time`/`deepEqual` 等跨包工具） | 各包 `package.json` 的 `dependencies` |

## 目录职责

仓库是 Yarn workspace 单仓（monorepo），`package.json` 声明了 `packages/*` 与 `external/*` 两个 workspace。

| 目录 | 包名 | 职责 | 关键文件 |
| --- | --- | --- | --- |
| `packages/core` | `cordis` | 核心框架：Context、Fiber、Service、事件、日志、反射/注册表 | `src/*.ts`、`bin.js` |
| `packages/loader` | `@cordisjs/plugin-loader` | 插件加载器：解析配置入口、动态导入、服务隔离（isolate） | `src/index.ts`、`src/config/*` |
| `packages/include` | `@cordisjs/plugin-include` | 从 YAML/JSON/JS 配置文件加载一组插件并回写配置 | `src/index.ts` |
| `packages/group` | `@cordisjs/plugin-group` | 将配置数组视为一组插件（Group） | `src/index.ts` |
| `packages/hmr` | `@cordisjs/plugin-hmr` | 模块热替换：监听文件变化并局部/整体重载插件 | `src/index.ts`、`src/error.ts` |
| `packages/timer` | `@cordisjs/plugin-timer` | 定时器服务（timeout/interval/throttle/debounce） | `src/index.ts` |
| `packages/logger-console` | `@cordisjs/plugin-logger-console` | 控制台日志导出器（Node / 浏览器双实现） | `src/index.ts`、`src/browser.ts`、`src/shared.ts` |
| `packages/create` | `create-cordis` | 脚手架 CLI（纯 CLI，不依赖 `cordis`）：下载模板、生成应用 | `src/index.ts`、`src/bin.ts` |
| `packages/utils` | `@cordisjs/utils`（private） | 内部工具（`List<T>`） | `src/index.ts` |

`external/*` workspace 在 `package.json` 中声明，但仓库内不存在 `external/` 目录（`/external` 已被 `.gitignore` 忽略）。它与 `loader.builtins`、`cordis:` 导入协议（见 `packages/loader/src/config/tree.ts` 的 `import()`）相关，具体用途**待确认**。

## 主要入口

1. **核心库入口**：`packages/core/src/index.ts` 汇总导出 `context`、`events`、`fiber`、`logger`、`registry`、`service`、`utils` 各模块。
2. **命令行启动**：`packages/core/bin.js` 创建 `Context`，加载 `Loader` 插件并读取 `./cordis.yml`（通过 `@cordisjs/plugin-include`），是无自定义入口的最小可运行示例。
3. **脚手架入口**：`packages/create/src/bin.ts` 调用 `scaffold()`，从 npm 下载 `@cordisjs/boilerplate` 模板并生成项目。

## 文档导航

- 模块边界与核心数据结构：[architecture.md](./architecture.md)
- 关键运行时流程与链路：[flows.md](./flows.md)
- 本地开发、构建、测试与风险：[development.md](./development.md)

# 08 - 可实际使用的 Markdown 博客

本案例以 `E:\githubdesktop\go_blog\cmd\blog-agent` 当前启用的博客路由为
功能参考，继续采用 DeepSeek Harness 的 `packages/<domain>/<package>` 目录，
没有重新引入 `service/providers/consumers` 文件夹。

## 1. 问题

旧版 08 已经能演示 Cordis 的 CRUD、服务注入和 HMR，但距离实际博客还有
明显缺口：所有访客都能修改内容，Markdown 只按纯文本显示，没有标签、分页、
访问权限、分享、媒体和稳定统计。用户能看懂 Cordis 接口，却无法直接把案例用作
个人博客或内部知识库。

go blog-agent 的博客主链路实际解决了这些问题：

- Markdown 编写、渲染和实时预览；
- 管理员登录，公开、私有和密码保护文章；
- 标签、全文搜索、最近修改排序和分页；
- 临时分享链接、访问与修改次数；
- 图片和小文件上传；
- 原文件名媒体预览、截图粘贴交互试验；
- 大文章分块读取和 JSON 查询接口；
- 内容变更 Hook，供 AI、统计和审计等外围能力订阅。

目标、锻炼、读书、商品研究和游戏是 go blog-agent 的独立数字生活模块，不属于
“博客实现主要功能”，因此没有塞进本案例。

## 2. 方案

```text
packages/blog/
├── blog/                       # 领域模型、权限、标签、查询、统计和 Hook
├── blog-store-filesystem/      # Markdown 文件持久化
├── blog-store-memory/          # 测试/临时存储
├── blog-web-ui/                # 登录、页面、API、分享、预览和媒体
└── blog-ai-summary/            # 可选 DeepSeek 摘要订阅者
```

依赖方向保持单向：

```text
filesystem / memory ──提供 blog-store──► blog
                                             │ 提供 blog
                                             ├──► web-ui
                                             └──► ai-summary
```

### 博客数据

每篇博客仍然是 `data/blogs/<标题>.md`，正文可以用任何文本工具读取和备份。
权限、标签、创建时间、访问次数等元数据放在文件第一行的 Markdown HTML 注释中：

```markdown
<!-- cordis-blog-meta:<base64url-json> -->
# 正文标题

正文内容……
```

Markdown 渲染器不会显示该注释。旧版没有元数据行的 `.md` 会按公开文章读取，
不需要迁移脚本；第一次编辑后自动写成新格式。保存采用同目录临时文件加 rename，
不会把半截正文暴露给读者。

超过 256 KiB 的非密码、非日记文章会自动进入与 go_blog 一致的只读大文档模式：
首屏 HTML 不嵌入整篇正文，而是通过 `/api/blog/content` 每次读取最多 128 KiB，
读者点击“加载更多”继续追加内容，避免超长 Markdown 阻塞页面渲染。

### 权限

| 类型 | 访客 | 已登录管理员 |
|---|---|---|
| `public` | 可阅读 | 可阅读、编辑、删除和分享 |
| `private` | 不显示，也不能通过地址读取 | 可管理 |
| `protected` | 输入文章密码后可阅读 | 可直接管理 |

文章密码只保存 scrypt 摘要，不进入事件、列表、JSON API 或日志。“日记”可使用
`private/protected` 加 `日记` 标签表达。这个学习案例没有照搬 go blog-agent 的
AES 内容加密格式，因此 protected 表示访问保护，而不是磁盘正文加密。

### 登录安全

`cordis.yml` 只保存环境变量名，不保存密码：

```yaml
auth:
  username: admin
  passwordEnv: BLOG_ADMIN_PASSWORD
```

没有设置密码时，仅允许绑定 `127.0.0.1/localhost/::1`，并进入本机免登录学习
模式；如果监听非本机地址却没有密码，插件会拒绝启动。登录 Cookie 使用
`HttpOnly + SameSite=Strict`，浏览器写操作还会检查 Origin。

### Markdown 与媒体

阅读页支持标题、段落、列表、引用、代码块、粗体、斜体、链接和图片。原始 HTML
会先转义，链接拒绝 `javascript:` 等危险协议。编辑器输入时调用 `/preview`
获得同一渲染结果。

媒体接口允许 PNG/JPEG/GIF/WebP/AVIF、TXT/Markdown/HTML/CSV/JSON/XML/YAML、PDF 和 ZIP，
默认单文件上限 10 MiB。服务端依据 MIME 白名单生成随机文件名，不使用上传者
提供的路径。随机名负责避免覆盖，旁车元数据保留用户看到的原文件名和 MIME；
文本附件进入独立预览页，HTML 原文件按附件下载，避免在博客登录域直接执行脚本。
管理员预览 HTML 时由 `/media/render/<id>` 在独立 CSP sandbox 中渲染，附件脚本
无法读取博客页面或登录态。

`/image-paste-demo` 是不落盘的浏览器交互试验：可以把截图粘贴或拖入编辑区，
观察 Markdown 引用插入、状态反馈和预览效果，再决定是否在正式文章中上传。

### 页面与 go_blog 兼容路径

| 路径 | 用途 |
|---|---|
| `/main` | 个人知识入口与最近文章 |
| `/link` | 管理档案、搜索、标签和分页 |
| `/public` | 只显示公开文章的阅读室 |
| `/search?match=` | 独立全文检索页与正文摘要结果 |
| `/tag?tag=`、`/tag/<标签>` | go_blog 风格的标签文章索引 |
| `/list`、`/tags` | 全部文章和全部标签的统一索引页 |
| `/get?blogname=` | go_blog 风格的文章阅读地址 |
| `/get?blogname=&diary_pwd=` | 密码文章验证及错误反馈页 |
| `/editor` | Markdown 双栏写作工作台 |
| `/image-paste-demo` | 截图粘贴与拖入的无持久化试验页 |
| `/media/<id>/view`、`/media/view/<id>` | 新旧两种媒体预览地址 |
| `/media/render/<id>` | 在隔离沙箱中渲染 HTML 附件 |
| `/index` | go_blog 风格的登录入口 |

`/main` 复用 go_blog 的六列行动签、两列近期阅读、“更多”菜单和每日一言布局；
六个入口全部连接本案例已有的写作、档案、公开阅读、标签、搜索和图片粘贴功能，
不会展示未实现的目标、锻炼或产品库入口。近期阅读直接使用文章正文生成安全摘要。

本案例只复刻 go_blog 的博客边界。`/register` 的多账号注册没有搬入，因为当前
配置明确采用单管理员；旧 `/statics?filename=` 可读取任意服务器文件，也没有保留，
统一改走带 MIME 白名单和随机 ID 的 `/media`。剪贴板、PI、目标、锻炼、读书、
商品、工具、配置和账号管理属于参考工程中的其他模块，不伪装成博客能力。

### 主要 API

| 方法与路径 | 用途 |
|---|---|
| `GET /api/blogs?q=&tag=&limit=&offset=` | 分页全文搜索和标签过滤 |
| `GET /api/blog/<title>?password=` | 按权限读取文章 |
| `GET /api/content?title=&offset=&size=` | 最大 256 KiB 的大文章分块读取 |
| `POST /preview` | 安全 Markdown 实时预览 |
| `POST /media?filename=` | 登录后上传媒体 |
| `GET /media/<id>` | 读取媒体 |
| `POST /api/media/upload` | 兼容 go_blog 的 multipart 文件上传 |
| `GET /api/blogs/page` | 兼容主页增量加载的摘要结构 |
| `GET /api/blogs/fts?q=` | 兼容本地全文检索结果结构 |
| `GET /api/blog/content?blogname=` | 兼容 snake_case 的大文章分块结构 |
| `POST /save`、`/modify`、`/delete` | 兼容 go_blog 的表单写接口 |
| `POST /api/createshare`、`GET /getshare` | 兼容公开/临时分享工作流 |

未登录 API 只返回 public 内容；登录 Cookie 下可以查询全部内容。

## 3. 案例

### 启动本机博客

```powershell
corepack yarn example:blog
```

终端会输出实际访问地址。提交配置默认使用 3000 端口，端口被修改后以启动日志
为准。无需密码即可在 `127.0.0.1` 体验全部功能。

### 启用管理员登录

```powershell
$env:BLOG_ADMIN_PASSWORD = '请换成自己的长密码'
corepack yarn example:blog
```

访客首页只显示公开文章；点击“管理员登录”，使用 `admin` 和环境变量中的密码后，
即可新建、编辑、删除、上传媒体和生成分享链接。

### 管理知识库

一个可以直接应用的组合：

- 产品说明设为 `public`，外部人员可阅读；
- 会议记录设为 `private`，只允许管理员查看；
- 临时交付文档设为 `protected`，把文章密码发给协作方；
- 使用 `项目名、版本号、负责人` 等标签分类；
- 对私有文章生成 7 天分享链接，过期后自动失效；
- Markdown 文件直接进入 Git 或普通文件备份流程。

### 配置和源码热更新

保存 `cordis.yml` 可以在线修改端口、分页数量、媒体目录、分享天数或禁用 Web
插件。保存 `packages/blog/` 下源码会替换对应插件包。`data/` 已排除在 HMR 外，
写博客和上传图片不会触发代码热更新。

### AI 摘要

设置 `DEEPSEEK_API_KEY` 后，新增文章会触发 `blog-ai-summary`。摘要通过
`blog/summarized` 事件输出；失败只记录日志，不回滚文章创建。AI 密钥不会写入
YAML 或 Markdown 文件。

### 验收

```powershell
# 仅运行 08-blog；清空变量可避免真实 AI 调用
$env:DEEPSEEK_API_KEY = $null
node --expose-internals --import tsx --import @cordisjs/unyaml examples/08-blog/index.ts

# 全部案例与静态检查
corepack yarn examples
corepack yarn examples:check
corepack yarn lint
```

`tests/scenario.ts` 通过真实 HTTP 请求验收登录隔离、三种访问级别、标签和分页、
Markdown/XSS 边界、限时分享、原生与兼容媒体上传、大文章 API、go_blog 路径兼容、
存储向后兼容和并发写保护。
`tests/config-reload.ts` 验收同一 Node 进程内切换存储目录、下线/恢复 Web UI 和
释放旧端口。

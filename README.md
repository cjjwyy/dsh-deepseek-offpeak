# 谷时守护 · dsh-deepseek-offpeak

一个适配 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）的本地插件：在输入区底部放一个小按钮，持续判断 DeepSeek API 的峰时 / 谷时计价；开启后，峰时新发起的 DeepSeek 模型请求会先暂存，到了谷时自动、按原顺序继续。

按钮沿用 DSH 自己的主题变量、字体和底部状态栏尺寸，不另起一套视觉风格。

| 浅色 · 已开启（谷时） | 深色 · 已开启（谷时） |
| --- | --- |
| ![浅色界面中的谷时守护按钮](docs/screenshots/desktop-light-on.png) | ![深色界面中的谷时守护按钮](docs/screenshots/desktop-dark-on.png) |

深色底栏细节：月亮的绿色只用于提示谷时状态，文字在字号、字重、行高、灰度与悬停反馈上与两侧的 DSH 原生统计项一致。

![深色底栏中的谷时守护与原生统计项对照](docs/screenshots/footer-dark-closeup.png)

窄屏只保留月亮和名称，把空间让给 DSH 原有的统计项；完整状态仍提供给读屏器：

<img alt="390px 窄屏中的谷时守护按钮" src="docs/screenshots/mobile-dark-on.png" width="390" />

## 行为

- **默认关闭**，不会在安装后直接拦截请求。点击按钮开启，选择通过 DSH 的 `configEditor` 写入当前 profile，重启后保留。
- 开启后每 5 秒向本机插件端点取一次最新判断；等待期间每秒刷新，并在边界时刻附近提前取状态。
- **峰时**：只暂存*尚未开始*的 DeepSeek 请求；没有请求时显示「峰时 · 自动暂停」，有请求时显示「峰时 · 等待 N」。
- **谷时**：新请求直接通过；暂存的请求按入队顺序自动继续。
- **关闭守护**：立即放行所有暂存请求，不丢任务，不要求重新发送。
- 鼠标悬停可看到北京时间、当前时段、下一次切换和等待数量；同步或保存失败时，按钮图标、可见文字和读屏状态会提示中断，并在后续轮询中自动重试。

### 安全停靠边界

这里按“安全停靠”实现：许可只在一次模型流的第一次 `next()` 前检查。一旦请求已经开始，返回的文本、工具调用、正在执行的工具以及后续流式分片都不会因跨入峰时而被中断；工具结束后若还要再次调用 DeepSeek 模型，这一次新的模型调用会按峰时规则暂存。

关闭守护、卸载或重载插件时，插件会放行已暂存请求，避免任务永久悬挂。

## 峰时规则

以 DeepSeek 官方 [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) 公布的峰时计价规则为准（核对于 2026-12-24）：

| 条件 | 判定 |
| --- | --- |
| 周一至周五，北京时间 09:00–12:00 | 峰时（上午） |
| 周一至周五，北京时间 14:00–18:00 | 峰时（下午） |
| 其它工作日时段 | 谷时 |
| 周六、周日全天 | 谷时（含调休上班的周末） |
| 中国法定节假日放假日期全天 | 谷时 |

时间窗口是左闭右开：09:00:00 起算峰时，12:00:00 起放行；14:00:00 起算峰时，18:00:00 起放行。判断基于绝对时间戳换算到 `Asia/Shanghai`，与电脑本机时区设置无关；计时器在 30 秒粒度上重查，因此系统睡眠唤醒或手动校时后也会重新判断。

内置的法定节假日日历覆盖 **2026、2027 年**。超出覆盖范围时，工作日 / 周末窗口仍照常生效，悬停提示会明确告知日历已过保；插件不会悄悄联网拉取未经审阅的日历。如官方调整规则，请更新 [`lib/schedule.js`](lib/schedule.js) 顶部的窗口、节假日范围和版本标注，并重新安装到 profile。

### 哪些调用会被暂存

后端在全局 `llm/stream` waterfall 边界判断，因此覆盖已注册的适配器、不同 agent preset 及第三方中介路由。运行时该钩子提供的是 `provider` 与 `model` 标识，插件对两者做大小写不敏感的 `deepseek` 子串匹配，例如：

- `deepseek` / `deepseek-chat`、`deepseek-reasoner`
- `opencode-go` / `deepseek-v4.1-flash`
- `openrouter` / `deepseek/deepseek-r1`
- `sensenova` / `deepseek-flash`

`qwen`、`gpt`、`claude`、`gemini` 等其它模型不经过闸门。若第三方通过完全不含 `deepseek` 的自定义别名转发 DeepSeek 模型，或一个名为 `deepseek-*` 的中介实际提供其它模型，仅凭字符串无法区分；此时需让模型标识如实反映后端，或调整 [`isDeepSeekRoute`](lib/schedule.js)。

## 安装

环境要求：DSH `0.3.0-rc.5`（本次实测版本）及同系列版本；Node.js 20 及以上。

在 PowerShell 中执行（本地路径按你的实际位置替换）：

```powershell
dsh plugin --profile desktop add "file:E:/code/dsh-plugins/dsh-deepseek-offpeak"
```

随后刷新 DSH 桌面页面或重启 DSH。打开或进入任意一个已有会话，底部输入框下方的状态栏会多出「谷时守护」月亮按钮。DSH 的空会话欢迎页本身不渲染 `conversation.composer.dock` 槽位，因此按钮随官方槽位只在会话页出现。

卸载：

```powershell
dsh plugin --profile desktop remove dsh-deepseek-offpeak
```

修改源码后，DSH 的 `file:` 依赖是安装时拷贝进 profile 的；重新执行上面的 `remove` 与 `add` 可让桌面加载最新源码。

## 界面状态

| 状态 | 外观 / 可访问文本 |
| --- | --- |
| 初始读取 | 灰色月亮与「谷时守护」，按钮稍降透明度并禁用，防止状态未明时误操作 |
| 已关闭 | 低干扰灰色月亮，`aria-pressed="false"` |
| 已开启 · 谷时 | 与官方统计项一致的灰色文字 + 绿色月亮，显示「· 谷时」；周末或节假日会在悬停提示和读屏文本说明 |
| 已开启 · 峰时无等待 | 琥珀色月亮，显示「· 峰时 · 自动暂停」 |
| 已开启 · 峰时有等待 | 琥珀色月亮缓慢呼吸 + 每秒更新的等待数「· 峰时 · 等待 N」 |
| 正在保存 | `aria-busy="true"`、按钮禁用并降低透明度；成功后用服务端最新快照更新 |
| 状态同步 / 保存失败 | 月亮与可见详情变为错误色，显示「· 同步中断」或「· 读取失败」，读屏状态说明会自动重试 |

支持 DSH 的浅色、深色主题。排版直接对齐 DSH 底栏的官方统计项：继承界面字体与字重，使用官方次级字号变量、行高变量、三级文字色、6px 图标间距、1px 8px 内边距与 14px 图标；悬停时使用官方交互底色并提升到二级文字色，键盘聚焦保留可见焦点环，`prefers-reduced-motion: reduce` 下关闭等待呼吸动画。

## 工作方式

```text
浏览器按钮（client.js）
   │  GET /state · POST /toggle（同源、无缓存、带会话认证）
   ▼
DSH Host profile（index.js）
   ├─ configEditor ←→ profile 持久化配置：enabled
   ├─ schedule.js：北京时间 + 官方窗口 + 法定节假日 → phase / nextTransition
   └─ llm/stream waterfall
          ├─ 新 DeepSeek 请求 ─→ OffpeakGate 排队 ─→ 谷时 / 关闭 / 卸载时放行 ─→ next()
          └─ 非 DeepSeek 或已开始 ─────────────────────────────────────────→ 原有流
```

| 文件 | 职责 |
| --- | --- |
| [`client.js`](client.js) | DSH 客户端模块：`conversation.composer.dock` 槽位按钮、主题样式、轮询、读屏状态；无构建步骤 |
| [`index.js`](index.js) | Host 插件入口：注册 `llm/stream`、两个本机路由，连接配置与闸门生命周期 |
| [`lib/schedule.js`](lib/schedule.js) | 纯函数排程：窗口、周末、节假日、下一转换点、DeepSeek 路由识别 |
| [`lib/gate.js`](lib/gate.js) | 并发闸门：FIFO 等待、AbortSignal、定时复核、关闭 / 卸载放行、计数 |
| [`lib/plugin.js`](lib/plugin.js) | 通过 `configEditor` 读写 `enabled`；校验并处理状态 / 切换请求 |
| [`lib/http.js`](lib/http.js) | 回环地址与同源校验、小体积 JSON 请求体限制、禁止缓存的 JSON 响应 |
| [`cordis.patch.yml`](cordis.patch.yml) | bundle 插入项与默认 `config.enabled: false` |
| [`test/`](test) | Node 内置测试运行器：排程、边界、并发、取消、持久化回滚、路由校验与插件接线 |

安全边界：两个 HTTP 路由都要求 DSH 本机认证，并在处理器里再次检查回环远端地址、回环 `Host`、非跨站 `Origin` / `Sec-Fetch-Site`；状态接口只返回相对时间与计数，不返回 profile 路径、令牌或凭据。插件不读取或保存任何 DeepSeek API Key，也不修改模型选择或发送模型请求。

## 开发与验证

```powershell
npm install
npm test
npm pack --dry-run
```

测试不访问外网、不发起真实模型调用：使用注入时钟逐毫秒推进高峰边界，验证到点前后是否放行、FIFO、多个等待者、取消清理、关闭与卸载；HTTP 测试使用内存请求 / 响应流验证认证外围的同源与输入校验。

界面验收在安装了本插件的隔离 DSH Web profile 中，用 Playwright 对真实页面操作并截图：浅色 1440×1000、深色 1440×1000、深色 390×844；实测按钮出现于官方底栏、点击后配置写入并变为已开启、再次点击可关闭。截图中还包含由 Playwright 对真实底栏裁切的深色细节图，用于同屏对照原生统计项；截图位于 [`docs/screenshots/`](docs/screenshots)。

### 已验证与未覆盖

- 已实测：真实 DSH 0.3.0-rc.5 中插件加载、底栏布局、浅 / 深主题、窄屏显示、按钮点击切换与配置持久化。
- 已由确定性时钟测试验证：峰时排队、到点恢复、午餐间隔、周末、节假日、跨任务流不中断，以及关闭 / 卸载时放行。
- 未做：在当前会话里等到真实的上午 / 下午切换点观察一次完整线上模型往返，或对公网第三方网关逐一核对。峰时计数 UI 的形态由同一套轮询状态渲染逻辑覆盖，截图只展示本次真实可到达的谷时已开启状态。需要端到端演练时，可在非工作时段临时把测试副本的 `schedule.js` 窗口改到当前分钟，但不要把这种修改当作发布版规则。

## 许可

[MIT](LICENSE)

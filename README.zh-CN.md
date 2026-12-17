# OpenCode Conductor

[English](README.md) · **简体中文**

让 OpenCode 在简单问题上直接回答，在复杂工作中先规划、再分工，最后检查结果。**不绑定模型、供应商或预设**，可以直接使用原生 OpenCode V2 的 Build，也兼容 Slim 的 Orchestrator。

一个服务端插件，自动加载[独立的编排提示词](prompts/orchestrator_append.md)，并在运行时按需提醒。没有额外 npm 依赖，不要求安装 Slim、任务面板或单独配置模型。

## 让 AI 安装

将下面这句话发给有终端权限的 AI：

> 请读取 https://raw.githubusercontent.com/fusijie/opencode-conductor/main/README.zh-CN.md ，按照「AI 自动安装协议」为当前用户安装 OpenCode Conductor，验证加载状态并告诉我如何卸载。不要改我的模型和权限。

如果 AI 已在此仓库中，直接说「按 README 为我安装并验证 OpenCode Conductor」即可。安装范围是**当前用户的所有项目**，不是当前目录。只在你信任的仓库上执行。

### AI 自动安装协议

仅在用户明确要求安装时执行。阅读、总结、审查本仓库本身不表示授权。正常路径无需询问模型名称、API Key 或预设，也无需用户手动复制文件。

1. **确定来源。** 本文安装源为 [fusijie/opencode-conductor](https://github.com/fusijie/opencode-conductor)。若用户要求的是别的仓库，先确认，不要替换来源。若用户指定了提交，在包地址末尾附加 `#` 和完整提交哈希。
2. **检查环境。** 运行 `opencode --version`、`opencode plugin add --help` 和 `opencode plugin list`。需要支持 Git 包和 `session.hook('context')` 的 OpenCode V2（测试版本 2.5.1）。检查是否已有同名本地插件或其他来源的 Conductor。相同来源已安装则跳到验证；不同来源、无法确认来源或有本地修改时不要覆盖。没有 OpenCode、权限不足或网络不可用时说明阻碍，不使用 `sudo`，不绕过授权。
3. **安装。** 使用 OpenCode 自带的 Git 包安装器。以下命令会把该插件加入用户全局配置，不需要发布到 npm。不要手动重写 JSON、安装其他插件、打印凭据或运行远程 shell 脚本。

   ```sh
   opencode plugin add "github:fusijie/opencode-conductor"
   ```

4. **重载和验证。** 安装命令成功或提示已配置后运行：

   ```sh
   opencode reload
   opencode plugin list
   ```

   核对来源或插件 ID `opencode-conductor` 及加载错误。某些 V2 版本中纯钩子插件可能不出现在列表里。此时可用 `opencode plugin list --standalone --log-level debug --print-logs` 检查本地加载记录，仅筛选本插件的入口和错误，不展示完整日志。看到 `loading plugin` 只表示尝试加载；如果没有足够证据，报告「已配置，运行时待确认」。不要重复安装、自动切换来源或发起付费模型请求。
5. **交付。** 报告实际来源、安装范围、验证结果和对应卸载命令。插件可在后续模型请求中生效，建议用新会话测试。若安装或重载报错，保留用户已有配置并给出具体错误，不声称成功。

## 手动安装、更新和卸载

以下示例使用默认版本；要固定版本，可在包地址末尾附加 `#` 和完整提交哈希。

```sh
opencode plugin add "github:fusijie/opencode-conductor"
opencode reload
opencode plugin list
```

从默认版本更新（固定提交不会自动更新）：

```sh
opencode plugin update "github:fusijie/opencode-conductor"
opencode reload
```

卸载时使用与安装时**完全相同**的包地址，包括可能的提交哈希：

```sh
opencode plugin remove "github:fusijie/opencode-conductor"
opencode reload
```

### 本地安装（备选，二选一）

需要离线安装时，在已下载的源码目录运行以下命令。使用 Node.js 22.18+，无需 `npm install`。不要和 Git 包方式同时安装。

```sh
node setup.mjs install
node setup.mjs status
opencode reload
```

安装器在配置目录的 `plugins/opencode-conductor/` 下复制 `package.json`、`plugin/index.js` 和 `prompts/orchestrator_append.md`。`status` 只检查磁盘内容。脚本拒绝覆盖不同文件。升级前先在旧版源码目录执行 `node setup.mjs uninstall`（包括从 0.1.0 单文件版升级），再安装新版。卸载后运行 `opencode reload`。若输出 `kept`，用户修改已保留。

## 自定义编排规则

两种安装方式都自动加载 [prompts/orchestrator_append.md](prompts/orchestrator_append.md)，无需另外配置 Slim。它包含任务分级、委派时机、角色选择、并行、交付要求、偏差纠正、进度、验证、示例和结束条件。

要调整规则，复制这份 Markdown 到 `<配置目录>/opencode-conductor/orchestrator_append.md`，编辑后执行 `opencode reload`。默认路径：

```text
~/.config/opencode/opencode-conductor/orchestrator_append.md
```

配置目录依次选用 `$OPENCODE_CONFIG_DIR`、`$XDG_CONFIG_HOME/opencode`、`~/.config/opencode`。这是独立的用户覆盖文件，**不在 `plugins/` 下**，升级不覆盖它。它替换 Conductor 自带的规则，不替换主代理原有提示词。删除或清空后重载即恢复默认。不要在文件中放密钥：生效内容会发送给模型。

可用 `<!-- if tasks -->` 或 `<!-- if subagent -->` 到 `<!-- end -->` 包住仅在对应工具可用时注入的段落。加 `!`（例如 `<!-- if !tasks -->`）表示工具不可用时注入。不要嵌套条件。运行时软提醒独立于 Markdown，即使提示词文件不可读也不会阻断模型请求。

## 它如何工作

| 场景 | 给主代理的建议 |
| --- | --- |
| 解释函数、改一个标签 | 直接处理，不强制委派 |
| 多步骤开发或排查 | 有 `tasks` 时建清单，否则在对话里简短规划 |
| 跨模块审查 | 从当前 `subagent` 工具列出的代理中选人；独立工作可并行，依赖工作串行 |
| 连续 3 次探索 | 提醒评估委派；已经委派时提醒避免重复调查 |
| 两次编辑后的检查均失败 | 建议在下一次尝试前做独立复核 |
| 检查通过、清单仍有未完成项 | 提醒核对验收证据，不自动勾选完成 |

插件只作用于 `build` 和 `orchestrator`。不会给 `plan` 或常见子代理追加提示。两个工具都不可用时不介入。它不创建工具、不修改权限、不替模型执行操作，也不保证模型一定采纳建议。

每次请求只读取当前上下文的工具调用和结果，向本次系统提示追加指导，不改写用户消息或保存日志，不自行访问网络。每类提醒按最近一条可见用户消息去重；上下文压缩可能重置判断。命令匹配是启发式的，不解析任意 shell 脚本。提示词和实际委派可能增加 token 和耗时。

## 验证行为

在同一项目中新开两个 Build 或 Orchestrator 会话，分别问「解释这段函数，不改文件」和「分别审查前端状态与后端缓存，列出可复现问题和文件位置」。前者不应为了分工而分工，后者应优先拆分独立调查。以实际工具记录、证据和总耗时为准，而不是只看调用次数。

开发者可在源码目录运行 `node --test plugin.test.mjs setup.test.mjs`。测试使用合成消息和临时配置，不读取真实会话，不需要模型密钥。

参考：[OpenCode 插件管理](https://opencode.ai/docs/plugins) · [服务端上下文钩子](https://opencode.ai/docs/build/plugins/server)

# 本地验证记录

## DSH 0.4.0-rc.1：兼容性与选段侧问

发布版 0.1.3 在新宿主上能显示入口，但侧问因委派接口新增 childCtx 而无法发送，原生临时聊天因 Workspace 改为由默认环境提供主目录而无法开启。以下结果来自 0.2.0 发布前的修复版工作树和隔离 profile，使用合成消息及环回 SSE 模型。

- `npm run check && npm test`：345 项通过。另跑 `node scripts/smoke-isolated.mjs`，验证工作区 / 无工作区、并行侧问、8 次原生会话开关及配置重载后的清理。
- 从插件目录执行 `OUTLINE_DIR=../outline CHROME_BIN=chromium node scripts/smoke-on-demand-browser.mjs --selection`。通过插件管理器安装两个插件，拖选已完成的回复，点击原生工具条的[右栏查看](dsh-0.4.0-rc.1/web-selection.png)。[阅读、折叠和展开](dsh-0.4.0-rc.1/web-reading.png)未触发模型；明确发送后检查请求含选段、不含相邻消息，[同一侧栏显示最终回答](dsh-0.4.0-rc.1/web-reply.png)。关闭后检查本人会话与恢复记录消失。
- 同一 Web 脚本分别不加参数及加 `--supplement`、`--scroll`、`--retry`，验证[按需引用](dsh-0.4.0-rc.1/on-demand.png)、[补读](dsh-0.4.0-rc.1/supplement.png)、[流式滚动](dsh-0.4.0-rc.1/scroll.png)、[重试思考](dsh-0.4.0-rc.1/retry.png)和关闭清理。`--native-race`、`--native-late-resume`、`--native-draft` 验证[等待时防误发](dsh-0.4.0-rc.1/pending.png)、[回收时拒绝迟到激活](dsh-0.4.0-rc.1/late.png)、12 轮工作区往返后[原生收发](dsh-0.4.0-rc.1/web-native.png)及[退出](dsh-0.4.0-rc.1/web-closed.png)。
- Windows：核对 desktop profile 的两个插件运行文件。在隔离的 DSH_HOME、应用数据和 desktop profile 中安装相同构建，用 CDP 操作实际 Electron 窗口，完成[划词](dsh-0.4.0-rc.1/desktop-selection.png)、[右栏阅读](dsh-0.4.0-rc.1/desktop-reading.png)、[发送与回复](dsh-0.4.0-rc.1/desktop-reply.png)。另从新建会话进入原生临时聊天，实际发送并在同一会话确认[回复完成](dsh-0.4.0-rc.1/desktop-native.png)，[退出](dsh-0.4.0-rc.1/desktop-closed.png)后确认会话文件和两类恢复记录消失。未验证远程执行主机或外部模型。

## 退出清理：迟到的宿主激活

- 保留原 10 秒清理断言。在隔离的 DSH `0.2.2-rc.5` 上，旧代码完成临时消息收发后退出，在原 Agent 已 dispose/idle、JSONL 尚未删除时，用宿主 `sessionController.resolveAgent(id)` 模拟迟到的 Web 激活。该调用成功恢复同一 ID，四次 `nativeClose` 都因会话仍存活拒绝删除，JSONL 与恢复记录留在原处。这个时序可重复触发相同超时；历史那一次未记录服务端错误，无法追认唯一原因。
- `node scripts/smoke-on-demand-browser.mjs --native-late-resume`：修复后同一门闩下，`session/created` 明确拒绝复活，关闭返回 `burned: true`。核对会话文件、两类恢复记录消失，普通会话可以继续收发。[上：临时回复；下：退出后的普通回复](native-workspaces/late-resume.png)。`--native-race` 也记录受控 ID 的关闭请求、错误和回执；只有收到成功回执且磁盘证据清理才通过。
- WSL 的 `0.2.2-rc.5`、`0.2.3-alpha.2` 均通过 `--native-late-resume`、`--native-race`、`--native-draft` 和 `node scripts/smoke-isolated.mjs`；rc.5 另外 6 次隔离冷启动、12 次快速关闭通过。`npm run check` 与 342 项单测通过，包括写权忙时不删除、错误句柄不放行、普通 ID 不受影响及未物化日志可回收。

## 开启期间防误发、来源绑定和字面草稿

- 隔离 WSL Web `0.2.3-alpha.2` 与 `0.2.2-rc.5` 均通过 `node scripts/smoke-on-demand-browser.mjs --native-race`：在宿主回执前分别点击原生发送按钮、按回车，再编辑草稿。等待期间保持可编辑；就绪后没有自动发送，模型请求为零，普通会话 JSONL 中未出现合成提示文本。[等待状态与草稿](native-workspaces/pending-send.png)
- 两版均通过 `--native-draft`：连续往返 12 轮，第 5 轮重选等待宿主 `mainView` 提交；再将 `/btw` 开头的草稿跨区，逐字核对、显式发送并收到同会话完整回复，最后检查临时记录清理。画面比较验证最终虚线与模式标签，在菜单部分遮挡时继续检查可见区域。人工注入最终帧、菜单外区域的像素异常都被比较器检出。
- `npm run check` 和 340 项单测通过。新增失败后 A→B→A、同区来源切换与乱序回执、主视图投影不清晰时的过期回收、错误与取消阶段的发送手势覆盖。Windows `desktop` 安装包的两个入口及 `cordis.yml` 均已与工作树核对；桌面交互留待手测。
- 额外重复 `rc.5 --native-race` 时，一次运行退出后 10 秒仍有一条原生会话及恢复记录；该次发送拦截与草稿断言通过，清理断言失败。后续四次独立跟踪、同实例连续 30 次受控开启/退出及最终原脚本复验均通过；当时缺少关闭回执。后续已复现并修复一条产生相同超时的竞态，见本页「退出清理：迟到的宿主激活」。

## 连续换区与同工作区重选

- 修复前，隔离 Web `0.2.2-rc.5` 纯 A↔B 12 轮可以完成；在第 5 轮后通过工作区菜单重选 A，则复现自动退出：草稿仍在，输入框变回普通会话。单测还复现了切换途中主视图短暂为空时过早重新创建旧工作区会话的问题。
- 修复后，从 `btw/` 运行 `node scripts/smoke-on-demand-browser.mjs --native-draft`，在 `0.2.2-rc.5` 和 `0.2.3-alpha.2` 各完成 12 轮往返（每版 24 次跨区，另加第 5 轮同区重选）。逐次检查当前会话的临时标识和最新草稿；用户明确发送前模型调用为零，发送后在同一会话收到完整回复，退出后检查本次各临时会话文件和恢复记录清理。首轮往返的合成器画面抽样两版均通过。[第 5 轮重选与第 12 轮截图](native-workspaces/repeated-switch.png)
- `npm run check`、336 项单测通过。回归覆盖连续空主视图、无视觉过渡 API 时重选、旧导航被取消后重选，以及随后明确「新建会话」仍能退出。Windows `desktop` 已安装本轮本地包，入口文件与 checkout 逐字节核对一致；Windows 桌面交互留待手测。

## WSL：临时聊天切换工作区的瞬间画面

- `node scripts/smoke-on-demand-browser.mjs --native-draft` 从 Chromium 合成器采样实际画面。用修复草稿后的旧版在 DSH `0.2.2-rc.5` 复现：A→B、B→A 各有 3 帧丢失虚线边框或模式按钮。[中间帧对比：上为修复前，下为修复后](native-workspaces/steady-switch.png)。
- 最终实现通过鼠标选择工作区，`0.2.3-alpha.2` 一次往返、`0.2.2-rc.5` 两次往返；共取得 55 帧，输入框和模式按钮像素比较未见异常。各次均完成草稿修改、一次显式发送、同会话收到完整回复、退出后检查清理。
- `npm run check` 和 334 项单测通过。最终本地包已装入 Windows `desktop` profile，客户端、服务端入口与 `cordis.yml` 文件逐字节核对一致；Windows 桌面观感留待手测。

## WSL 双工作区草稿切换

- 在 `btw/` 运行 `node scripts/smoke-on-demand-browser.mjs --native-draft`：隔离 DSH `0.2.3-alpha.2`、Chromium 和环回 SSE 存根。临时目录注册 `qa-project`（A）和 `qa-project-b`（B），通过 hero 工作区菜单 A→B 保留草稿，B 编辑后 B→A 保留修改；切换及退出前模型请求为零。
- 重新打开临时聊天后显式发送，确认同一会话显示完整存根回复及 `Completed`；关闭后已发送草稿未回填，检查本次切换和发送会话的 session 文件及两类恢复记录已清理。过程截图已裁剪合成并去除元数据：[双工作区往返](native-workspaces/roundtrip.png)。
- 相同脚本测试修复前的 `0.1.2` 时，在首次 A→B 等待新临时会话显示草稿的断言失败。修复后，以新会话 ID、工作区名称和草稿同时匹配为准，不在 B 增加固定等待；`0.2.3-alpha.2` 和 `0.2.2-rc.5` 的 WSL Web 均通过往返、收发和清理。调试时曾看到一次临时状态消失；按上述条件复测时未重现。
- `npm run check` 和 `npm test`（333 项）通过。Windows `desktop` profile 已安装未发布的本地修复包，前后端入口与 `cordis.yml` 的 SHA-256 均与工作树一致；桌面交互留待手测。

## BTW 在 DSH 0.2.3-alpha.2 上的存储兼容

- 用模拟升级验证能力检查：更换 JSONL 包版本后，相同布局下仍可开启临时会话并恢复有完整归属记录的旧会话；变更布局时，在创建实际会话前拒绝，并保留待恢复文件。
- 本机 DSH Web 和 Chromium 使用环回测试模型。从输入框旁的「顺便问」和 `/btw` 分别进入，发送合成问题，收到含可展开引用的完整回复。关闭后核对本次会话文件和恢复记录均已清理。[侧问收发](dsh-0.2.3-alpha.2/side-question.png)
- `node scripts/smoke-on-demand-browser.mjs --native-draft` 验证普通草稿进出临时聊天、原生输入框发送、同一会话显示完整回复，以及退出后清理会话文件和两类恢复记录。`--supplement`、`--scroll` 和 `--retry` 也通过。[原生回复](dsh-0.2.3-alpha.2/native-reply.png) · [退出后](dsh-0.2.3-alpha.2/native-closed.png)
- `npm run check` 与 `npm test`（332 项）通过。DSH `0.2.3-alpha.2` 和 `0.2.2-rc.5` 都通过 `node scripts/smoke-isolated.mjs`，后者也复跑了原生临时聊天的浏览器测试。日常 Web profile 已成功启动，并解析到本地 BTW checkout。

## BTW：普通输入框和原生临时聊天之间保留草稿

- 仅接续纯文字。进入时读取当前普通会话的未发送草稿；退出时把临时输入框里的未发送内容带回。切换不发送，不覆盖目标会话已有且不同的草稿；附件、引用和正在提交的输入不迁移。
- DSH `0.2.2-rc.5` + Chromium + 环回模型：`node scripts/smoke-on-demand-browser.mjs --native-draft` 验证进入、编辑、退出，零模型调用；再次开启并明确发送后，同一临时会话收到回复，退出后已发送文字不回填。原按需引用浏览器回归、`npm run check`、333 项自动化测试及 `git diff --check` 通过。[退出后普通输入框保留草稿](verification/native-draft/returned.png)。
- 经用户确认，已热更新原 Windows DSH `0.2.2-rc.5` 窗口，未重启或另开实例。在单独的测试工作区验证：普通草稿进入临时聊天，在临时输入框编辑，退出后普通输入框保留逐字一致的内容；重新进入后明确发送一次，收到真实模型回复。再次退出后无可发送文字、发送按钮禁用，两个测试会话的 JSONL 和恢复记录均已清理。[Windows 草稿返回截图](verification/native-draft/windows-returned.png)。

## BTW 0.1.1：Windows 首发、真实收发和延迟加载

- DSH `0.2.2-rc.5` 原 Windows 桌面窗口，复现 `0.1.0` 临时聊天已创建但输入框仍处于工作区选择状态。定版包从 Windows CLI 安装后，无需重启：在原生输入框发送合成消息，现有真实模型返回 `BTW-E2E-OK-8F37`，界面显示完整回复且生成结束；退出后核对本次 JSONL 和两类恢复记录均移除。[仅含合成收发的截图](verification/windows/native-roundtrip-0.1.1.png)。
- 同一个 Windows 窗口使用带计数器的临时 QA 构建：初始及打开原生临时聊天均为 0 个 BTW 可选分包；首次打开「顺便问」，仅加载 controllers、geometry、messages、views 共 4 个分包。最终安装包不带计数器。设置分包仅在进入设置时加载，由自动化覆盖。
- `npm run check`、`npm test`（331 项）和 `git diff --check` 通过。WSL 隔离 DSH Web + Chromium 分别通过按需引用、补读、流式滚动、重试四种真实宿主回归；测试使用本地模型替身。日常 WSL Web profile 未改动。

## BTW：现有 Windows 桌面窗口恢复临时聊天

- Terra 核对到 Windows `desktop` profile 缺少 `dsh-btw`。打包当前 checkout，以 Windows `dsh.cmd plugin --profile desktop add <本地 .tgz>` 恢复，并验证安装文件与 checkout 一致；WSL Web 未改动。
- 在原有 DSH `0.2.2-rc.5` 窗口用新建空白会话验证两轮：打开后出现「结束临时聊天」和原生输入框，产生本次回收记录；退出后入口恢复，两类本次回收记录消失。原窗口未重启，未发送消息、未截图。排查步骤见 [Windows 桌面临时聊天](windows-desktop-temporary-chat.md)。

## BTW：流式思考平滑滚动

- 移除每次消息更新都直接跳到末尾的逻辑。参考 DSH Chat 的底部跟随：用内容与视口尺寸更新触发原生平滑滚动，动画期间不重复发起；用户上滚时释放跟随，滚回末尾时恢复。减少动态效果开启时使用直接定位。
- 327 项测试与 `--scroll`、`--retry`、`--supplement` 隔离 Chromium 端到端通过。`--scroll` 用真实鼠标滚轮确认上滚后的阅读位置稳定，并在回末尾后继续跟随。[上滚阅读截图](verification/on-demand/scroll-reading.png)。

## BTW：思考区跨停顿保持连续

- 流式活动的暂停只更新指示状态，不自动收起思考区。空的下一步快照使前一段真实思考继续可见，不进入正式推理字段；手动展开或收起保持有效。
- `npm run check`、327 项测试及 `git diff --check` 通过。隔离 DSH rc.5 Chromium `--retry` 验证流内 503 后同一已展开节点在空档仍显示原文，完成后旧思考可展开。`--supplement` 复验通过。[重试空档截图](verification/on-demand/retry-gap.png)。

## BTW：按需补读与思考重试

- 复核并运行 `npm run check`、`npm test`（326 项）及 `git diff --check`。回归覆盖来源与切点、工具调用上限、遮蔽未授权邻接候选、排除注入上下文/中断输出、保留并分离重试思考。
- 隔离 DSH rc.5 + Chromium + 环回 SSE 存根模型：`node scripts/smoke-on-demand-browser.mjs --supplement` 验证实际工具请求的相邻原文仅进入第二次模型请求，界面显示可展开的「补读」，其他会话内容不会传入。[补读参考截图](verification/on-demand/supplement.png)。
- `node scripts/smoke-on-demand-browser.mjs --retry` 用流内 503 触发 DSH 重试。最终回答后，真实浏览器中仍可展开初次思考，内容与最终回答分开。[思考重试参考截图](verification/on-demand/retry.png)。两项均使用合成数据；持续验收要求见 [AGENTS.md](../AGENTS.md)。

## BTW：按需引用当前对话

- `npm run check` 和 319 项测试通过。覆盖早于原 48k 快照的命中、固定切点、后续消息重新读取、工具/推理过滤、无命中、取消、读取失败保留草稿及 RPC 片段校验。
- `node scripts/smoke-on-demand-browser.mjs` 在隔离的 DSH `0.2.2-rc.5`、真实 Chromium 和本地 SSE 测试模型上通过。从「顺便问」选择模式并发送后，仅产生一次回答模型请求；只传匹配的原文，另一会话和无关内容均未进入请求；可展开「引用了 1 段」。截图 `/tmp/btw-on-demand-e2e.png`，日志 `/tmp/btw-on-demand-e2e-milestones.log`。测试仅用合成内容。

## BTW：入口与位置

- 每个已开启的顺便问入口下方用 DSH `SegmentedControl` 靠右展示三种位置。回归覆盖独立保存与折叠回显、兼容旧共用设置、三入口各自打开位置、共享已有聊天与草稿，以及主页临时聊天的独立开关。`npm run check` 和 316 项测试通过，WSL Web 预览更新后 HTTP 200；此改动尚未装入 Windows 桌面版。

## BTW：DSH rc.5 与原生输入框恢复

- 移除本地首发输入框，显式打开时恢复 DSH 原生 Session 和原生 composer；右上角区分会话原生状态位与空白页的后备入口。选区未就绪时仍等待宿主提交。
- WSL 的 CLI 和原 Web profile 均更新到 `0.2.2-rc.5`；原 Web 服务 HTTP 200，原生存储 gate 正常加载并拒绝未知会话 ID。在现有 WSL 实例的已有工作区实测 `nativeOpen` / `nativeClose`；仅测试会话被清理，工作区列表不变，未调用模型。310 项测试通过。Windows 默认桌面 profile 已安装当前本地包，桌面 UI 结果见下节。

## BTW：Windows 桌面 rc.5

- 在原应用和默认 profile 上验证了本地包安装与生效、输入框上方切到浮动小窗保留草稿、首次固定与解除固定、最小化恢复、侧栏原生全屏往返，以及关闭唯一 BTW 侧栏标签时收起右栏。
- 鼠标拖动左侧边缘后，浮窗宽度从 676 增至 796 物理像素，高度保持 1184。截图 `10-resize-before.png`、`11-resize-after.png` 和操作记录位于 `~/btw-windows-qa/`。
- 从全局入口选择已有工作区后成功进入原生临时聊天，点击右上角状态可退出。`12-native-composer-left.png` 可见灰色虚线、宿主白底、附件与权限控件；`13-native-status.png` 显示右上角状态。截图未核对边框精确宽度和输入框右侧控件。未调用模型。
- 「变更请求」与 BTW 同时打开时，分别实测 BTW 面板内关闭按钮与宿主标签行上的 `×`。两种方式都只关闭 BTW，「变更请求」保持为活动标签，右栏保持展开。对应截图分别为 `14-sidebar-two-tabs.png` / `15-sidebar-panel-close.png` 与 `18-native-x-before.png` / `19-native-x-after.png`。

## BTW：关闭最后一个侧栏标签

- 回归覆盖 BTW 面板关闭、DSH 标签关闭、仅余引导页、仍有文件标签，以及关页时同时打开其他标签。310 项自动化测试通过。

## BTW：临时聊天首发和语音提示

- 隔离 DSH Web + Chromium 验证临时模式入口及输入草稿均不调用 `nativeOpen`；首发注入失败后草稿保留，再点发送正常开启原生临时会话，并产生一条指向新临时 ID 的官方 prompt。原生 prompt 在探针中拦截，未调用真实模型。
- 自动化覆盖首次发送前不请求、失败后原地重试、未确认工作区不借用其他目录，以及语音插件未就绪时的原生 Modal 文案和设置动作。309 项测试通过。

## BTW：慢速工作区切换和新建回归

- 隔离 DSH Web + Chromium 将原生工作区切换的会话创建请求延迟 1.8 秒：旧版复现切换失败；修复后仍在目标工作区打开临时聊天，随后从该工作区「新建会话」可打开普通会话。
- 移除按导航超时猜测是否应退出的逻辑，改用 DSH 的 `mainView` 引用变化识别同一临时空白页被复用。306 项测试、语法检查及 `git diff --check` 通过。

## BTW：原生临时聊天切换工作区

- Chromium 复现并验证：从原生临时聊天的工作区菜单切换到另一工作区后，保持临时模式并打开目标工作区的新临时会话。客户端先等待选区归属发布，再判断是否退出；同工作区「新建会话」仍可回到普通会话。
- 回归测试覆盖先导航后补工作区投影、后台清理与同工作区新建。全量 306 项通过。

## BTW：原生临时聊天退出与新建会话

- 隔离 DSH Web + Chromium 复现：临时会话仍是空白时，DSH 的「New Session」会复用临时会话 ID，界面留在原页。修复后同一真实操作退出临时模式、回到同工作区的普通会话，原生临时聊天图标恢复为原样。
- 自动化覆盖宿主新建提交普通空白及复用临时空白两种分支，并检查清理只针对临时会话。306 项测试通过。

## BTW：输入框分隔条和实际位置对齐

- Chromium 实测同屏时侧栏输入卡与来源输入卡底边和空稿基准高度相差小于 1px；原生全屏/浮动侧栏继续使用自身布局。横、纵小窗鼠标拖动分隔条均能调高输入区，390px 布局和切换草稿回归通过。
- 客户端回归测试覆盖拖动、键盘、范围限制及双击复位。全量 304 项通过。

## BTW：模型菜单、语音与回填本地化

- 模型与推理强度合并为同一个 DSH Menu 入口；宿主按实际路线返回支持的强度并在首发校验。附着式 BTW 不调用根会话团队开关。隔离 DSH Web + Chromium 实测原生菜单打开、进入模型子页及四种窗口间的草稿保留。
- 转录走已启用的宿主 speech Remote，WAV 格式与只写本地 BTW 草稿由合成录音测试验证；未调用真实语音模型。回填角色名随宿主语言切换。
- `npm run check`、303 项测试及 `git diff --check` 通过。

## BTW：侧栏输入区与右侧栏操作

- 隔离 DSH Web `0.2.2-rc.3` + Chromium：确认侧栏输入卡采用普通会话 composer 的 36px 最小编辑高度及 26px 底部留白；模型位于右侧发送组，右侧栏图标使用宿主相同的水平镜像。侧栏可直接返回输入框上方或切到浮窗，切换保留草稿，四种形态与 390px 小窗回归通过。
- 语音按钮属于当前宿主会话的 `conversation.input.activity`，其标准 `inputActions` 由会话 scope 注入，无法经已公开的 slot API 重绑 BTW 草稿。侧栏暂未挂载这个按钮，避免转录写入主会话。
- `npm run check`、298 项测试及 `git diff --check` 通过；浏览器验证未请求模型。

## BTW：边缘、侧栏与固定手感

- 隔离 DSH Web `0.2.2-rc.3` + Chromium 实测：侧栏输入卡的圆角、背景和阴影计算值与主输入框一致；原生临时聊天的灰色内描边继承输入卡圆角，不改变布局或拦截点击。默认可拖动，手动固定写入布尔偏好；并回归四种形态与 390px 窄屏。实测未调用模型。
- `npm run check`、298 项测试及 `git diff --check` 通过；自动化覆盖固定/取消固定的重载与新建继承、选择图标和原生思考折叠。

## BTW：统一横向和纵向小窗

- 隔离 DSH Web（`0.2.2-rc.3`）与 Chromium 实测横向 ↔ 浮动、横向 ↔ 侧栏、侧栏 ↔ 原生全屏；两个小窗直入全屏后都回到原小窗。来回切换保留草稿，再点 `btw` 聚焦现有聊天，390px 下两个小窗均无横向溢出。此轮浏览器未发送模型请求。
- `npm run check`、297 项测试及 `git diff --check` 通过；新增回归覆盖两个小窗共享编辑区、斜杠接续和 fullscreen 返回位置。

## 本轮：切换零位移与模式连续性

- 将原生临时聊天的虚线标记从布局边框改为不占布局空间的描边；Windows 桌面实际测量中，输入框、工作区按钮和开关的矩形在开关前后保持一致。
- 模式控件由宿主按会话异步加载；切换期间用短时、不可交互且不暴露给无障碍树的原控件视觉副本衔接，真实目标模式就绪、用户输入或超时即移除。
- Windows 桌面版 dsh `0.2.2-rc.3`：标准模式进入临时聊天后保持标准模式；改为创造模式并关闭后，普通空白对话保持创造模式和同一工作区。未发送模型请求。
- 在上述桌面窗口对模式控件连续采样开、关各 40 帧：79 帧与基准像素完全一致，1 帧有 2 个像素各 1 级亮度差；该结果限于本机窗口、DPI 和本次采样。
- 语法检查、296 项测试及 rc.3 真实宿主 smoke 通过。当前桌面 profile 使用本地测试包，未发布新版本。

## 本轮：选择器等待与重断言计数

- 修复无归属 blank 被立即拉回临时会话、以及不同 blank 共用终身重断言次数的问题；同一个已确认工作区的 blank 持续争抢时仍保留 3 次上限。新增两项回归，修改前均失败；客户端 153 项与语法检查通过。
- Windows 已安装桌面版采用本地修改后的客户端，进入临时聊天并连续选择默认工作区 5 次：同一个临时会话保持打开、输入框可编辑，退出后测试会话记录已清除。未发送模型请求。此真机冒烟未强制制造 blank 投影延迟，延迟和独立 blank 的分支由自动化回归验证；不能据此断言已复现用户机器上每一种循环条件。本地安装文件可能被插件重装覆盖，未发布或升版本。

## 本轮：桌面态默认工作区直入与选区稳定

- 用户复测反馈两处问题：选完工作区后页面刷新又回到选择器；桌面默认工作区未被使用。定位到三个客户端根因并修复：
  - `waitingForSelection` 锁存：启动早期工作区投影短暂为空即永久等待 mainView 选择，默认工作区永不被继承。已移除；只要可解析（当前选择归属或官方 recent 规则）即进入。
  - 打开后的迟到空白页提交被当作"切走"：刚开启的会话被后台回收、页面回到选择器。现同一/无归属工作区的空白页选择视为本模式的选区提交竞态，有界（3 次）重新断言本人会话，不再回收重建；不同工作区仍是切换语义。
  - 瞬时双 mainView 投影抛"导航状态不明确"直接终止模式。改为等待下一提交。
- 真实隔离宿主 + 真实浏览器全矩阵（预注册两工作区的桌面态 + 无工作区 Web 态，均离线、隔离 HOME、未发送消息）：不碰选择器直入默认工作区临时会话；选同一工作区后 1.2s 仍是同一会话无循环；切到另一工作区换新会话且旧记录后台清空；无工作区经目录选择直入；退出即时无前台文案；连续两轮快速开关各自单会话；全程 console 零消息、records/哨兵/有效路由检查通过。
- 单测新增/改写：后置工作区列表填充直入、同工作区迟到空白页提交只重断言不重建、无归属空白页重断言、持续强制空白页 3 次后有界退出、瞬时双 mainView 等待。客户端 151 项、全量 282 项、隔离 smoke 均通过。

## 本轮：先临时模式后工作区，后台安静回收

- 用真实安装版 UI 复现用户顺序，确认不仅是按钮状态：首次 Preview Notice 的 Continue 保存欢迎设置后，Include 重建 storage-domain 原始配置，将旧的一次性内存路由冲掉。观测到 binding 从 ok 变为拒绝、有效 routes 为空、保护 unit 列表为空；此前只测 RPC 未覆盖这一步。
- 改为 `installNativeRoute` 在配置解析 waterfall 中为每次有效配置保留保护路由。原始配置仍为 `{backend: json}`，有效配置含 `session_projcache: btw-native-json`；不写用户文件，不在设置提交后循环热修域。新增纯配置/启动调用点回归，以及真实宿主 raw config recompose 冒烟。
- 前台模式意图、创建 request token、后台 owner 回收表分离。可先开启模式再选择工作区；原生选择发布的投影在微任务末读取，注册目录本身不抢先取消宿主导航，新 blank 提交后接续临时模式。开启中或已进入后换工作区均转向新原生会话，旧结果后台回收，历史/面板导航仍可退出。
- 前台没有 closing/清理/失败弹层；退出即时回到普通模式，新模式不等待旧 burn。后台回收和开启暂时失败均有限重试；删除未确认的 owner 不丢失，保留服务端恢复证据，耗尽重试写诊断日志，后续操作可重试，不假报 burned、不将普通会话伪装为成功的临时会话。
- 本地 `npm run check`、278 项全量测试、扩展隔离 smoke、`git diff --check` 通过；随后新增并通过公开视图激活回调内取消的重入回归（客户端 148 项重测通过，整体新增至 279 项）。测试覆盖先模式后选区、创建中/活动时切区、旧 owner 回调隔离、后台重试及耗尽后保留、无前台错误、有效路由重解析与 foreign 配置保留。
- 实际浏览器使用全新隔离 HOME/DSH_HOME、无凭据、未发送消息：Continue → 开启临时模式 → 选择 project-a → 成功进入原生临时 root，输入框计算样式 dashed；再选择 project-b → 切入新 root，模式保持；退出后前台无清理/失败文本，两个 native 恢复目录为空，用户项目未删除，控制台无报错。不是 Windows/macOS 桌面 GUI 真机验收。
- Windows/macOS/Linux 验证分支 CI 结果以本轮 commit 的 workflow run 为准；不升版本，不改 main，不发布新 Release。

以下为更早时点的验证记录；早期的前台错误/closing、先选工作区和一次性 Entry 路由修改，均已由本节的模式意图/后台回收与有效配置策略替代。

## 本轮：桌面优先的原生临时聊天边界

- 复现并修复大于 2^53 的目录 inode 在 BigInt/Number 间丢精度，导致空会话关闭误报目录替换；同步修复 sidecar 身份精度。3 项回归覆盖正常关闭、真实目录替换拒删、stat→unlink 间替换拒删。
- 客户端按宿主 New Session 的公开 projection 规则继承当前/最近已有 workspace；新增桌面空白/default/recent/稳定排序、当前项目优先、pending discovery、Web 无 workspace 的测试。移除原生入口的无条件 create/adopt，不再由新 UI 请求独占 btw 分组。
- 明确 idle/opening/active/closing；开启中可以取消/恢复，关闭中可预约/取消重开，重开受原连接和后续导航隔离。显式结束当前本人视图走公开 uiWorkspace.archiveSession；实际 burn 独立执行并清理本人 archive 标记，不归档来源、不把归档当删除。
- cache 能力证据改成当前 facility 路由/domain/cache/活跃 unit，而非 backend 全局只许一个 unit；支持多个受保护 scope，拒绝借其他 unit 授权 foreign route。首次 bind 失败可重试，成功后仍 pin domain 并由 scope 重建恢复。新增初始化暂时失败/重复错误前缀、真实服务 reopen 回归。
- 全量 271 项运行中，270 项通过；新 reopen 回归的唯一失败是测试夹具仍引用旧关闭 unit，修正夹具后重跑全部 host 63 项均通过，其余 208 项已在同一实现上通过。`npm run check`、`git diff --check` 通过。
- 隔离安装版 Linux dsh 0.2.2-rc.1 连续 8 次未发送的原生会话：已有项目继承、公开 archive 退出、并发 close、实际插件 restart；无新 btw 分组，用户 workspace/哨兵不变，本人 JSONL/恢复记录/archive 标记移除，永久 deny marker 保留。脚本已通过并清掉所属进程与临时目录，无供应商请求。
- `.github/workflows/check.yml` 新增 Windows/macOS 的 filesystem/client contracts，结果以对应验证分支 workflow run 为准，未成功前不声称通过；这些是实际 OS 的契约测试，也不等同桌面应用 GUI 真机验收。本轮没有 Windows/macOS 桌面真机，不把 Web smoke 作为桌面通过证据。未 bump、未发布、未改用户 profile。
- 公开 SDK 能力与版本绑定私有读取边界见 [原生临时聊天架构复核](../archive/native-review.md)。

## 本轮：workspace 关闭、临时聊天退出与切换

- 修复原生临时聊天清理回调长期保存首次 workspace/domain/sessions 实例的问题。可选服务重建后按次解析当前 gate；开启期间代次变化会取消本次创建并清理本人预留资源。
- 父/子 scope 并发卸载时保留可选依赖直至共享关闭屏障完成；host scope 重载后允许凭永久标记和无残留证据确认既有清理回执，绝不删除陌生 ID，也不把待清理记录视为成功。
- 客户端在工作区登记前即记录 host 会话所有权，登记失败与卸载统一走 burned 确认与可重试关闭；切换会话/连接后的迟到结果在登记工作区之前即被拦截，不打开或抢回页面。来源导航、连接和注入服务代次在多个异步边界使用同一 stale 检查。
- 新增 6 项后端、6 项前端回归；关键失败场景先复现再修复。`npm run check` 与全量 251 项测试通过；最后追加两项切换回归并修复后，客户端/兼容/模块相关 146 项及客户端语法检查全部通过，`git diff --check` 通过。真实 `@deepseek-ai/cordis` 卸载覆盖在测试内。
- 扩展 `node scripts/smoke-isolated.mjs`：在隔离 HOME/DSH_HOME 中使用安装版 dsh `0.2.2-rc.1`，验证普通临时聊天并发独立清理、原生 root 创建、整个插件真实 restart、随后重复 nativeClose 回执，以及 JSONL/workspace/records 全部消失、永久拒写标记保留。探针位于隔离目录，避免同一个 client package 注册多个 Loader source；restart 后通过真实依赖就绪屏障等待子 scope，而非固定延迟。脚本通过并清理全部所属进程/临时目录。
- 未请求真实供应商模型、未重启用户现有服务、未改用户 profile、未 bump 或发布。未重做 Windows、跨进程共享 DSH_HOME 或 UI 像素验收；展示模式既有回归保持通过，未为未证实的问题改变交互语义。

## 本轮：项目内 btw 实时思考与工作区继承

- 项目会话中的 btw 通过 opt-in 快照展示本人当前 attempt 的真实 reasoning delta；使用 DSH 公开 `DisclosureRow`、思考图标及 reasoning 正文 Factory，思考中展开、结束后自动折叠。重试替换实时快照，失败/取消清除，最终内容仍以成功提交的事件为准；不展示 signature，不向来源草稿插入思考。
- 隔离 Web 与延迟合成 adapter 实测：思考文本在正式答案前可见且展开；随后答案出现、思考自动折叠。当前工作区 `project` 也已在新原生临时 Session 继承，结束后原 Session 与工作区文件保留。
- 固定面板折叠时，展开按钮为绝对定位，消息区高度 159px（200px 面板）；展开后编辑器也以绝对定位悬浮，折叠/展开保留草稿。390px 宽度实测标题和操作在同一行、无横向溢出；输入提示不再显示「回复中，可以等它说完」。
- `client.js` 现在记录所有 sibling chunk 的 SHA-256；测试使用安装版 DSH registry 验证仅改 sibling 不会更新 URL，而更新入口印记会发布新 revision，避免浏览器复用不可变旧版本。更新入口后再次用隔离宿主和延迟合成模型验证实时思考展开、回答后折叠。
- 最终 `npm run check`、`npm test`（216/216）、`git diff --check`、隔离跨进程缓存探针及 `scripts/smoke-isolated.mjs` 通过。

## 上轮：无来源 btw 接入 DSH 原生普通对话页

- 无来源入口经 `/btw nativeOpen` 创建 btw 独占的普通 root Session，公开 `uiWorkspace.openSession(id)` 打开完整原生 conversation；composer、`+`、权限/模型选择、思考与消息渲染均由宿主提供，btw 只按 `[data-conversation-session="<owned id>"]` 作用域给 composer 卡与用户气泡加虚线描边，并在右上角提供带对勾的「临时聊天」状态入口，点击结束（原生 hero 页不渲染 header utilities）。路由由插件启动时自动绑定（内存合并，绝不写用户配置）；用户显式路由到其他 backend 或 gate 未绑定时 `nativeOpen` 明确报错拒绝创建，前端显示错误，不创建临时会话，旧 ask/open 协议保留可用。
- 创建前先落本人 UUID 的持久拒写标记（pre-create tombstone；gate 对本人 UUID 的 `session_projcache` 写入拒写，其他 key 透传），投影缓存从不落盘；默认继承当前 Session 所属的工作区；没有工作区时 cwd 为独占空目录 `$DSH_HOME/.btw-native-workspaces/_no-cwd/<UUID>` 并建立专属 WorkspaceRegistry 注册。两种方式都通过 `attachSession` 挂接本人 Session，否则原生 hero composer 会 inert。
- `nativeClose` 需要 `{sessionId}` 且必须返回 `burned: true`（未确认视为失败）；关闭顺序：拒写标记 retain → dispose → whenIdle → 删本人 JSONL 与空目录 → 移除专属 workspace 注册（先注册后目录）→ 删恢复记录 → 只清理本人 archive/pin 条目。隔离浏览器实测：关闭后 session 目录、project 目录、workspace 目录、records 全无，workspace registry 回到空，只剩 `.btw-native-deny/<uuid>.json` 永久墓碑（按设计保留）；临时 workspace 打开期间作为「btw」分组出现在宿主工作区列表，关闭即消失。
- 边界：不是 OS 沙箱（普通 preset 权限策略仍适用）；共享附件 blob 不删；不做安全擦除；不保证绕过 gate 的写入；跨进程互斥/并发宿主/断电等场景未覆盖。
- 验证全部通过：`npm run check`、`npm test`（**204/204**）、`git diff --check`、`node scripts/native-cache-backend-probe.mjs`、`node scripts/native-cache-cross-process-probe.mjs`、`node scripts/smoke-isolated.mjs`、`npm pack --dry-run`（15 files）；隔离 Web 宿主实测打开→原生发送→回答→结束→无残留。仅隔离 HOME/DSH_HOME 与本地合成 adapter，未调用真实供应商模型、未读真实会话。

## 上轮：紧凑面板、侧栏和子会话思考

- `npm run check`、**178 项测试**和 `git diff --check` 通过；仅使用临时 HOME/DSH_HOME、合成会话和本地 adapter，未请求供应商模型、未读真实会话。
- 固定面板桌面外框与原生输入框均为 left420.5/right1132.5，390px 窄屏均为 left16/right367；默认高200px，只提供顶部高度拖柄。旧 v2 宽高不再覆盖，v3 只记手动高度。
- 两轮真实 DSH 子会话均保留用户消息和回复。首个有效回复后输入区收起；圆形按钮用公开模型菜单同款 Chevron，展开可继续输入，草稿保留。实测原生图标忽略 inline transform，故通过 CSS 翻转，避免展开箭头方向错误。
- 固定面板放大经已核验 child tab 进入原生侧栏全屏；点击 DSH 的退出全屏返回原面板，原子会话、历史和未发草稿保留，不留侧栏 tab。项目标题入口在桌面实测默认普通侧栏；侧栏不再嵌套模式控件，侧栏中新建保持侧栏，旧聊天和草稿不变且不产生浮窗。窄屏自动全屏遵守宿主布局。
- 合成 adapter 返回 reasoning block，经安装版公开 DSH 运行时及 btw 独立游标传输，两轮各自渲染可展开的「思考过程」。正文使用 root-scope 的公开 `conversation.chat.reasoning.content` Factory（缺失时安全回退），折叠外层仍由 btw 提供。隔离 DSH 的固定、浮窗、侧栏和无来源页面均实测出现宿主的 compact Markdown，且无页面错误；只传 child 已成功提交的思考，不传尝试、tool 参数或其他会话事件。送回草稿只含答案；未提供 reasoning 的模型不伪造，当前非逐 token 展示。
- 无来源 btw 入口在主区域打开，不使用浮窗，输入框和用户消息为虚线；通过独立 child 发送，点击 X 或导航离开都运行关闭/删除屏障。实测恢复记录从1到0，导航后无残留浮窗。**该页面当时仍是 btw 自有视图，不是原生 conversation**。后续隔离实证发现 btw 持有普通 root Agent 可以走原生会话路由，`uiWorkspace.openSession` 可绑定原生完整页面；但普通 Session 退出后留下的 projection cache 缺少可证明的并发写入排空屏障，组件级受控测试复现了缓存删除后重新写入。该轮结论已被取代：后续轮次改为创建前拒写门（见顶部本轮记录与 `native-cleanup-algorithms.md`），原生普通页已接入。

## 上轮：精简侧栏控件

- 侧栏内不再渲染 btw 自带的全屏或最小化按钮；全屏由 DSH 原生侧栏控件负责，X 结束并清理该聊天。小窗与独立全屏的控件保持不变。
- `npm run check`、客户端及侧栏回归共 97 项和 `git diff --check` 通过；覆盖侧栏按钮不存在、X 调用 child close 并移除标签、失败可重试以及其他模式不丢草稿。本轮未再次重启用户服务，运行中的页面需要重启后加载新代码。

## 上轮：项目对话中的闪屏与面板布局

下方侧栏 btw 自带的全屏与收起控件已按最新需求移除；侧栏使用 DSH 原生全屏与 btw 结束按钮。以下保留为该轮历史证据。

- 隔离 DSH rc.1 项目会话，以本地合成 adapter 和逐帧采样复现：首次和再次打开都先出现 993×33px 的加载条，再跳为 712×240px 面板；输入框 DOM 未重新挂载。原生 sticky composer 与其 ResizeObserver 放大了两次尺寸变化。
- 修复后首次加载按帧为 712×240px 占位 → 同尺寸面板；收起后热打开直接显示 712×240px 面板，没有加载条中间帧。两次均保留来源草稿与输入框 DOM，收起重开保留 btw 草稿。冷加载失败可重试、取消和卸载屏障保留。另一次独立审查复现并修复 dock 加载提示重复显示在 shell overlay、取消浮窗加载误取消并发 dock，以及已有手动尺寸冷启动占位跳变。
- 编辑器改为占满可用宽度，独立消息区为唯一面板滚动区；滚动条向内避开右侧 8px 缩放手柄，浮窗同样避让。390px 页面无横向溢出，编辑器实测 329px；滚动内容足够长时命中滚动区而不是 resize handle。隔离宿主读取实际新 chunk 后复测：桌面编辑器宽690px、窄屏329px，输入区不产生额外滚动条，消息滚动条内缩8px。390px 下完整提示文字测宽255px、编辑器可用宽317px；面板与来源输入框外框均 left16/right367，并检查了实际截图。

- 项目会话标题 btw 实际直接选中原生侧栏 tab；原生默认页竞态只做一次身份核验后的修正，用户主动切换会取消。真实浏览器手动切到 Start 后未被抢回，再按标题 btw 恢复原草稿；内部结束后只移除 btw tab。原生全屏时收起/结束会隐藏本插件当前活动 tab 所在的侧栏，避免 Start 全屏遮住原入口；其他 tab 不被移除，收起再开保留草稿。
- 侧栏内的 btw 全屏按钮通过 DSH 的目标校验与原生 `toggleFullscreen` 扩到主区域（实测宽1279px），再次点击恢复侧栏（575px），草稿不变；目标不是本插件或宿主缺能力时回退独立全局面板。使用本地合成模型，不触碰用户服务。
- 最终 `npm run check`、**154 项测试**和 `git diff --check` 均通过；本轮隔离浏览器、宿主及临时目录已清理。

## 本轮：统一多轮、按需加载、对齐与设置

- `npm run check`、**139 项测试**、隔离宿主 smoke、公开 LLM API 的按需调试脚本和 `git diff --check` 通过。最后的窄屏 CSS 调整又通过 7 项设置测试；实际安装版 loader/打包协议补验 2 项通过。npm dry-run 共 13 个文件，包含全部五个客户端 chunk，无文档/测试或新依赖。
- DSH `0.2.2-rc.1`、临时 HOME/DSH_HOME、合成会话和进程内 `LlmAdapter`。未读取真实会话、凭据，未调用真实供应商模型，未重启用户服务，未 bump/commit/push/发布；不是供应商兼容性或 OS 网络沙箱认证。
- 未打开 btw/设置前，功能 chunk 与 `/btw/models` 请求均为 0；首次聊天只加载 controller/geometry/messages/views 四个 chunk，各一次；设置卡在首次进入原生 Plugins 页面时另加载一次。失败重试、并发去重、卸载后晚到设置 chunk 不注入 CSS/不复活 UI 有回归。
- 固定面板连续两问在真实 DSH child 的 `options.messages` 中召回首问 marker；保留两条用户消息和两条 Agent 回复，而非拼接回放历史或每问重开。固定→收起→原按钮→浮窗→侧栏→全屏→侧栏始终只有一个 child/恢复记录，问答和未发送草稿保持；来源草稿未被发送或覆盖。
- 收起直接回到原 btw 按钮，再点继续，不显示恢复页面。内部 X 结束后，恢复记录和本插件原生侧栏 tab 均为 0；再开是空白聊天。全屏→侧栏先恢复来源页面，未留下空 tab。
- 默认固定面板高 240px。1280px 页面中面板与原生 composer 外框均为 left420.5/right1132.5；390px 深色页面均为 left16/right367，两侧误差均为 **0px**，来源输入框仍可见，无横向溢出。`/dock-v2` 迁移旧自动宽度，保留新手动尺寸/浮窗几何，有专门回归。
- 消息使用原生 Markdown 的标题、列表、代码及工具栏；两轮回答的消息区 clientHeight108/scrollHeight1184，内部滚动而非撑高宿主。钉住浮窗仍可从西边键盘缩放：width740→750、left270→260，right1010 不动；存储仅含项目内数值几何。焦点移到来源输入框后 Escape 只收起浮窗、不结束聊天。
- 设置按 outline 分为聊天默认/窗口行为/入口，复用公开 Menu；无已验证的公开 Switch，使用键盘原生的 checkbox role=switch 回退。真实 Plugins→dsh-btw→Configure 进入卡片；普通本地包安装下上下文/开关写入成功，拒写回归及原子模型更新回归保留。390px 深色卡片宽350，无横向溢出，五个开关仍右对齐；深浅色截图已检查。
- 设置成功写入验证使用隔离 profile 的原生 CLI `file:` 安装。另验证了外部临时 patch 的写入返回 false 时，UI 明确显示“设置未保存，请重试”，不把它当成功或悄悄改变值。
- 原生 UI 的来源文本在第 5400 字之后放置 marker，按需 child 收到 `DEMAND_CHILD_CONFIRMED`；来源参考没有变成 btw 消息。已完成 tool-result 文本、超过14条短消息及最终48k尾部预算由回归/公开 runtime 脚本覆盖；不调用工具与不支持工具的公开错误明确失败，无 all/none 回退。
- 本轮不含完整来源 fork、真实供应商请求、远端 CI 或 Node24 矩阵。所有自有测试会话先显式结束，随后清理所属浏览器、宿主、临时 profile/目录与截图。以下内容保留为历史证据，不代表当前实现。

## 上一轮：多 btw 与三种展示模式（宽度滑杆版）

本轮包含辅助实现与只读审查；主会话核对实际代码、修正兼容测试并进行真实宿主/浏览器验收。以下是该轮证据，不沿用后文旧版单聊天的通过结论；其中编号切换器、宽度滑杆等行为已由后续需求取代。

- Linux / dsh `0.2.2-rc.1`；临时 HOME、DSH_HOME、工作目录、web profile。无用户凭据、无外部供应商请求。浏览器回复来自临时的进程内合成 adapter；Node loopback guard 仍不是 OS 网络沙箱。
- `npm run check`、98 项测试和 `git diff --check` 通过。新增覆盖多 controller 并发、晚到 open、关闭失败/重试、原连接归属、跨来源和展示切换、卸载全部、默认模型、位置/宽度、钉住/拖动、记忆开关和设置值。旧测试中的“默认必进全屏/默认必为 host”已按新行为更新。
- `node scripts/smoke-isolated.mjs` 通过：除原有认证和安全删除检查外，两条临时会话同时存在，关闭一条不会影响另一条的记录、文件和轮询。
- 浏览器实测两条独立聊天：模型、回复和草稿不串线；关闭 A 后 B 仍在。小窗→全屏保留 A 草稿；来源聊天在小窗→侧边栏→全屏→小窗间保留两条消息、未发送草稿和已选消息，不重新创建子会话。
- 已授权 recent 来源文本没有出现在 btw 消息列表。选择助手消息送回后，来源草稿 `MAIN_DRAFT_KEEP` 前缀仍在，提示“已插入草稿，未发送”；来源模型保持 Fixture one，主会话未自动发送新 turn。
- 固定小窗实际鼠标拖动不改变位置，解钉后能移动并夹紧到视口。关闭后新窗口恢复数值位置/宽度，聊天正文和草稿不恢复。不同项目几何键隔离；关闭记忆及存储故障有自动化覆盖。
- 全屏内容宽度滑到 360px 后，消息列和输入区都实际变为 360px；三种模式的聊天壳和输入框计算圆角均为宿主的 28px（`--dsw-radius-panel`）。长回答只使内部消息区滚动。
- 390×844 小窗在视口内、无横向溢出；浅色截图检查通过。深色菜单实测在弹窗上方且可点击，Escape 仅关闭菜单并返回触发器焦点，不结束聊天。最终去掉正常状态的重复副标题后，重启隔离宿主复核标题仅为 btw。
- 补齐原生侧栏标签的显式 Close：使用 dsh `registerCloseHandler`，只结束该来源当前展示于侧栏的聊天，不因收起、切会话或切模式而结束。单元回归和真实浏览器均确认：关闭前一条恢复记录，原生 Close 后记录为零，来源模型不变。
- 项目内 child 使用公开委派深度/谱系/权限辅助函数；独立 composition 和安全删除不变。真实来源的默认模型及 recent 首发成功，父会话不被写入 subagent catalog；无来源不虚构父关系。完整 fork 和上下文种子机制未在本轮改动。

边界：无来源的新建不能挂载 dsh 的会话侧栏，默认侧栏会回到小窗；侧问仍是一次性任务。新设置的写入/拒写有 form-scope 回归覆盖，本轮未从插件安装列表进入真实设置页进行像素验收，也未重新做真实供应商模型测试。全部所属浏览器、宿主和临时目录在验收后清理；用户服务未重启，未 bump、push 或发布。

## 历史：环境与边界

- Linux，Node `26.12.1`，安装版 dsh `0.2.2-rc.1`。
- 使用临时 HOME、DSH_HOME、工作目录与独立 web profile。不读取或删除真实用户会话，不改真实 profile。
- 复用已授权配置的本地模型路由，仅发送合成问题。目标凭据单独提取到权限 0600 的隔离文件，不打印密钥；验证结束清理所属进程及临时目录。
- 不发布、不提升 npm `0.0.3` 版本。远端 CI / Node 24 矩阵未执行，不把 CI 配置当成已通过证据。

## 自动化与真实宿主

```sh
npm run check
npm test
node scripts/smoke-isolated.mjs
node scripts/smoke-model.mjs /path/to/cordis.patch.yml /path/to/.credentials.yaml
git diff --check
npm pack --dry-run --json
```

- 交付前完整测试 **78 项通过，0 失败**；覆盖真实协议形状、来源和请求代次、乱序轮询、晚到 open、关闭重试、卸载、设置拒写、分页/缓存/取消与清理故障。
- 离线 smoke 退出 0：真实宿主认证围栏、内置 `/api`、工作区及无工作区 open/poll/close、JSONL 文件和 version 2 恢复记录删除、普通会话哨兵保留、延迟复查不重建。
- 真实模型 smoke 退出 0：none 固定回答、recent/on-demand marker、all 超过 48k 的历史开头 marker，以及 byte-identical 完整历史前缀的第二问；无工作区两轮 send/poll 正确回忆 marker，close 后目录和记录消失，所属进程与临时根目录已清理。
- 主代理检查过 npm dry-run 的文件列表：8 个文件，压缩包约 36KiB；只包含运行时代码、manifest、许可与 README，设计、测试、脚本、CI 和截图不进入 npm 包。
- 最后关闭所属浏览器与宿主，确认没有遗留测试进程；隔离视觉测试根目录（含合成会话和凭据副本）已删除。真实用户配置、凭据库及会话未改动。

## 先 MVP，再扩展

Astra 单一负责架构收束，不重写已验证的宿主；职责、状态流与资源归属见 [architecture.md](architecture.md)。每轮代码冻结并重启真实宿主后才进行浏览器验收，避免热重载干扰结果。

### MVP

新开对话页右上入口 → 全局无工作区灰色输入框 → 宿主默认模型连续两轮 → 显式退出。

浏览器两轮均回答 `FROZEN_MVP_5638`；页面只有模型控件，没有继承或当前父模型控件。退出后对应临时 UUID 目录和记录消失，两个普通合成会话文件保留。

### 来源会话与侧栏

- recent 侧问、all 官方历史分页和当前父模型均返回来源 marker `UI_BTW_7391`，主草稿 `KEEP_DRAFT_8240` 保持不变。
- on-demand 用 literal `marker` 检索返回正确值。过窄连续短语可能不命中：这是有界字面工具，不保证语义召回，未命中不代表完整历史无相关内容。
- 停靠侧问后改为“无上下文”，临时子会话仍能回答上一轮 btw 问答，验证不是仅复制气泡。
- 多选两条助手消息送回来源草稿，原前缀保留；主会话仍为 1 turn，没有自动发送。
- 弹窗、收起、恢复保留同一临时 UUID 与四条消息，显式结束后记录清空。
- 原生设置页将 all、custom 自定义模型及 temp recent 默认值写入隔离 profile；关闭侧问按钮开关后来源页按钮消失，临时入口仍在。重启后 temp recent 默认值仍生效；全局聊天仍强制无父上下文。

## 界面与交叉验证

- 1280px：新开对话右上入口位置正确；模型 → 上下文 → 发送，单层输入，无重复说明；设置与全局模式符合批注。
- 390×844：深浅色弹窗均在视口内、无横向溢出；停靠转弹窗会折叠原生侧栏，`elementFromPoint` 确认弹窗处于实际可交互顶层。Esc 收起通过。
- 卡片、输入容器与非胶囊矩形使用 dsh 的 `superellipse(1.5)` 曲线；圆形/胶囊保持 round，旧浏览器回退普通 border-radius。
- terra 复验宿主的部分输出后失败、全 send 超时、缓冲/任务过期、明确 stop 四项，均与回归测试闭环。
- sol 复验前端请求/来源隔离、串行轮询、晚到 open 失败重试、正确 legacy、停靠承接、快速重进、设置 false 和 showOverlay，未发现确定残留缺陷。主代理独立运行测试并进行以上真实浏览器检查。

最终截图（只含合成数据）：

- [新开对话入口](verification/screenshots/new-session-entry.png)
- [无工作区独立临时模式](verification/screenshots/standalone.png)
- [窄屏浅色弹窗](verification/screenshots/temp-narrow-light.png)
- [窄屏深色弹窗](verification/screenshots/temp-narrow-dark.png)

设计批注逐项对应见 [design-acceptance.md](design-acceptance.md)。原画布、批注保留，不替用户删除。

## 旧进程兼容提示回归

原用户 web 进程早于新版宿主代码启动；本地插件链接和磁盘上的 `models` 注册均正确。只刷新前端会产生 `unknown method: models`。客户端已增加明确重启提示及重试回归，认证/网络错误不会被误报为版本问题。check、78 项测试、diff 检查及隔离宿主 smoke 重新通过。

### 用户授权后的实际服务闭环

用户明确选择“现在重启并检查”，授权短暂断开原 `dsh web`，同时限定只检查模型列表、不读取会话正文、不在真实存储中做删除测试。已在用户指定时间向原进程发送 SIGTERM 并等待正常退出，然后使用原 Node 可执行文件、原 `dsh web` 参数、原工作目录及原进程环境重启。未强杀、未改用户 profile 或模型设置。

**当前实际用户服务 `http://127.0.0.1:3080` 的已认证 `POST /btw/models` 成功：** HTTP 200，RPC envelope 的 `rpcId` 匹配且 `result.ok === true`；返回目录包含已授权的本地模型。不再是 `unknown method`。新进程随后仍正常运行。

本次实际服务检查：会话正文读取 0、模型调用 0、会话删除 0；认证令牌和 Cookie 只在检查进程内存使用，不输出到工具结果，保留的启动日志已脱敏。已提示用户刷新页面；不为了额外浏览器截图而打开可能呈现私人会话的页面。真实两轮聊天、浏览器交互和退出清理的证据仍采用上文隔离环境结果，以遵守已确认的隐私/清理边界，而不是扩大重启授权。

## 已知边界，不作超额承诺

- 全部对话是指定来源切点的已记录用户/助手/工具文本，不含未提交输出和附件二进制。缺页、超过 1Mi 文本或保守模型容量预算会明确拒绝，不静默截断。
- 本地历史缓存有界且按连接/来源/cursor 失效；重复请求使用稳定前缀，问题在末尾。btw RPC 未暴露 provider cache-read usage，因此**没有确认远端缓存命中率**。
- 临时存储仅支持已核验的 Linux / rc.1 默认 JSONL，未知或自定义存储在创建前拒绝；逻辑删除不等于安全擦除。详见 [存储边界](temporary-chat-storage.md)。
- Node loopback 守卫不是 OS 网络沙箱；有工作区的工具不是 OS 文件沙箱。无工作区模式不挂载文件/命令工具。

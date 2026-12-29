# 星桥 StarBridge 协作入口

先读 `F:\Coding2\StarBridge\README.md`，核对 Git 状态和运行环境。当前接入本机 Codex、Antigravity（Gemini Neon）和 Muse.ai 网页版。Antigravity ACP 适配在 antigravity.mjs，每轮使用独立临时目录和进程，校验模型和档位。普通对话禁用 CLI 内置工具，原生生图独立进程只开 generate_image。见 antigravity-image.mjs 和 scripts/antigravity-image-hook.cjs，须核验当轮工具回执和图片来源。服务在创建会话时确定，未记录服务的旧会话沿用 Codex。服务入口是 server.mjs，Codex JSON-RPC、任务状态、设备授权分别在 codex.mjs、bridge.mjs、access.mjs。网页在 web，单独分发的客户端在 client。

Antigravity 生图默认 Google Flow，后台可选原生。flow.mjs、scripts/flow-image.py 与 scripts/setup-flow.ps1 在星桥独立安装运行。仅通过 gflow 复用已绑定的服务器账号。保持共用配置不变，只让星桥排队和避让外部任务。禁止调用其他项目源码、使用其他项目目录或复用其 Flow 项目，不在异常活动后自动重发。

Flow 项目按服务端设备配对、星桥账号与 Google 登录隔离。runtime\flow-projects.sqlite 保留专属项目绑定，不接收客户端指定的项目编号。创建结果不明确时先核对，不能直接新建替代。所有星桥客户端的 Flow 提交至少间隔 90 秒，等待时不得持有 gflow 账号锁。

本机管理员可切换 Flow 调用方式（默认 Chrome 网页，保留自动模式），仅影响星桥新任务的独立工作进程。后台可逐条通过或拒绝配对申请，通过只建独立账号，关联已有账号须由管理窗口第 1 项明确选择并确认。配对不输入验证码，不得自动通过或按名称、IP 自动关联。免安装客户端只从网页申请，MCP 复用服务端已确认的网页授权。保留旧设备，禁止自动合并账号。

上下文管理见 context.mjs、bridge.mjs 与 web/app.js。会话原文及原始快照是唯一回读依据，runtime\context\memory.sqlite 仅作本机索引，禁止提交。Codex 与 Neon 续聊支持摘要、受限检索和按需查看历史原图、文档、视频。@图序号只在原会话解析，参考图来源要按会话校验。保留生图引擎隔离及失败不自动重发。Muse 沿用独立侧聊，不自动转发摘要或历史全文。

Muse 侧聊和生图见 muse.mjs 和 muse-tab.mjs。此机所有已配对账号共用服务器 Chrome 的 Muse 登录，侧聊分开，远端记忆仍可能共享。使用现有本机 127.0.0.1:9223 连接桥，仅操作星桥创建的临时标签，侧聊关联只留在服务端。生图只从本轮生成卡片的大图查看器读取原始位图，不采信外链或缩略图。参考图只能来自本账号本会话，上传临时文件用后清理。发送结果不确定时先核对，不自动重发。验收用临时星桥账号和新建的 Muse 侧聊，勿在主聊天测试。

- 修改前检查运行任务，勿中断进行中的工作。静态文件随服务启动加载。通过 scripts 下的 stop.ps1 和 start.ps1 重启，并检查受影响的实际入口。
- 保留登录和设备授权。账号目录固定在 workspaces\playground 下，禁止使用客户端路径或旧项目列表选择目录。账号与设备关联在 access.mjs，目录、受限工具和测试容器分别见 spaces.mjs、files.mjs 和 runner.mjs。不得提交运行时数据、私钥、个人配置和真实对话。避免输出配对凭据或访问令牌。
- 每轮必须验证 Codex 的 isolatedDynamicTools 和 ephemeral，禁止回退到宿主机命令或复用旧共享线程。文件和会话验收使用临时测试账号，避免接触用户数据。Docker 可用时设置 STARBRIDGE_DOCKER=1 测试两种运行环境。
- 客户端仅显示服务器模型，思考级别限定 medium、high、xhigh。图片快照由 images.mjs 管理。预览、下载和旧会话恢复必须核对账号归属，禁止根据客户端路径或回复里的任意文件链接读取磁盘。
- 客户端包、使用说明及项目交付物固定放在 `F:\Coding2\StarBridge\outputs`，临时文件放在项目内 work，后续不再使用原 D 盘对话临时目录。账号成品由 artifacts.mjs 保存在各自 playground 目录。文档生成在 starbridge-export:1 断网容器内执行，不可将账号内容混入项目交付目录。
- 改动后运行 npm test，服务在线时再带 STARBRIDGE_LIVE=1 运行。客户端变更后用 scripts/package.ps1 重打包并检查内容。
- 在新环境中按实际网络配置地址和证书。默认不开放公网。设备授权和网络范围的变更遵循用户明确授权。
- 管理星桥第 4 项通过 manage.mjs 自动授权并打开默认浏览器，无需输入核对码。后台代码在 admin.mjs 与 admin 目录，仅绑定 127.0.0.1:13446。保持独立验证和审计。会话只读，管理员可审批新设备、设置客户端模型开关、Antigravity 生图引擎及 Flow 调用方式（runtime\provider-settings.json）。关闭后服务端须拒绝新建和续聊，保留已有任务与历史读取。不向客户端代理和局域网监听器注册后台路由。验收只打开临时测试会话，不能输出一次性链接、授权或真实聊天内容。

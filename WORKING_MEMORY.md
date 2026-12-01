# 🧠 具有时序追踪属性的跨周期工作记忆 (WORKING MEMORY)

> **使用说明**：任何接手的 AI 在动手第一秒必须优先读取全篇文档。任何改变项目的举措，无论是增加了一句打印语句还是推翻了整个重构架构，都必须在这里附带时分秒 `[HH:MM:SS]` 留底。绝无例外！

---

## 📅 开发节点台账 (Development Logs)

- **[18:11:27] (2026-12-01)**: 统一账号的自动部署入口固定平台网关版本；保留原build.mjs全项目构建、1359份其他门户文件、原独立API与每日清理计划。旧SPA路由移至account-portal-routes.json，社区正文不再进入公开static；原作者内容和其他项目实现未改。生产切换与云端构建验证另行记录。

- **[20:10:15] (2026-11-30)**: 按已授权的统一账号一期方案，从已合并PR8的最新主干创建账号接入分支。新增独立切换迁移和权限测试，关闭匿名/旧数据API出口，业务操作与账号关闭共用行锁；尚未应用正式库。原Monobuild和其他项目代理不改。

- **[01:42:12] (2026-11-03)**: 统一登录补充验证响应的 1 KiB 有界读取及严格身份类型检查；111 项社区测试、类型与构建通过，内嵌桌面/手机及全套 16 项浏览器检查通过。没有改动原 Monobuild、首页或其他项目代理。正式切换仍待部署验证。

- **[01:33:57] (2026-11-03)**: 按用户要求改造社区审核统一登录：后台会话签发短时审核授权，境外服务在线核实且复查角色；内嵌页不再收邮箱验证码/TOTP，作者与普通社交身份仍独立。跨仓库在专用 feature 分支实施，正式开关保持关闭，当前正在验证。

- **[01:14:48] (2026-11-03)**: 社区私有审核正式部署状态更新：PR #2 合并并上线，熔炉后台内入口已部署；预览/正式 Supabase 已隔离，保留原账号与 TOTP。README 记录实际 HTTP 校验、关闭的公开开关与尚未完成的运营验收。仅修改文档，原首页、build.mjs 和 telemetry-sync 代理保持不变。

*这是用于精细回溯的操作日志。严禁以覆盖的方式修改过去的节点。必须**从最上方插入最新一条记录***。

- **[13:25:00] (2026-05-22)**: [novel-game Monobuild 集成完成] 将 novel-game 子项目完整集成到主仓库的 Monobuild 体系：① 修改 `build.mjs` 新增 Step 5 构建 novel-game 并聚合产物；② `vercel.json` 新增 SPA rewrite `/novel-game/(.*)`；③ `index.html` 游戏面板新增 novel-game 专属卡片及中英多语言字典；④ 更新 PROJECT_PLAN.md v6.0（补充完善 storyforge 和 novel-game 的架构记录）；⑤ 更新 WORKING_MEMORY.md 记录节点。为安全起见且未确定用户关于远程仓库的具体操作偏好，暂不主动向 `novel-game-mirror` 执行 git push，确保不破坏主库结构。
- **[19:55:00] (2026-04-15)**: [四镜像仓库全量同步推送完成] 在新 AI（Sonnet 4.6）接管下完成四个独立开源镜像仓库的全量覆盖推送：① `yuanbw2025/storyforge` Phase 1-5 补齐（9fe98a8 → 241c1d1，+40 项变化）；② `yuanbw2025/yuntype` 清理 .DS_Store（60734a1 → dcd1f9e，Phase 8 代码实际此前已同步只是提交消息误导）；③ `yuanbw2025/infiniteskill` 清理推广文档（知乎文章 zhihu-article.md / 微信文章 wechat-article.html / HTML 信息图 ×3）并恢复 README-EN.md 双语支持（8b59dae → 292cf1d → 4ea29ad）；④ `yuanbw2025/cyber-flying-sword` 从外部独立开发目录 `/Users/v_yuanbowen01/Desktop/cyber-flying-sword/` 同步 Sprint 1 MVP 骨架 42 文件（7b2d5b0 → 3536efc，新增 game/ui/utils 完整模块树，含 Game.ts/GameLoop/物理/战斗/渲染/音频/MediaPipe 输入等）。全程在 `/tmp/mirror-recon/` 独立 clone 工作区操作，`--force-with-lease` 强推，**主库 `yuanbw2025/my-website` 的 `origin/main` 未被 push**，Phase 6 WIP 未提交文件（backup/foreshadow kanban 等 11 项）原样保留。同时登记了 StoryForge Phase 6-7 续开发计划（用户 API 点数耗尽暂停，待后续接续）。
- **[19:49:00] (2026-04-13)**: [Phase 8 骨架引擎V2 代码推送] 将今日完成的 Phase 8 全部变更推送到线上：① 主库 my-website 推送 yuntype/ 子目录变更（不含 storyforge/）→ 触发 Vercel 自动部署；② yuntype 公开镜像库推送全部 Phase 4~8 新增文件（插槽系统6类48变体、蓝图5套、V2渲染器、LayoutPanel、AI模块、字体模块、信息图、小红书模式等27+个新文件）。更新 WORKING_MEMORY.md、README.md 路线图。
- **[18:14:00] (2026-04-13)**: [Phase 8 骨架引擎V2 完工] 完成插槽系统（6类48种变体：标题10/引用8/列表8/分割线8/段落6/节区6）+ 蓝图系统（5套：极简流/杂志卡片/学术严谨/时间线叙事/日式侘寂）+ V2渲染器 renderWechatV2() + LayoutPanel.tsx + WechatPreview V1/V2双模式 + App.tsx 集成。TypeScript 0 error，Vite 构建通过。组合空间从660种扩展到100万+种。解决了原T1-T5仅改CSS参数的核心架构问题。
- **[01:30:00] (2026-04-13)**: [赛博飞剑 Monobuild 集成完成] 将 cyber-flying-sword 子项目完整集成到主仓库：① 修改 `build.mjs` 新增 Step 3 构建 cyber-flying-sword；② `vercel.json` 新增 SPA rewrite；③ `.gitignore` 排除 node_modules/dist/；④ `index.html` 游戏面板新增赛博飞剑卡片+i18n；⑤ 创建项目骨架（package.json/tsconfig/vite.config/src/*）；⑥ 复制 4 份核心文档（PROJECT_BIBLE/GDD/TDD/手势参考）；⑦ 更新 PROJECT_PLAN.md v6.0（五大仓库架构）；⑧ 更新 README.md（目录结构+部署架构+更新日志）；⑨ 更新 WORKING_MEMORY.md。待办：创建独立公开仓库 yuanbw2025/cyber-flying-sword。
- **[22:40:00] (2026-04-12)**: [Phase 7 文档收尾 + 推送] 更新 PROGRESS.md（新增 Phase 7 多渠道分发 + 用户反馈的架构问题）、WORKING_MEMORY.md（今日全部交互记录）、.gitignore（排除 _reference/）。同步 yuntype 到独立仓库并推送两个仓库。
- **[21:30:00] (2026-04-12)**: [参考资料收集] 用户提供两个参考项目 ZIP 下载，已解压到 `_reference/` 目录：① awesome-design-md（66套 DESIGN.md，Google Stitch 概念）② ui-ux-pro-max-skill（67种 UI 风格 + 161条推理规则，AI设计智能 Skill）。这两个项目展示了真正的"多版式"设计思路，可作为布局重构灵感来源。
- **[20:45:00] (2026-04-12)**: [🔴 核心架构问题暴露] 用户实测 test-playground.html 后严厉指出：660种组合实际只是"换色"，不是"换版式"。5种排版(T1-T5)仅改 CSS 数值参数（字号/行高/间距），HTML 结构完全一致。用户原话："版式定好之后，纯改色的东西，完全不是我想要的"。用户期望：极简排版只强调标题、线条主导版式、图形模块丰富版式、图片突出留位版式等。此问题是渲染引擎架构级缺陷，影响所有渠道（Web App / MCP / Skill / Playground），需在下一阶段彻底重构。同时 Playground 缺少小红书平台入口。
- **[19:00:00] (2026-04-12)**: [测试 Playground 创建] 用户无 API Key 想测试 MCP 工具效果。创建 `test-playground.html`（独立HTML，内嵌完整渲染引擎）：左侧8个预设按钮+4个四维度选择器+随机组合+复制按钮，右侧 Markdown 编辑器+实时预览。同时创建 `test-preview.html`（静态预览科技极光预设效果）。
- **[17:30:00] (2026-04-12)**: [Complete Skill 完整版 + README 更新] 创建 `skill/yuntype-complete-skill.md`（~400行），内嵌全部原子数据（11色hex值+5排版参数+4装饰HTML模板+3字体参数+15种文章类型映射+渲染规则），用户可导入 Claude Pro / Gemini Advanced 的 Artifacts/Canvas 中无 API Key 使用。更新 README.md 将完整版标记为 ⭐推荐。
- **[16:00:00] (2026-04-12)**: [Phase 7 MCP Server + Skill 基础版] MCP Server 构建完成（`mcp-server/src/index.ts`：4工具+1资源），注册到 Cline 配置并验证通过。Prompt Skill 基础版 `skill/yuntype-skill.md` 创建完成。
- **[15:35:10] (2026-04-07)**: [架构文档重构竣工] 全面改写了 `PROJECT_PLAN.md` 架构蓝图，理清了 Vercel 下的合并构建管线机理；创立了严酷版的 `AI_HANDOVER_GUIDE.md` 针对基础级大模型进行了事前通报与冲突侦测约束。并且重塑了当前的 `WORKING_MEMORY.md` 开始引入时序表机制。所有文档即将执行 Git 推送合并收官。
- **[14:53:00] (2026-04-07)**: [后门密匙阻断] 彻底去除了 `api/v2/telemetry-sync.js` 第 12 行潜伏的 `I08A` 硬编码泄露代码。强制要求读 Vercel 的 `SECRET_GEMINI_KEY`；完善了应对 500 和前端请求兼容性的强防抖机制并成功推送。
- **[07:15:00] (2026-04-07)**: [Monobuild 合流修复] 根据主站特性编写了 `build.mjs`，将原本孤岛一样的工具库构建打包进主目录的 `/public` 中进行 SPA 同源路由分发解析，消灭了从门户切子系统必然发生的 Vercel 404 挂死问题。

---

## 🏛 核心运作上下文精炼 (Context Flash)

- 这是一个在主私人库里包办所有的 **混合构建（Monobuild）网络体系**。主门面使用 Vanilla 技术流；子工具走 React。
- 绝密环境变数：所有后端 Serverless 的外呼认证全部只且必须走 `process.env.XXXX`，一旦明文进源代码即视为破坏红线。
- 只有被明确记录并在 `build.mjs` 中登记聚合的子项目，才能在线上 `vercel.app` 中渲染显示，不要迷信本地 `npm run dev`。
- **[2026-04-13 更新]** 云中书 YunType 的排版系统架构问题已通过 Phase 8 骨架引擎V2 解决：插槽系统（6类48变体）+ 蓝图系统（5套）实现真正结构性布局差异，V1/V2共存兼容旧工作流。
- **[2026-04-12 新增]** 云中书多渠道分发已就绪：MCP Server（`yuntype/mcp-server/`）、Prompt Skill 基础版+完整版（`yuntype/skill/`）、测试 Playground（`yuntype/test-playground.html`）。完整版 Skill 是推荐方案，无需 API Key。

- **[19:07:00] (2026-04-07)**: [架构级降级策略上线] 在后端层实现了循环探测机制，支持跨版本（v1/v1beta）模型自动切换。
- **[19:55:00] (2026-04-07)**: [对齐同步] 同步了 `skill-compiler.ts` 的模型方案映射。
- **[20:53:00] (2026-04-07)**: [最终重构] 优化了 `telemetry-sync.js` 的错误透传能力，将主攻方向锁定为 Gemini 2.5。

- **[11:35:00] (2026-04-08)**: [游戏页面集成上线] 将 `game.html`（飞剑弹珠游戏）正式集成进主站部署流水线：修改 `index.html` 游戏卡片链接指向 `/game.html`；在 `build.mjs` 中新增 `game.html` 的复制逻辑，确保 Vercel 构建产物包含游戏页面。
- **[09:55:00] (2026-04-08)**: [额度监控系统大版本更新] 
  - **后端**：`telemetry-sync.js` 全面支持 429 错误捕捉与重置时间计算，返回 `_quota` 元数据。
  - **前端**：引入 `QuotaTracker` 类，利用 `localStorage` 缓存每日配额状态（80次/天），实现"请求前拦截"机制。
  - **UX**：在进度条和完成信息中实时反馈每日剩余额度。

---
*End of Memory*

2026-11-30：统一账号草稿PR #9已建。补齐四个本人读取入口的服务端UID过滤和当前状态验证；本地118测试/构建/36浏览器通过。新增workflow因GitHub已有令牌无workflow scope未保留；不扩大授权或声称远端全CI完成。正式环境和切换SQL未动。

2026-11-30继续：网站会话UI、进程内本人身份、统一网关组合入口、共享网页/Edge投稿验证已实现。121项测试、36项旧浏览器、6项新会话浏览器及统一构建通过。平台工件组合验证成功（本机合成authority/DB，不是公网）。正式环境和SQL仍未动；待真实预览四站、生命周期与生产切换。不要把本地Cookie模拟验收当成全目标完成。

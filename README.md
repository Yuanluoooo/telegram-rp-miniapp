# 慕语 · Telegram AI 角色剧场

一个支持 Telegram 小程序与独立网页的中文 AI 角色扮演应用。包含角色大厅、流式聊天、Telegram `initData` 后端验签、Resend 邮箱验证码登录、D1 账号与额度持久化。未登录可以浏览角色，不能创建聊天或领取额度。

## 本地运行

```bash
npm install
npm run dev
```

本地可以预览页面；真实聊天需配置模型密钥。邮箱与 TG 登录都由服务端验证，不提供匿名账号后门。

## 自定义角色

底部导航为“发现 / 自定义 / 消息 / 我的”，不再单独提供“最近”。登录后从首页空白角色卡或底部“自定义”填写名称和设定，每个账号可保存一张私有角色卡，其他用户和公共角色目录不可见。

设定原文沿用现有 `role: user` 角色卡发送方式，不附加规则或改变全局提示词。保存角色免费；生成开场和聊天按现有额度计费。修改卡片不删除历史，已有会话继续使用其最初保存的设定，需在聊天页重置对话才使用新设定。多页面同时编辑时使用版本校验，避免覆盖另一页的新修改。

本功能需在部署前应用 `drizzle/0008_private_custom_characters.sql`，仅新增独立表与唯一索引，不修改账号、额度或已有聊天。

## 编辑消息与重新生成

聊天中自己的已发送消息下方可点“编辑”，角色回复下方可点“重新生成”。确认后按现有规则扣除 1000 额度，成功保存新回复才激活新版本；失败保留原版本，并走现有取消/超时退款流程。切换已保存版本免费。

编辑较早的消息会建立独立分支，不覆盖旧回复或旧后续。聊天顶部“对话版本”可切回原版或其他已成功生成的版本，各版本可以独立继续。重置对话会删除该角色的所有版本，历史账本保留。

需在部署前应用 `drizzle/0009_message_branches.sql`。根分支为默认空 ID，旧记录自动保持原有路径，无需回填；新分支引用固定前缀消息，不复制长文本。扣费、创建分支、前缀引用和 processing 请求在同一事务中；保存回复和激活指针也在同一事务中。切换、发送、重置均受会话版本及账号归属校验保护，后台修改消息也会使旧客户端版本失效。

## 接入模型

复制 `.env.example` 为 `.env.local`，填写：

```dotenv
MODEL_API_KEY=your-key
MODEL_BASE_URL=https://openrouter.ai/api/v1
MODEL_NAME=openai/gpt-4.1-mini
```

也可以替换为任何兼容 OpenAI Chat Completions 的 HTTPS 服务。

## 接入 Telegram

1. 通过 `@BotFather` 创建 Bot。
2. 将 Bot Token 配置为服务端环境变量 `TELEGRAM_BOT_TOKEN`，不要放进前端。
3. 在 BotFather 的 `Configure Mini App` 中填写部署后的 HTTPS 地址。
4. Mini App 会把 `Telegram.WebApp.initData` 发送到后端，由服务端校验签名和时效。

## 数据库

邮箱登录配置及验收步骤见 [docs/email-login.md](docs/email-login.md)。缺少 Resend 发信配置时邮箱登录不会开放，TG 登录不受影响。

数据表由 `db/schema.ts` 定义。修改后运行：

```bash
npm run db:generate
```

生成的 D1 migration 保存在 `drizzle/`。当前使用自有 Cloudflare Worker 与 D1；发布前需确认目标数据库并应用尚未执行的迁移，保留已应用迁移不改写。

## 发布前必做

- 配置真实 Bot Token 和模型 API 密钥。
- 增加内容审核、限流、封禁与隐私删除流程。
- 数字服务收费使用 Telegram Stars。
- 角色卡内容与模型供应商政策保持一致。

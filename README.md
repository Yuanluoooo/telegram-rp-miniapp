# 幕语 · Telegram AI 角色剧场

一个 Telegram-first 的中文 AI 角色扮演 Mini App 原型。当前版本包含角色大厅、角色详情式卡片、流式聊天、Telegram `initData` 后端验签、匿名预览会话、D1 持久化结构和 OpenAI-compatible 模型适配。

## 本地运行

```bash
npm install
npm run dev
```

不配置模型密钥时会使用内置剧情回复，方便直接预览完整交互。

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

数据表由 `db/schema.ts` 定义。修改后运行：

```bash
npm run db:generate
```

生成的 D1 migration 保存在 `drizzle/`。生产发布由 Sites 应用迁移。

## 发布前必做

- 配置真实 Bot Token 和模型 API 密钥。
- 增加内容审核、限流、封禁与隐私删除流程。
- 数字服务收费使用 Telegram Stars。
- 角色卡内容与模型供应商政策保持一致。

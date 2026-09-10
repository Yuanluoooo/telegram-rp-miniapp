# 邮箱验证码登录（Resend）

邮箱验证码验证成功即注册或登录；不设置密码。Telegram 小程序仍使用原有签名验证和 `tg:<id>` 账号。网页可以浏览角色，开始对话前需登录。网页版登录页 `/login` 提供邮箱入口和「在 Telegram 中打开」链接，后者不是浏览器 Telegram OAuth。

## 上线配置

1. 在 [Resend](https://resend.com/) 创建账号，在 Domains 中添加 `muyu.bar`（仅需发信验证，不要更改域名名称服务器或 Worker 自定义域名）。
2. 按 Resend 当前给出的值，在 Cloudflare 的 `muyu.bar` DNS 中添加验证记录。不要凭文档示例猜 DKIM/SPF 值，不要替换已有站点记录或根域邮件记录。以 Resend 页面显示 Verified 为准。
3. 在 Resend 创建限定该域名、仅有发送权限的 API Key。将以下服务端配置添加到 Cloudflare Worker `telegram-rp-miniapp`，不能放进浏览器变量、Git 或聊天：

| 名称 | 类型 | 值 |
| --- | --- | --- |
| `RESEND_API_KEY` | Secret | Resend 创建的发信密钥 |
| `AUTH_SECRET` | Secret | 至少 32 字符的密码学随机字符串，建议 32 个随机字节的十六进制值 |
| `EMAIL_FROM` | 文本 | `慕语 <login@muyu.bar>`，须是已验证的发信域名 |

4. 应用新增的 `drizzle/0007_special_hedge_knight.sql` 后发布经过测试的新代码。该迁移只新增登录相关表，不删除或改写现有用户、额度和聊天。生产部署需保留原 Worker 的模型参数、TG 密钥和自定义域名。
5. 用自己控制的邮箱实际验收：收到邮件→验证码登录→账号出现 4,000 额度→退出→重登余额不增加。之后用原 TG 账号确认余额、聊天和管理员入口不变。未完成真实收信验收前，不能视为邮箱登录正式可用。

缺少上述配置时，发信和验证码登录会返回 503，不会返回测试验证码或创建匿名账号；原有 TG 登录仍可用。普通网页登录不加载 Telegram SDK，TG 内等待 SDK 就绪后才请求账号接口。

## 数据与限制

- `email_identities` 保存规范化邮箱和业务账号 ID 的映射；邮箱账号使用 `email:<uuid>`，与现有 TG 账号独立，不按用户名自动合并。邮箱账号也出现在原后台的用户表中，沿用原额度编辑逻辑；邮箱登录不会获得管理员权限。
- 验证码六位、十分钟有效、最多五次尝试。重发立即废止旧码；同一验证码只能核销一次。
- 每个邮箱至少间隔一分钟重发，固定小时窗口最多五次；每个 IP 每小时最多十次发信、每十分钟最多三十次验证；全站每小时最多一百次发信。发信失败、冷却期内重复点击也可能消耗限流计数。这些是应用保护上限，不等于 Resend 套餐额度。
- 验证码用带服务端密钥的 HMAC 保存；30 天会话仅保存随机令牌的摘要。Cookie 为 `__Host-muyu_session`、HttpOnly、Secure、SameSite=Lax，不与其他域名共享。旧 workers.dev 和 muyu.bar 需要分别登录，但同一邮箱对应同一个数据库账号。
- Cookie 写请求校验同源；聊天等账号请求还携带当前页面已验证的用户 ID，防止另一个标签切换账号后误操作。该 ID 只是账号一致性检查，不能充当身份凭证。
- 首次验证后复用现有欢迎额度逻辑，只发一次 4,000；消息继续扣 1,000。不改变已有余额、模型、提示词或历史消息。
- 不记录验证码、令牌、API Key 或 Resend 响应正文。过期记录以小批量清理，避免长请求。
- `AUTH_SECRET` 轮换会使尚未使用的验证码失效，不会自动撤销现有登录会话；主动撤销会话需删除对应 `web_sessions` 记录或停用账号。

## 测试

`node --test tests/*.test.mjs` 使用内存 SQLite 和模拟 Resend/模型，不发送真实邮件、不调用真实模型。覆盖并发核销、重发竞态、事务回滚、欢迎额度、同源校验、会话撤销、身份隔离和 TG SDK 加载。

参考：[Resend 域名验证](https://resend.com/docs/dashboard/domains/introduction)、[发送邮件 API](https://resend.com/docs/api-reference/emails/send-email)。

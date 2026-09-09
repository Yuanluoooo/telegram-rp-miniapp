import { env } from 'cloudflare:workers';

export function getDatabase(): D1Database | null {
  try {
    return env.DB ?? null;
  } catch {
    return null;
  }
}

export function getRuntimeConfig() {
  return {
    resendApiKey: env.RESEND_API_KEY || process.env.RESEND_API_KEY,
    emailFrom: env.EMAIL_FROM || process.env.EMAIL_FROM,
    authSecret: env.AUTH_SECRET || process.env.AUTH_SECRET,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN,
    adminTelegramUserIds:
      env.ADMIN_TELEGRAM_USER_IDS || process.env.ADMIN_TELEGRAM_USER_IDS,
    modelApiKey: env.MODEL_API_KEY || process.env.MODEL_API_KEY,
    modelBaseUrl:
      env.MODEL_BASE_URL ||
      process.env.MODEL_BASE_URL ||
      'https://openrouter.ai/api/v1',
    modelName:
      env.MODEL_NAME || process.env.MODEL_NAME || 'openai/gpt-4.1-mini',
  };
}

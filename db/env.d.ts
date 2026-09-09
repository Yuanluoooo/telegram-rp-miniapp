declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    RESEND_API_KEY?: string;
    EMAIL_FROM?: string;
    AUTH_SECRET?: string;
    TELEGRAM_BOT_TOKEN?: string;
    ADMIN_TELEGRAM_USER_IDS?: string;
    MODEL_API_KEY?: string;
    MODEL_BASE_URL?: string;
    MODEL_NAME?: string;
  }
}

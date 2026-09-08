declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    TELEGRAM_BOT_TOKEN?: string;
    ADMIN_TELEGRAM_USER_IDS?: string;
    MODEL_API_KEY?: string;
    MODEL_BASE_URL?: string;
    MODEL_NAME?: string;
  }
}

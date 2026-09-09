import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { authFailure, emailAuthEnabled } from '@/lib/email-auth';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  try {
    const config = getRuntimeConfig();
    const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
    return Response.json({
      authenticated: Boolean(viewer),
      viewer: viewer ? { id: viewer.id, displayName: viewer.displayName, authMethod: viewer.authMethod } : null,
      emailEnabled: emailAuthEnabled(config),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return authFailure(error); }
}

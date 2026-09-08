import {
  adminAuthError,
  adminJson,
  authenticateAdminRequest,
} from '@/lib/admin-auth';

export async function GET(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.ok) return adminAuthError(auth);

  return adminJson({
    admin: {
      id: String(auth.user.id),
      displayName: [auth.user.first_name, auth.user.last_name]
        .filter(Boolean)
        .join(' '),
      username: auth.user.username ?? null,
    },
  });
}

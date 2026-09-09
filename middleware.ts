import { NextResponse } from 'next/server';

export function middleware(request: Request) {
  const url = new URL(request.url);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'http:' || loopback) return NextResponse.next();

  // Secure login cookies cannot be saved over public HTTP. Upgrade the page
  // before showing the login form; never process credentials over HTTP.
  if (!['GET', 'HEAD'].includes(request.method)) {
    return NextResponse.json({ error: '请通过 https://muyu.bar/login 重新打开登录页面' }, {
      status: 400, headers: { 'Cache-Control': 'no-store' },
    });
  }
  url.protocol = 'https:';
  url.port = '';
  return NextResponse.redirect(url, 308);
}

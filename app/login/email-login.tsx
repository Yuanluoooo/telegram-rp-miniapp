'use client';

import { useEffect, useState, type SyntheticEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';

export function EmailLogin() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [requestId, setRequestId] = useState('');
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function requestCode() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/email/request', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }), signal: AbortSignal.timeout(20_000),
      });
      const data = await response.json() as { requestId?: string; retryAfter?: number; error?: string };
      if (!response.ok) {
        if (data.retryAfter) setCooldown(data.retryAfter);
        throw new Error(data.error || '验证码发送失败，请稍后重试');
      }
      if (!data.requestId) throw new Error('验证码发送状态异常，请稍后重试');
      setEmail(email.trim().toLowerCase());
      setRequestId(data.requestId);
      setVerifiedUserId(null);
      setCode('');
      setCooldown(data.retryAfter || 60);
    } catch (error) {
      setError(error instanceof Error && error.name !== 'TimeoutError' ? error.message : '发送超时，请稍后重试');
    } finally { setBusy(false); }
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!requestId) { await requestCode(); return; }
    setBusy(true);
    setError('');
    try {
      let expectedUserId = verifiedUserId;
      if (!expectedUserId) {
        const response = await fetch('/api/auth/email/verify', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId, code }), signal: AbortSignal.timeout(20_000),
        });
        const data = await response.json() as { ok?: boolean; userId?: string; error?: string };
        if (!response.ok || !data.ok || !data.userId) throw new Error(data.error || '验证失败，请重新获取验证码');
        expectedUserId = data.userId;
        setVerifiedUserId(expectedUserId);
      }
      // A successful OTP response alone does not prove the browser stored its
      // HttpOnly cookie. Confirm through a separate authenticated round trip.
      const sessionResponse = await fetch('/api/auth/session', {
        credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15_000),
      });
      if (!sessionResponse.ok) throw new Error('验证码已通过，但登录状态确认失败，请点击重新确认登录');
      const session = await sessionResponse.json() as {
        authenticated?: boolean; viewer?: { id?: string; authMethod?: string } | null;
      };
      if (!session.authenticated || !session.viewer) {
        throw new Error('验证码已通过，但浏览器未保存登录状态。请允许本站 Cookie，并通过 https://muyu.bar/login 重新获取验证码登录。');
      }
      if (session.viewer.id !== expectedUserId || session.viewer.authMethod !== 'email') {
        throw new Error('当前浏览器账号已切换，请重新获取验证码登录');
      }
      window.location.replace('/');
    } catch (error) {
      setError(error instanceof Error && error.name !== 'TimeoutError' ? error.message : '验证超时，请稍后重试');
    } finally { setBusy(false); }
  }

  return (
    <main className="min-h-dvh bg-[#080a12] px-6 py-8 text-white">
      <div className="mx-auto max-w-md">
        <Link className="inline-flex items-center gap-2 py-3 text-sm text-white/60" href="/">
          <ArrowLeft className="size-4" /> 返回角色广场
        </Link>
        <section className="mt-10 rounded-3xl border border-white/10 bg-[#121420] p-6 sm:p-8">
          <Mail className="mb-6 size-8 text-[#ffbc9b]" />
          <p className="mb-2 text-sm tracking-widest text-[#ffbc9b]">慕语</p>
          <h1 className="text-2xl font-semibold">{requestId ? '查收邮箱验证码' : '登录，接着聊'}</h1>
          <p className="mt-3 text-base leading-7 text-white/60">
            {requestId ? `验证码已发送至 ${email}，十分钟内有效。` : '使用邮箱验证码登录，未注册的邮箱验证成功后会自动创建账号。'}
          </p>
          <form className="mt-7 space-y-5" onSubmit={submit}>
            {!requestId ? (
              <div className="space-y-2">
                <label className="text-sm" htmlFor="login-email">邮箱地址</label>
                <Input id="login-email" className="h-12 text-base" type="email" autoComplete="email" maxLength={254}
                  placeholder="you@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy} />
              </div>
            ) : (
              <div className="space-y-3">
                <label className="text-sm" htmlFor="login-code">六位验证码</label>
                <InputOTP id="login-code" maxLength={6} pattern="^[0-9]*$" value={code} onChange={setCode} disabled={busy} autoComplete="one-time-code" inputMode="numeric">
                  <InputOTPGroup>{Array.from({ length: 6 }, (_, index) => <InputOTPSlot key={index} index={index} className="size-11 text-lg sm:size-12" />)}</InputOTPGroup>
                </InputOTP>
              </div>
            )}
            {error && <p role="alert" className="text-sm leading-6 text-red-300">{error}</p>}
            <Button type="submit" className="h-12 w-full bg-[#ffbc9b] text-base text-[#17111a] hover:bg-[#ffd0b9]" disabled={busy || (requestId ? !verifiedUserId && code.length !== 6 : !email || cooldown > 0)}>
              {busy ? '请稍候…' : verifiedUserId ? '重新确认登录' : requestId ? '验证并登录' : cooldown > 0 ? `${cooldown} 秒后重试` : '发送验证码'}
            </Button>
            {requestId && <div className="flex flex-wrap justify-between gap-3 text-sm">
              <button type="button" className="py-2 text-white/60 disabled:opacity-40" disabled={busy} onClick={() => { setRequestId(''); setVerifiedUserId(null); setCode(''); setError(''); }}>换一个邮箱</button>
              <button type="button" className="py-2 text-[#ffbc9b] disabled:opacity-40" disabled={busy || cooldown > 0} onClick={requestCode}>{cooldown > 0 ? `${cooldown} 秒后重新发送` : '重新发送验证码'}</button>
            </div>}
          </form>
          <div className="mt-7 border-t border-white/10 pt-6 text-sm leading-6 text-white/55">
            <p>新账号赠送 4,000 额度，每条消息消耗 1,000。</p>
            <a href="https://t.me/ahappydog_bot?startapp" className="mt-4 inline-block text-[#ffbc9b]">已有 TG 账号？在 Telegram 中打开 →</a>
            <p className="mt-2">邮箱账号与未绑定的 TG 账号独立，不会自动合并余额或记录。</p>
          </div>
        </section>
      </div>
    </main>
  );
}

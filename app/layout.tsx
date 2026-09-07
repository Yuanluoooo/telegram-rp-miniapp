import type { Metadata } from 'next';

import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://muyu-ai-story.stony-yak-7569.chatgpt.site'),
  title: '幕语 · AI 角色剧场',
  description: '进入角色的世界，让每一段故事记得你。',
  openGraph: {
    title: '幕语 · AI 角色剧场',
    description: '进入角色的世界，让每一段故事记得你。',
    images: ['/og.png'],
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: '幕语 · AI 角色剧场',
    description: '进入角色的世界，让每一段故事记得你。',
    images: ['/og.png'],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html className="dark" lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta content="width=device-width, initial-scale=1, viewport-fit=cover" name="viewport" />
        <meta content="#080a12" name="theme-color" />
        <script src="https://telegram.org/js/telegram-web-app.js?63" />
      </head>
      <body>{children}</body>
    </html>
  );
}

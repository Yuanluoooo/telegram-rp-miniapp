import type { Metadata } from 'next';

import './globals.css';

const shareImage = {
  url: '/og.png?v=8dd956dc',
  width: 1734,
  height: 907,
  alt: '慕语 · AI 角色剧场',
};

export const metadata: Metadata = {
  metadataBase: new URL('https://muyu.bar'),
  title: '慕语 · AI 角色剧场',
  description: '进入角色的世界，让每一段故事记得你。',
  openGraph: {
    title: '慕语 · AI 角色剧场',
    description: '进入角色的世界，让每一段故事记得你。',
    images: [shareImage],
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: '慕语 · AI 角色剧场',
    description: '进入角色的世界，让每一段故事记得你。',
    images: [shareImage],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html className="dark" lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta content="width=device-width, initial-scale=1, viewport-fit=cover" name="viewport" />
        <meta content="#080a12" name="theme-color" />
      </head>
      <body>{children}</body>
    </html>
  );
}

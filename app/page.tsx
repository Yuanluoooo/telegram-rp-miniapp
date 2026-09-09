import { RoleplayApp } from './roleplay-app';
import { getDatabase } from '@/lib/database';
import { loadPublishedCharacters } from '@/lib/characters';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const db = getDatabase();
  if (!db) {
    return <UnavailablePage />;
  }

  let characters: Awaited<ReturnType<typeof loadPublishedCharacters>>;
  try {
    characters = await loadPublishedCharacters(db);
  } catch {
    return <UnavailablePage />;
  }
  if (characters.length === 0) {
    return (
      <main className="grid min-h-dvh place-items-center bg-[#080a12] px-6 text-center text-white">
        <section className="max-w-sm rounded-3xl border border-white/10 bg-white/[0.035] p-8">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#f0a17e]">
            慕语
          </p>
          <h1 className="mt-3 font-serif text-2xl">角色正在准备中</h1>
          <p className="mt-3 text-sm leading-7 text-white/48">
            管理员暂时下架了全部角色，请稍后再来。
          </p>
        </section>
      </main>
    );
  }
  return <RoleplayApp characters={characters} />;
}

function UnavailablePage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-[#080a12] px-6 text-center text-white">
      <section className="max-w-sm rounded-3xl border border-white/10 bg-white/[0.035] p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#f0a17e]">
          慕语
        </p>
        <h1 className="mt-3 font-serif text-2xl">服务暂时不可用</h1>
        <p className="mt-3 text-sm leading-7 text-white/48">
          数据服务正在恢复，请稍后刷新页面。
        </p>
      </section>
    </main>
  );
}

'use client';

import Image from 'next/image';
import { ArrowLeft, ArrowUpRight, MessageCircle, Sparkles } from 'lucide-react';
import type { PublicCharacterProfile } from '@/lib/characters';
import './character-introduction.css';

export function CharacterIntroduction({ character, artwork, onBack, onStart, hasConversation,
  authenticated, checkingAccount, messageCost }: {
  character: PublicCharacterProfile;
  artwork?: { src: string; objectPosition: string };
  onBack: () => void;
  onStart: () => void;
  hasConversation: boolean;
  authenticated: boolean;
  checkingAccount: boolean;
  messageCost: number;
}) {
  const intro = character.introduction;
  const details = [
    { title: '她的性格', text: intro?.personality },
    { title: '你们的关系', text: intro?.relationship },
    { title: '故事从这里开始', text: intro?.scene },
  ].filter(detail => detail.text);
  return (
    <main className="app-shell character-intro-shell">
      <div className="character-intro-hero">
        {artwork ? <Image src={artwork.src} alt={`${character.name}的角色配图`} fill priority
          sizes="(max-width: 760px) 100vw, 760px" style={{ objectFit: 'cover', objectPosition: artwork.objectPosition }} />
          : <div className={`character-intro-placeholder bg-gradient-to-br ${character.accent}`}>{character.monogram}</div>}
        <div className="character-intro-shade" />
        <header className="character-intro-topbar">
          <button type="button" aria-label="返回角色大厅" onClick={onBack}><ArrowLeft size={20} /></button>
          <span>角色档案</span><span className="character-intro-mark">慕语</span>
        </header>
        <div className="character-intro-title">
          <p><Sparkles size={13} /> {character.id.startsWith('custom:') ? '仅属于你的故事' : '认识她，再走进她的故事'}</p>
          <h1>{character.name}{intro?.age && <span>{intro.age} 岁</span>}</h1>
          <div className="character-intro-subtitle">{character.subtitle}</div>
          <div className="character-intro-tags">{character.tags.map(tag => <span key={tag}>{tag}</span>)}</div>
        </div>
      </div>
      <section aria-label="角色简介" className="character-intro-content">
        <p className="character-intro-description">{character.description}</p>
        {intro?.identity && <div className="character-intro-identity"><span>身份</span><p>{intro.identity}</p></div>}
        {details.map((detail, index) => <section className="character-intro-detail" key={detail.title}>
          <div className="character-intro-detail-heading"><span>0{index + 1}</span><h2>{detail.title}</h2></div>
          <p>{detail.text}</p>
        </section>)}
        {!details.length && <section className="character-intro-detail"><h2>你的专属设定</h2>
          <p>身份、性格与场景以你保存的角色设定为准。开始后，可以按照自己的节奏展开故事。</p></section>}
      </section>
      <footer className="character-intro-footer">
        <p>浏览简介免费 · 生成开场或回复消耗 {messageCost.toLocaleString('zh-CN')} 额度</p>
        <button type="button" className="character-intro-start" onClick={onStart} disabled={checkingAccount}>
          <MessageCircle size={19} />
          <span>{checkingAccount ? '正在确认登录状态…' : !authenticated ? '登录后开始对话' : hasConversation ? '继续对话' : '开始对话'}</span>
          <ArrowUpRight size={20} />
        </button>
      </footer>
    </main>
  );
}

# 慕语分享预览图

- 成品：`public/og.png`，PNG，1734 × 907。
- 生成方式：内置 `image_gen`，一次编辑生成；未使用 CLI 或手动拼图。
- 用途：Open Graph / Twitter 分享封面。沿用左侧文字、右侧群像构图，改为现代成年女性角色与暖色夜景。
- 分享图片的基准域名为 `https://muyu.bar`；图片 URL 的版本参数取成品 SHA-256 前八位，避免新旧图片使用相同缓存地址。
- 此记录仅表示本地资产已更新，不表示线上站点已发布。

## 实际生成提示词

```text
Use case: style-transfer
Asset type: one premium social-sharing / Open Graph cover for the Chinese AI character theatre brand 慕语.
Input images: Image 1 is the edit target. Preserve its clear horizontal brand-poster structure: large typography and dark negative space on the left, cinematic characters on the right. Redesign the characters, setting, and brand text as specified below.
Primary request: Transform the original fantasy ensemble cover into a modern nighttime character-theatre cover, approximately 1.91:1 landscape. Make it inviting and magnetic through mature fashion, confident eye contact, subtle romantic atmosphere, and excellent cinematic portrait photography.
Scene/backdrop: modern city nightlife and an elegant jazz bar, understated defocused city and bar lights with real depth. Obsidian black and midnight indigo background, burgundy shadows, delicate warm rose-gold rim light. No fantasy scenery.
Subjects: On the right, the visually dominant character is an unmistakably adult 29-year-old East Asian female executive with long black hair, poised confident eye contact, a subtle warm smile, and an elegant natural pose. She wears a tailored black blazer, an opaque light-colored blouse, and a black business skirt; the clothing is complete and opaque, with professional styling. Her face and expression are the focal point. Behind her, in smaller scale and deeper spatial layers, show two distinct adult women in their thirties: a jazz singer wearing a tasteful burgundy evening gown, and a short-haired woman in a leather jacket. Convey a selection of compelling adult characters. Exactly these three women.
Style/medium: photorealistic premium modern cinematic poster, refined editorial fashion portraiture, natural skin texture, convincing fabric texture, restrained fine film grain, beautiful dimensional lighting.
Composition/framing: approximately the left 40 percent is uncluttered dark space for legible branding; dominant female executive in the right foreground, two supporting women smaller and behind, no overlapping faces. Maintain safe padding around all text and faces. Strong title readability at thumbnail scale.
Text (verbatim, only these four text elements):
1. Large beautiful Chinese title on the left: "慕语"
2. Smaller line below the title: "AI 角色剧场"
3. Tagline below, with elegant readable spacing: "进入角色的世界，让每一段故事记得你。"
4. Small corner domain: "muyu.bar"
Typography: sophisticated high-contrast Chinese lettering in warm pale rose gold for the large title, clean ivory supporting text. Render all wording accurately. The first character must be 慕 (admiration, with the heart-derived bottom component), never 幕 (curtain). The title consists of precisely 慕 and 语. Preserve this exact spelling even though the old image spells the brand differently.
Constraints: retain the broad left-title/right-ensemble composition and dark cinematic visual clarity of the input while replacing its old text, characters, and fantasy scenery with this brief. Attraction comes from faces, styling, eye contact, and atmosphere. No nudity, lingerie, transparent clothing, emphasized intimate body parts, sexual acts, or sexual gestures. No men, historical costumes, magic, universe, science fiction, fake interface, watermark, additional slogans, or extra text. Deliver a single finished image.
```

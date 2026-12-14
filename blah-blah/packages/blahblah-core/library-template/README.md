# Petalo Library

Petalo の AI 編集で使う「覚えたこと」の保存場所です。全プロジェクトで共有します。

| 場所 | 中身 |
|---|---|
| `skills/` | Skill（AI が手順どおりに進める編集のやり方）。Claude Code から使えるように `~/.claude/skills` にリンクされます |
| `lessons.json` / `LESSONS.md` | Lesson（あなたが直したこと・好みの値）。AI が自動で記録します |
| `styles/` | Style Profile（見本の動画から取り出した数値とルール） |
| `scripts/` | ほかの動画でも使う Script と、その見本画像（Script Catalog） |
| `RULES.md` | どの Skill でも AI が守る共通ルール |

このフォルダは git で履歴を残しています。

- AI が Skill を変えたいときは、変更を見せてあなたの OK を待ちます（`library diff` → `library accept` / `library reject`）。
- 戻したいときは、git の履歴から戻せます。

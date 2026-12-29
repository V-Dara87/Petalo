/**
 * How each Library Script is tried out by perf/tools/scriptGallery.mjs: once in
 * Khmer and once in Japanese, with a long text in one of them, and the moments
 * (seconds from the clip's start) worth looking at. `props` holds what both
 * languages share. Pictures are file names in the gallery's media folder.
 */
const JP = 'Noto Sans JP';

export const SAMPLES = {
  BeforeAfter: {
    duration: 4, times: [0.3, 1.2, 3], cues: { end: 3.6 }, sampleAt: 1.25,
    props: { before: 'boss.png', after: 'field.png' },
    km: {},
    ja: { beforeLabel: '前', afterLabel: '今', labelFont: JP },
  },
  CodeCard: {
    duration: 7, times: [1.5, 4.2, 5.5],
    km: { code: 'void Jump()\n{\n    // លោតបានតែពេលឈរលើដី\n    if (!isGrounded) return;\n    body.velocity = Vector2.up * 12f;\n}' },
    ja: { code: 'func _physics_process(delta):\n    # 地面にいるときだけジャンプ\n    if is_on_floor() and Input.is_action_just_pressed("jump"):\n        velocity.y = -JUMP_SPEED\n    move_and_slide()', fileName: 'player.gd', lines: '3-4', firstLine: 41, typeSpeed: 60 },
  },
  BugCard: {
    duration: 4, times: [0.25, 1.4, 3], cues: { fixed: 2.2 },
    km: {},
    ja: { title: 'ジャンプすると、キャラが壁をすり抜けて地面の下に落ちる', tag: 'バグ', number: 'No.7', fixedText: '直った！', titleFont: JP },
  },
  GoalBar: {
    duration: 4, times: [0.3, 1.3, 2.3],
    km: { note: 'នៅសល់ ៦៥% ទៀត' },
    ja: { title: 'ゲームの完成まで', from: 40, to: 62, titleFont: JP },
  },
  ChapterTitle: {
    duration: 4, times: [0.35, 1.8, 3.8],
    km: { subtitle: 'ធ្វើឱ្យតួអង្គលោតបានល្អជាងមុន' },
    ja: { title: 'セーブ機能を作る', number: '第2章', align: 'center', titleFont: JP, level: 0.5 },
  },
  EndCard: {
    duration: 6, times: [0.35, 1.1, 4],
    km: { handle: '@petalgame' },
    ja: { title: 'ご視聴ありがとうございました！', message: '次は敵のAIを作ります', videos: 'two', videoLabel: '次の動画', titleFont: JP, handle: '花びらゲーム', picture: 'face.png' },
  },
  LowerThird: {
    duration: 4, times: [0.25, 1.5, 3.8],
    km: { icon: 'face.png' },
    ja: { name: '花びらの剣士', role: '主人公・武器は茎の剣', textFont: JP, side: 'right' },
  },
  Checklist: {
    duration: 6, times: [0.4, 1.35, 4],
    km: {},
    ja: { title: '今日やること', items: 'ジャンプのバグを直す\nボスの攻撃パターンを三つに増やして、攻撃の前に予告を出す\n-効果音を入れる\nセーブ機能', listFont: JP },
  },
  StatCounter: {
    duration: 4, times: [0.7, 1.2, 3],
    km: { digits: '០១២៣', suffix: 'ម៉ោង', label: 'ពេលវេលាធ្វើហ្គេម' },
    ja: { to: 98.5, decimals: 1, suffix: '%', label: '完成まであと少し', numberFont: JP },
  },
  CommentCard: {
    duration: 5, times: [0.3, 1.75, 4],
    km: { reply: 'ឆ្នាំក្រោយ! អរគុណដែលរង់ចាំ' , replyName: 'Dara', replyPicture: 'face.png' },
    ja: { name: '@ゲーム好き', comment: '主人公の動きがなめらかで好きです。このアニメーションはどうやって作っているんですか？', likes: 1280, textFont: JP },
  },
  RoadMap: {
    duration: 5, times: [0.45, 1.6, 4],
    km: {},
    ja: { title: '完成までの道', steps: 'アイデア\n主人公の動き\n敵とボス\nステージ\n音と曲\n公開', from: 2, to: 4, textFont: JP },
  },
  PictureCard: {
    duration: 4, times: [0.15, 0.7, 3],
    km: { picture1: 'field.png' },
    ja: { picture1: 'boss.png', picture2: 'field.png', picture3: 'face.png', caption: '最初に描いた絵', captionFont: JP },
  },
  KeywordPunch: {
    duration: 1.6, times: [0.07, 0.25, 1],
    km: {},
    ja: { word: '当たり判定', look: 'inside', wordFont: JP },
  },
  HandMark: {
    duration: 3, times: [0.2, 1, 2],
    km: { label: 'មើលនេះ!' },
    ja: { mark: 'arrow', label: 'ここがバグ', labelFont: JP, target: { x: 60, y: 120 } },
  },
  CountdownTimer: {
    duration: 5, times: [0.4, 2.4, 3.7],
    km: {},
    ja: { seconds: 90, speed: 30, label: '残り時間', endText: '終了！', textFont: JP },
  },
  SubscribeNudge: {
    duration: 3.5, times: [0.9, 1.15, 2.4],
    km: { channel: '@petalgame', picture: 'face.png' },
    ja: { before: 'チャンネル登録', after: '登録済み', textFont: JP },
  },
  KeyPress: {
    duration: 3, times: [0.2, 0.9, 1.6],
    km: {},
    ja: { keys: 'Ctrl + Shift + Left', label: 'まとめて選ぶ', textFont: JP, hold: 1 },
  },
  VideoProgress: {
    duration: 7, times: [0.5, 3.4, 6.5],
    km: { chapters: '0:00 ផ្តើម\n0:03 លោត\n0:05 សត្រូវ', rider: 'face.png', pixelArt: false },
    ja: { chapters: '0:00 はじめに\n0:03 ジャンプを作る\n0:05 ボス戦', textFont: JP, edge: 'top' },
  },
  FootageFrame: {
    duration: 3, times: [0.15, 1, 2.5],
    km: { heading: 'មុនពេលជួសជុល', note: 'តួអង្គដើរលឿនពេក' },
    ja: { frame: 'phone', shape: '9:16', heading: 'スマホでも動いた！', note: 'タッチ操作にも対応', textFont: JP },
  },
  ImpactShake: {
    duration: 1.2, times: [0.02, 0.12, 0.35],
    km: {},
    ja: { word: 'ドーン！', wordFont: JP, length: 0.9 },
  },
};

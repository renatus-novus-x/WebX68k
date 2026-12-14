/**
 * スーパーインポーズの背景レイヤ。
 *
 * 前景(ゲスト画面)のキーイングは RGB565→RGBA 変換表(src/rgb565.ts)に
 * アルファとして焼き込まれ、#screen 自体が透明部分を持つ。背景はこの
 * レイヤが .stage 内で #screen の真下に置く DOM 要素であり、合成は
 * ブラウザのコンポジタが行う。ピクセルを読み戻さないため、背景は
 * <video> / <img> / <iframe>(YouTube 埋め込み等) / 画面キャプチャ /
 * カメラ / アニメーション canvas のいずれでも同じ経路で透ける。
 * DRM 保護された映像も、読み戻しをしない限り通常どおり表示される
 * (ただし配信サイト側が iframe 埋め込み自体を禁止している場合は別)。
 */

import type { KeyingOptions } from './rgb565';

export type SuperimposeSourceKind =
  | 'none'
  | 'demo'
  | 'file'
  | 'embed'
  | 'display'
  | 'camera';

export type SuperimposeFit = 'cover' | 'contain' | 'fill';

/** 背景の切り取り量(各辺から何%削るか)。窓キャプチャのタイトルバー除去などに使う。 */
export interface SuperimposeCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DEFAULT_CROP: SuperimposeCrop = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * クロップを CSS transform に変換する。表示領域 [left, 1-right] x [top, 1-bottom]
 * が要素全体に広がるよう、平行移動してから拡大する。対辺の合計が 95% を超える
 * 指定はここで丸める(スライダ側でも止めるが、保存値・URL 指定への保険)。
 */
export function cropTransform(crop: SuperimposeCrop): string {
  const clampPair = (a: number, b: number): [number, number] => {
    const x = Math.min(90, Math.max(0, a)) / 100;
    const y = Math.min(90, Math.max(0, b)) / 100;
    const sum = x + y;
    return sum > 0.95 ? [(x / sum) * 0.95, (y / sum) * 0.95] : [x, y];
  };
  const [l, r] = clampPair(crop.left, crop.right);
  const [t, b] = clampPair(crop.top, crop.bottom);
  if (l === 0 && r === 0 && t === 0 && b === 0) return '';
  const sx = 1 / (1 - l - r);
  const sy = 1 / (1 - t - b);
  return `scale(${sx}, ${sy}) translate(${-l * 100}%, ${-t * 100}%)`;
}

export interface SuperimposeSettings {
  enabled: boolean;
  keying: KeyingOptions;
  /** 背景の明るさ 0..1(CSS filter: brightness)。 */
  brightness: number;
  fit: SuperimposeFit;
  crop: SuperimposeCrop;
  source: SuperimposeSourceKind;
  /** embed ソースの URL(YouTube の watch URL は埋め込み URL へ変換する)。 */
  embedUrl: string;
}

export const DEFAULT_SUPERIMPOSE: SuperimposeSettings = {
  enabled: false,
  keying: { mode: 'luma', threshold: 0.03, softness: 0.04 },
  brightness: 1,
  fit: 'cover',
  crop: { ...DEFAULT_CROP },
  source: 'demo',
  embedUrl: '',
};

const STORAGE_KEY = 'webx68k.superimpose';

/** 保存済み設定を読む。file/display/camera は再選択が必要なので source は demo に戻す。 */
export function loadSuperimposeSettings(): SuperimposeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_SUPERIMPOSE,
        keying: { ...DEFAULT_SUPERIMPOSE.keying },
        crop: { ...DEFAULT_CROP },
      };
    }
    const parsed = JSON.parse(raw) as Partial<SuperimposeSettings>;
    const merged: SuperimposeSettings = {
      ...DEFAULT_SUPERIMPOSE,
      ...parsed,
      keying: { ...DEFAULT_SUPERIMPOSE.keying, ...(parsed.keying ?? {}) },
      crop: { ...DEFAULT_CROP, ...(parsed.crop ?? {}) },
    };
    if (merged.source === 'file' || merged.source === 'display' || merged.source === 'camera') {
      merged.source = 'demo';
    }
    return merged;
  } catch {
    return {
      ...DEFAULT_SUPERIMPOSE,
      keying: { ...DEFAULT_SUPERIMPOSE.keying },
      crop: { ...DEFAULT_CROP },
    };
  }
}

export function saveSuperimposeSettings(settings: SuperimposeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 保存できなくても表示自体は続ける。
  }
}

/**
 * YouTube の watch / youtu.be / shorts URL を埋め込み URL へ変換する。
 * 自動再生(ミュート必須)・ループ・コントロール非表示を付ける。
 * YouTube 以外はそのまま返す(埋め込み可否は相手サイトの CSP 次第)。
 */
export function toEmbedUrl(raw: string): string {
  const trimmed = raw.trim();
  const yt =
    /(?:youtube\.com\/(?:watch\?[^#]*\bv=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/.exec(trimmed);
  if (yt) {
    const id = yt[1];
    return (
      `https://www.youtube-nocookie.com/embed/${id}` +
      `?autoplay=1&mute=1&loop=1&playlist=${id}&controls=0&rel=0&playsinline=1`
    );
  }
  return trimmed;
}

export class SuperimposeBackground {
  private readonly root: HTMLDivElement;
  private media: HTMLElement | null = null;
  private stream: MediaStream | null = null;
  private objectUrl: string | null = null;
  private demoRaf = 0;
  private settings: SuperimposeSettings = DEFAULT_SUPERIMPOSE;

  constructor(stageEl: HTMLElement, screenCanvas: HTMLCanvasElement) {
    const root = document.createElement('div');
    root.id = 'superimpose-bg';
    root.setAttribute('aria-hidden', 'true');
    root.hidden = true;
    stageEl.insertBefore(root, screenCanvas);
    this.root = root;
  }

  /** 現在の背景メディア要素(スクリーンショット合成用。iframe は読み戻し不可)。 */
  get mediaElement(): HTMLElement | null {
    return this.media;
  }

  apply(settings: SuperimposeSettings): void {
    this.settings = settings;
    const active = settings.enabled && settings.source !== 'none' && this.media !== null;
    this.root.hidden = !active;
    if (this.media) {
      this.media.style.filter = `brightness(${settings.brightness})`;
      this.media.style.transform = cropTransform(settings.crop);
      this.media.style.transformOrigin = '0 0';
      if (this.media instanceof HTMLVideoElement || this.media instanceof HTMLImageElement) {
        this.media.style.objectFit = settings.fit;
      }
    }
  }

  private setMedia(el: HTMLElement | null): void {
    this.stopDemo();
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.root.replaceChildren();
    this.media = el;
    if (el) this.root.appendChild(el);
    this.apply(this.settings);
  }

  /** 内蔵デモ背景(地球風のグラデーション+星+雲帯のアニメーション canvas)。 */
  showDemo(): void {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 720;
    canvas.className = 'superimpose-media';
    this.setMedia(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const stars = Array.from({ length: 160 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: Math.random() * 1.6 + 0.4,
    }));
    const start = performance.now();
    const draw = (now: number) => {
      const t = (now - start) / 1000;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#02040c';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#cfe4ff';
      for (const s of stars) {
        ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.7 + s.x * 20));
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // 地球: 下半分に大きな円弧、ゆっくり流れる雲帯。
      const cx = w / 2;
      const cy = h * 1.55;
      const radius = h * 1.25;
      const grad = ctx.createRadialGradient(cx, cy - radius, radius * 0.2, cx, cy, radius);
      grad.addColorStop(0, '#7ec8ff');
      grad.addColorStop(0.45, '#1d6fd1');
      grad.addColorStop(1, '#062a5e');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      for (let i = 0; i < 7; i++) {
        const y = h * 0.42 + i * h * 0.075;
        const offset = ((t * 14 * (1 + i * 0.13) + i * 173) % (w * 1.4)) - w * 0.2;
        ctx.beginPath();
        ctx.ellipse(offset, y, w * 0.22, h * 0.018, 0, 0, Math.PI * 2);
        ctx.ellipse(offset + w * 0.55, y + 6, w * 0.16, h * 0.014, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      this.demoRaf = requestAnimationFrame(draw);
    };
    this.demoRaf = requestAnimationFrame(draw);
  }

  private stopDemo(): void {
    if (this.demoRaf) cancelAnimationFrame(this.demoRaf);
    this.demoRaf = 0;
  }

  /** ローカルファイル(動画/画像)を背景にする。 */
  showFile(file: File): void {
    const url = URL.createObjectURL(file);
    if (file.type.startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'superimpose-media';
      img.src = url;
      this.setMedia(img);
      this.objectUrl = url;
      return;
    }
    const video = document.createElement('video');
    video.className = 'superimpose-media';
    video.src = url;
    video.autoplay = true;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    this.setMedia(video);
    this.objectUrl = url;
    void video.play().catch(() => {});
  }

  /** 埋め込みページ(YouTube 等)を背景にする。操作は受け付けない(ゲスト入力優先)。 */
  showEmbed(rawUrl: string): void {
    const iframe = document.createElement('iframe');
    iframe.className = 'superimpose-media';
    iframe.src = toEmbedUrl(rawUrl);
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    // dev サーバの COEP(require-corp)下でも埋め込めるようにする(Chrome)。
    // 本番(GitHub Pages)は COOP/COEP ヘッダ自体が無いので通常どおり読める。
    (iframe as HTMLIFrameElement & { credentialless?: boolean }).credentialless = true;
    this.setMedia(iframe);
  }

  /** 画面/ウィンドウ/タブのキャプチャを背景にする(要ユーザー操作+許可)。 */
  async showDisplayCapture(): Promise<void> {
    // 任意の窓をプログラムから名指しすることはできない(ブラウザの安全設計)。
    // できるのはピッカーの初期表示を「ウィンドウ」に寄せ、自タブを候補から
    // 外すことまでで、最終選択は必ずユーザーがピッカーで行う。
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'window' },
      audio: false,
      // Chrome 拡張: 自タブを候補から除外(合わせ鏡防止)。非対応ブラウザは無視する。
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions);
    this.showStream(stream);
  }

  /** カメラを背景にする(要許可)。 */
  async showCamera(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    this.showStream(stream);
  }

  /** キャプチャ/カメラのトラックが終わったときの通知先(main がトーストを出す)。 */
  onStreamEnded: (() => void) | null = null;

  private showStream(stream: MediaStream): void {
    const video = document.createElement('video');
    video.className = 'superimpose-media';
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    this.setMedia(video);
    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream === stream) this.onStreamEnded?.();
      });
    }
    void video.play().catch(() => {});
  }

  clear(): void {
    this.setMedia(null);
  }
}

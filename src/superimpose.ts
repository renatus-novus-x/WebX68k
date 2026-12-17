/**
 * スーパーインポーズの背景レイヤ。
 *
 * 前景(ゲスト画面)のキーイングは RGB565→RGBA 変換表(src/rgb565.ts)に
 * アルファとして焼き込まれ、#screen 自体が透明部分を持つ。背景はこの
 * レイヤが .stage 内で #screen の真下に置く DOM 要素であり、合成は
 * ブラウザのコンポジタが行う。背景ソースはカメラ(getUserMedia。
 * HDMI キャプチャ機器もカメラとして見える)をメインとし、画面/
 * ウインドウ/タブのキャプチャ(getDisplayMedia)を補助とする。
 * ウインドウキャプチャはマウスポインタが映像に焼き込まれ、Chrome は
 * cursor:'never' 指定に未対応なため、カーソル二重表示を避けたい場合は
 * カメラ/HDMI 入力が本命になる。
 */

export type SuperimposeFit = 'cover' | 'contain' | 'fill';

/** 背景ソース。'camera' は HDMI キャプチャ機器を含むカメラ入力。 */
export type SuperimposeSource = 'camera' | 'display';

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
  source: SuperimposeSource;
  /** 選択中のカメラの deviceId(空文字は既定デバイス)。 */
  cameraDeviceId: string;
  /** 背景の明るさ 0..1(CSS filter: brightness)。 */
  brightness: number;
  fit: SuperimposeFit;
  crop: SuperimposeCrop;
}

export const DEFAULT_SUPERIMPOSE: SuperimposeSettings = {
  enabled: false,
  source: 'camera',
  cameraDeviceId: '',
  brightness: 1,
  fit: 'cover',
  crop: { ...DEFAULT_CROP },
};

const STORAGE_KEY = 'webx68k.superimpose';

function cloneDefault(): SuperimposeSettings {
  return { ...DEFAULT_SUPERIMPOSE, crop: { ...DEFAULT_CROP } };
}

/** 保存済み設定を読む。カメラの許可はサイトに記憶されるが、
 * ウインドウキャプチャの許可は永続化されないため毎回選び直す。 */
export function loadSuperimposeSettings(): SuperimposeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefault();
    const parsed = JSON.parse(raw) as Partial<SuperimposeSettings>;
    // 旧版の保存値に残る余分なキーは拾わない。
    return {
      enabled: parsed.enabled ?? DEFAULT_SUPERIMPOSE.enabled,
      source: parsed.source === 'display' ? 'display' : 'camera',
      cameraDeviceId: parsed.cameraDeviceId ?? '',
      brightness: parsed.brightness ?? DEFAULT_SUPERIMPOSE.brightness,
      fit: parsed.fit ?? DEFAULT_SUPERIMPOSE.fit,
      crop: { ...DEFAULT_CROP, ...(parsed.crop ?? {}) },
    };
  } catch {
    return cloneDefault();
  }
}

export function saveSuperimposeSettings(settings: SuperimposeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 保存できなくても表示自体は続ける。
  }
}

export class SuperimposeBackground {
  private readonly root: HTMLDivElement;
  private media: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private settings: SuperimposeSettings = DEFAULT_SUPERIMPOSE;

  /** キャプチャのトラックが終わったときの通知先(main がトーストを出す)。 */
  onStreamEnded: (() => void) | null = null;

  constructor(stageEl: HTMLElement, screenCanvas: HTMLCanvasElement) {
    const root = document.createElement('div');
    root.id = 'superimpose-bg';
    root.setAttribute('aria-hidden', 'true');
    root.hidden = true;
    stageEl.insertBefore(root, screenCanvas);
    this.root = root;
  }

  /** 現在の背景メディア要素(スクリーンショット合成用)。 */
  get mediaElement(): HTMLVideoElement | null {
    return this.media;
  }

  apply(settings: SuperimposeSettings): void {
    this.settings = settings;
    this.root.hidden = !(settings.enabled && this.media !== null);
    if (this.media) {
      this.media.style.filter = `brightness(${settings.brightness})`;
      this.media.style.transform = cropTransform(settings.crop);
      this.media.style.transformOrigin = '0 0';
      this.media.style.objectFit = settings.fit;
    }
  }

  private attachStream(stream: MediaStream): void {
    const video = document.createElement('video');
    video.className = 'superimpose-media';
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
    }
    this.root.replaceChildren(video);
    this.media = video;
    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream === stream) this.onStreamEnded?.();
      });
    }
    this.apply(this.settings);
    void video.play().catch(() => {});
  }

  /**
   * カメラ(HDMI キャプチャ機器含む)を背景にする。実際に使われた
   * deviceId を返す(保存して次回の既定にするため)。
   * 保存済みデバイスが見つからない場合は既定デバイスへ落とす。
   * 音声は現時点では取り込まない(HDMI 音声は将来課題)。
   */
  async showCamera(deviceId: string): Promise<string> {
    const base: MediaTrackConstraints = {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 60 },
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: deviceId ? { ...base, deviceId: { exact: deviceId } } : base,
        audio: false,
      });
    } catch (err) {
      if (!deviceId || (err as DOMException)?.name !== 'OverconstrainedError') throw err;
      stream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false });
    }
    this.attachStream(stream);
    return stream.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId;
  }

  /** カメラデバイス一覧(ラベルは許可後にのみ入る)。 */
  async listCameras(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput');
  }

  /** カメラ許可が既に下りているか(起動時の自動開始の判定用)。 */
  async cameraPermissionGranted(): Promise<boolean> {
    try {
      const status = await navigator.permissions.query({
        name: 'camera' as PermissionName,
      });
      return status.state === 'granted';
    } catch {
      return false;
    }
  }

  /**
   * 画面/ウインドウ/タブのキャプチャを背景にする(要ユーザー操作+許可)。
   * 任意の窓をプログラムから名指しすることはできない(ブラウザの安全設計)。
   * できるのはピッカーの初期表示を「ウィンドウ」に寄せ、自タブを候補から
   * 外すことまでで、最終選択は必ずユーザーがピッカーで行う。
   */
  async showDisplayCapture(): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      // cursor:'never' はキャプチャ映像にマウスポインタを焼き込まない指定だが、
      // Chrome は未対応で無視する(2026-12-14 実機確認)。対応ブラウザ向けに残す。
      // Chrome では背景窓の矩形の外にポインタを置くのが回避策。
      video: { displaySurface: 'window', cursor: 'never' },
      audio: false,
      // Chrome 拡張: 自タブを候補から除外(合わせ鏡防止)。非対応ブラウザは無視する。
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions);
    this.attachStream(stream);
  }

  clear(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.root.replaceChildren();
    this.media = null;
    this.apply(this.settings);
  }
}

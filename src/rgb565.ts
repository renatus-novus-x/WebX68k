// RGB565 → ImageData(RGBA) の変換表(LUT)を作る。
//
// なぜ表にするのか: handleVideoRefresh() のピクセルごと4バイト書き変換を実測したところ、
// 768x512(約39万ピクセル)を毎フレーム変換するのに1回あたり約2.9msかかっており、
// 無制限速度モードの上限だけでなく通常モードの負荷にもなっていた。
// RGB565 は取りうる値が65536通りしかないため、あらかじめ全パターンを1回だけ計算して
// Uint32Array の表にしておけば、変換は「表を引いて1ピクセル1回書き」で済む。
//
// スーパーインポーズ(キーイング)も同じ表に焼き込む。RGB565 の全65536値について
// アルファを事前に決めておけるため、しきい値・柔らかさを持つ輝度キーでも
// フレームごとの追加コストはゼロになる(設定変更時に表を作り直すだけ)。
// 背景そのものは DOM 側(.stage 内の背景レイヤ)に置き、ブラウザのコンポジタに
// 合成させるので、背景が <video> でも <iframe> でもページ背景でも同じ経路で透ける。

/** キーイングの方式。'exact-black' は完全な黒だけ、'luma' は輝度しきい値+柔らかさ。 */
export type KeyingMode = 'exact-black' | 'luma';

export interface KeyingOptions {
  mode: KeyingMode;
  /** 輝度しきい値 0..1。これ以下の輝度は完全に透明(MPX68K の既定 0.03 に合わせる)。 */
  threshold: number;
  /** 柔らかさ 0..1。threshold から threshold+softness の間でアルファが 0→1 に遷移する。 */
  softness: number;
}

export const DEFAULT_KEYING: KeyingOptions = {
  mode: 'luma',
  threshold: 0.03,
  softness: 0.04,
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x <= edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** RGB888 1画素ぶんのアルファ(0..255)。keying が null なら常に不透明。 */
export function keyingAlpha(r: number, g: number, b: number, keying: KeyingOptions | null): number {
  if (!keying) return 255;
  if (keying.mode === 'exact-black') return r === 0 && g === 0 && b === 0 ? 0 : 255;
  const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return Math.round(255 * smoothstep(keying.threshold, keying.threshold + keying.softness, luma));
}

/**
 * RGB565 の1ピクセルを ImageData(RGBA) の32bit値へ変換する表を作る。
 *
 * 各要素は、ImageData のバイト列が [R, G, B, A] の順になるように、
 * Uint32Array 経由でまとめ書きしたときのバイト詰め方をエンディアンに応じて変える。
 */
export function buildRgb565Lut(
  littleEndian: boolean,
  keying: KeyingOptions | null = null,
): Uint32Array {
  const lut = new Uint32Array(65536);
  for (let px = 0; px < 65536; px++) {
    const r5 = (px >> 11) & 0x1f;
    const g6 = (px >> 5) & 0x3f;
    const b5 = px & 0x1f;
    const r = (r5 << 3) | (r5 >> 2);
    const g = (g6 << 2) | (g6 >> 4);
    const b = (b5 << 3) | (b5 >> 2);
    const a = keyingAlpha(r, g, b, keying);
    lut[px] = littleEndian
      ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
      : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
  }
  return lut;
}

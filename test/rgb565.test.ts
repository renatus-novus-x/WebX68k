// buildRgb565Lut() の網羅テスト。65536値すべてについて、LUTの中身が
// handleVideoRefresh() の正典の変換式(RGB565→RGBA)と一致することを確認する。
// 期待値はここで独立に計算し、LUT側の実装は呼び出さない。

import { describe, expect, it } from 'vitest';
import { buildRgb565Lut } from '../src/rgb565.ts';

describe('buildRgb565Lut', () => {
  it('リトルエンディアン: 全65536値でRGBAバイト列が正典の式と一致する', () => {
    const lut = buildRgb565Lut(true);
    expect(lut.length).toBe(65536);
    for (let px = 0; px < 65536; px++) {
      const r5 = (px >> 11) & 0x1f;
      const g6 = (px >> 5) & 0x3f;
      const b5 = px & 0x1f;
      const r = (r5 << 3) | (r5 >> 2);
      const g = (g6 << 2) | (g6 >> 4);
      const b = (b5 << 3) | (b5 >> 2);

      const v = lut[px];
      const byte0 = v & 0xff; // R
      const byte1 = (v >>> 8) & 0xff; // G
      const byte2 = (v >>> 16) & 0xff; // B
      const byte3 = (v >>> 24) & 0xff; // A

      expect(byte0).toBe(r);
      expect(byte1).toBe(g);
      expect(byte2).toBe(b);
      expect(byte3).toBe(255);
    }
  });

  it('ビッグエンディアン: 全65536値でRGBAバイト列が正典の式と一致する', () => {
    const lut = buildRgb565Lut(false);
    expect(lut.length).toBe(65536);
    for (let px = 0; px < 65536; px++) {
      const r5 = (px >> 11) & 0x1f;
      const g6 = (px >> 5) & 0x3f;
      const b5 = px & 0x1f;
      const r = (r5 << 3) | (r5 >> 2);
      const g = (g6 << 2) | (g6 >> 4);
      const b = (b5 << 3) | (b5 >> 2);

      const v = lut[px];
      const byte0 = (v >>> 24) & 0xff; // R
      const byte1 = (v >>> 16) & 0xff; // G
      const byte2 = (v >>> 8) & 0xff; // B
      const byte3 = v & 0xff; // A

      expect(byte0).toBe(r);
      expect(byte1).toBe(g);
      expect(byte2).toBe(b);
      expect(byte3).toBe(255);
    }
  });
});

import { keyingAlpha } from '../src/rgb565.ts';
import { toEmbedUrl } from '../src/superimpose.ts';

describe('キーイング付き LUT', () => {
  const alphaOf = (lut: Uint32Array, px: number) => (lut[px] >>> 24) & 0xff; // LE 前提

  it('exact-black: 黒だけ透明、それ以外は不透明', () => {
    const lut = buildRgb565Lut(true, { mode: 'exact-black', threshold: 0, softness: 0 });
    expect(alphaOf(lut, 0x0000)).toBe(0);
    expect(alphaOf(lut, 0x0001)).toBe(255); // 最も暗い青でも不透明
    expect(alphaOf(lut, 0xffff)).toBe(255);
  });

  it('luma: しきい値以下は透明、しきい値+柔らかさ以上は不透明、間は単調', () => {
    const keying = { mode: 'luma' as const, threshold: 0.03, softness: 0.04 };
    expect(keyingAlpha(0, 0, 0, keying)).toBe(0);
    expect(keyingAlpha(255, 255, 255, keying)).toBe(255);
    let prev = -1;
    for (let v = 0; v <= 255; v += 5) {
      const a = keyingAlpha(v, v, v, keying);
      expect(a).toBeGreaterThanOrEqual(prev);
      prev = a;
    }
    // RGB はキーイングの有無で変わらない(アルファだけが変わる)
    const plain = buildRgb565Lut(true);
    const keyed = buildRgb565Lut(true, keying);
    for (let px = 0; px < 65536; px += 257) {
      expect(keyed[px] & 0x00ffffff).toBe(plain[px] & 0x00ffffff);
    }
  });

  it('toEmbedUrl: YouTube watch URL を埋め込み URL に変換する', () => {
    expect(toEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toContain(
      'youtube-nocookie.com/embed/dQw4w9WgXcQ',
    );
    expect(toEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=3')).toContain('/embed/dQw4w9WgXcQ');
    expect(toEmbedUrl('https://example.com/page')).toBe('https://example.com/page');
  });
});

import { cropTransform } from '../src/superimpose.ts';

describe('cropTransform', () => {
  it('クロップなしは空文字', () => {
    expect(cropTransform({ top: 0, right: 0, bottom: 0, left: 0 })).toBe('');
  });
  it('上10%切り取りは縦に 1/0.9 倍して -10% 平行移動', () => {
    expect(cropTransform({ top: 10, right: 0, bottom: 0, left: 0 })).toBe(
      `scale(1, ${1 / 0.9}) translate(0%, -10%)`,
    );
  });
  it('対辺の合計が95%を超える指定は丸める', () => {
    const t = cropTransform({ top: 0, right: 90, bottom: 0, left: 90 });
    expect(t).toMatch(/^scale\(19\.99\d*, 1\)/);
  });
});

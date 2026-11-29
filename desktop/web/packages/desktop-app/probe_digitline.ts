// 探针：smoke_8b「matchDigitLine joins」失败归因——只跑数字段，不涉及横幅解析链。
// 若同样失败 ⇒ digitTemplates 现行实现与 smoke_8b 期望漂移（既有账），与 ADR-100 改动无关。
import { DigitMatcher, matchDigitLine } from './src/lib/digitTemplates';

const shapes = [
  [ // '0'
    0,255,255,255,255,255,255,0,0,0,
    255,0,0,0,0,0,0,255,0,0,
    255,0,0,0,0,0,0,255,0,0,
    255,0,0,0,0,0,0,255,0,0,
    255,0,0,0,0,0,0,255,0,0,
    255,0,0,0,0,0,0,255,0,0,
    0,255,255,255,255,255,255,0,0,0,
    0,0,0,0,0,0,0,0,0,0,
  ],
  [ // '2'
    0,0,0,0,0,0,0,0,0,0,
    0,255,255,255,255,255,255,0,0,0,
    0,0,0,0,0,0,0,255,0,0,
    0,0,0,0,0,0,255,0,0,0,
    0,0,0,0,0,255,0,0,0,0,
    0,0,0,0,255,0,0,0,0,0,
    0,0,0,255,0,0,0,0,0,0,
    0,255,255,255,255,255,255,0,0,0,
  ],
] as const;
const m = new DigitMatcher();
m.templates = shapes.map((s, i) => ({ label: i, w: 10, h: 8, gray: new Uint8Array([...s]) }));
const gray = new Uint8Array(30 * 16);
for (let y = 0; y < 8; y++) {
  gray.set(shapes[0].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 2);
  gray.set(shapes[1].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 16);
}
const seq = m.matchLineThreshold(gray, 30, 16, 96, 0.0).map(([d]) => d);
console.log('matchLineThreshold:', JSON.stringify(seq));
const line = matchDigitLine(m, gray, 30, 16);
console.log('matchDigitLine:', JSON.stringify(line), 'len:', line.length);
console.log(seq.length === 2 && seq[0] === 0 && seq[1] === 1 ? 'cut+match PASS' : 'cut+match FAIL');
console.log(line.length >= 2 ? 'joins PASS' : 'joins FAIL');

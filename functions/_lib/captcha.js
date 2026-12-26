// 自制的图片验证码：5×7 点阵字形 → 扭曲的矢量图形 + 干扰线/噪点，输出 SVG
// 字符集去掉了容易混淆的 I、L、O、0、1

const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...##', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..']
};

const CHARS = Object.keys(GLYPHS);
const COLORS = ['#93c5fd', '#fbbf24', '#f9a8d4', '#86efac', '#e2e8f0', '#c4b5fd', '#67e8f9'];

function randInt(max) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function pick(arr) {
  return arr[randInt(arr.length)];
}

export function generateCode(length = 4) {
  let code = '';
  for (let i = 0; i < length; i++) code += CHARS[randInt(CHARS.length)];
  return code;
}

export function renderCaptchaSvg(code) {
  const W = 300;
  const H = 60;
  const cell = 5; // 每个点阵格 5px → 单个字符 25 × 35

  const parts = [];
  // 宽度随容器自适应，高度固定 60px，窄屏上只会横向略微压缩，不会裁掉字符
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="60" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">');
  parts.push('<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#1a2742"/><stop offset="1" stop-color="#0c1527"/>' +
    '</linearGradient></defs>');
  parts.push('<rect width="' + W + '" height="' + H + '" fill="url(#bg)"/>');

  // 背景噪点
  for (let i = 0; i < 30; i++) {
    parts.push('<circle cx="' + randRange(2, W - 2).toFixed(1) + '" cy="' + randRange(2, H - 2).toFixed(1) +
      '" r="' + randRange(0.5, 1.5).toFixed(1) + '" fill="' + pick(COLORS) +
      '" opacity="' + randRange(0.12, 0.4).toFixed(2) + '"/>');
  }

  // 干扰曲线（画在字符下面）
  function noiseCurve(width) {
    const x0 = randRange(-8, 12);
    const x3 = W + randRange(-12, 8);
    const y0 = randRange(4, H - 4);
    const y3 = randRange(4, H - 4);
    return '<path d="M' + x0.toFixed(1) + ' ' + y0.toFixed(1) +
      ' C ' + randRange(0, W).toFixed(1) + ' ' + randRange(0, H).toFixed(1) + ', ' +
      randRange(0, W).toFixed(1) + ' ' + randRange(0, H).toFixed(1) + ', ' +
      x3.toFixed(1) + ' ' + y3.toFixed(1) + '" fill="none" stroke="' + pick(COLORS) +
      '" stroke-width="' + width.toFixed(1) + '" opacity="' + randRange(0.3, 0.6).toFixed(2) +
      '" stroke-linecap="round"/>';
  }
  for (let i = 0; i < 4; i++) parts.push(noiseCurve(randRange(1, 1.8)));

  // 字符
  const slot = (W - 24) / code.length;
  for (let i = 0; i < code.length; i++) {
    const rows = GLYPHS[code[i]];
    let d = '';
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (rows[r][c] === '#') {
          const x = c * cell;
          const y = r * cell;
          d += 'M' + x + ' ' + y + 'h' + cell + 'v' + cell + 'h-' + cell + 'z';
        }
      }
    }
    const cx = 12 + slot * (i + 0.5) + randRange(-3, 3);
    const cy = H / 2 + randRange(-4, 4);
    const rot = randRange(-22, 22).toFixed(1);
    const skew = randRange(-10, 10).toFixed(1);
    parts.push('<g transform="translate(' + cx.toFixed(1) + ',' + cy.toFixed(1) +
      ') rotate(' + rot + ') skewX(' + skew + ') translate(-12.5,-17.5)">' +
      '<path d="' + d + '" fill="' + pick(COLORS) + '"/></g>');
  }

  // 叠在字符上的干扰线
  for (let i = 0; i < 3; i++) parts.push(noiseCurve(randRange(1.1, 2.1)));

  // 前景小噪点
  for (let i = 0; i < 14; i++) {
    parts.push('<circle cx="' + randRange(2, W - 2).toFixed(1) + '" cy="' + randRange(2, H - 2).toFixed(1) +
      '" r="' + randRange(0.5, 1.2).toFixed(1) + '" fill="' + pick(COLORS) +
      '" opacity="' + randRange(0.25, 0.55).toFixed(2) + '"/>');
  }

  parts.push('</svg>');
  return parts.join('');
}

export function svgDataUrl(svg) {
  return 'data:image/svg+xml;base64,' + btoa(svg);
}

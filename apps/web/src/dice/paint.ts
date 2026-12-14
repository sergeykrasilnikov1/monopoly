// Orthographic rounded box. Flat faces, cylindrical bevels and spherical caps
// share the same three rotating axes. All drawing units are half a die.
type Vec = [number, number, number];
type Pen = CanvasRenderingContext2D;
type Finish = { light: string; body: string; shade: string; edge: string; ink: string; rim: string };
export const skins = {
  pearl: {
    name: "Жемчуг",
    light: "#ffffff",
    body: "#fff5d9",
    shade: "#cfa979",
    edge: "#846147",
    ink: "#1b2031",
    rim: "#fffaf0",
  },
  ruby: {
    name: "Рубин",
    light: "#ff9a9e",
    body: "#f52556",
    shade: "#960832",
    edge: "#50051f",
    ink: "#fff3d4",
    rim: "#ffac97",
  },
  lagoon: {
    name: "Лагуна",
    light: "#80fffb",
    body: "#0be3ce",
    shade: "#00798b",
    edge: "#00415e",
    ink: "#07293e",
    rim: "#ccfffb",
  },
  onyx: {
    name: "Оникс",
    light: "#7782a4",
    body: "#303550",
    shade: "#16162d",
    edge: "#050612",
    ink: "#ffd26b",
    rim: "#d7ad61",
  },
  plum: {
    name: "Аметист",
    light: "#ecbaff",
    body: "#a456ff",
    shade: "#5623b1",
    edge: "#250e5c",
    ink: "#fff4ff",
    rim: "#f1d3ff",
  },
};
export type Skin = keyof typeof skins;
const dots = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const faces = [
  [2, 0, 1, 1],
  [0, 1, 2, 2],
  [1, 2, 0, 3],
];
const half = Math.PI / 2;
const tilt = [
  [0, 0],
  [0, -half],
  [half, 0],
  [-half, 0],
  [0, half],
  [0, Math.PI],
];
const radius = 0.27,
  inset = 1 - radius;
const scale = (v: Vec, k: number): Vec => [v[0] * k, v[1] * k, v[2] * k];
const add = (u: Vec, v: Vec): Vec => [u[0] + v[0], u[1] + v[1], u[2] + v[2]];
function axes(x: number, y: number, z: number) {
  const a = Math.cos(x),
    b = Math.sin(x),
    c = Math.cos(y),
    d = Math.sin(y),
    e = Math.cos(z),
    f = Math.sin(z);
  return [
    [c * e, c * f, -d],
    [b * d * e - a * f, b * d * f + a * e, b * c],
    [a * d * e + b * f, a * d * f - b * e, a * c],
  ] as Vec[];
}

function pip(c: Pen, x: number, y: number, r: number, m: Finish) {
  c.beginPath();
  c.arc(x, y + 0.014, r + 0.012, 0, Math.PI * 2);
  c.fillStyle = m.rim;
  c.fill();
  const g = c.createLinearGradient(x, y - r, x, y + r);
  g.addColorStop(0, "#211126");
  g.addColorStop(0.29, m.ink);
  g.addColorStop(1, m.ink);
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fillStyle = g;
  c.fill();
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.strokeStyle = "#1c10194a";
  c.lineWidth = 0.018;
  c.stroke();
  c.beginPath();
  c.arc(x, y, r * 0.72, 0.27, 2.65);
  c.strokeStyle = "#ffffff55";
  c.lineWidth = 0.018;
  c.stroke();
}

function face(c: Pen, n: Vec, u: Vec, v: Vec, value: number, m: Finish, numeric: boolean) {
  if (n[2] < 0.012) return;
  c.save();
  c.transform(u[0], u[1], v[0], v[1], n[0], n[1]);
  if (numeric) {
    c.scale(0.01, 0.01);
    c.font = "800 " + (String(value).length >= 3 ? 69 : 100) + "px sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = m.ink;
    c.fillText(String(value), 0, 6, 150);
  } else {
    for (const p of dots[value - 1])
      pip(c, ((p % 3) - 1) * 0.54, (Math.floor(p / 3) - 1) * 0.54, value === 1 ? 0.246 : 0.15, m);
  }
  c.restore();
}

// A tiny material lookup per finish keeps lighting out of the per-pixel loop.
// It models a soft overhead strip, a warm key light and a cool reflected rim.
const finishes = new Map<Finish, Uint8ClampedArray>();
function lighting(m: Finish) {
  const cached = finishes.get(m);
  if (cached) return cached;
  const colors = new Uint8ClampedArray(256 * 256 * 3);
  const reflection = [190, 153, 255];
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const ramp = [rgb(m.edge), rgb(m.shade), rgb(m.body), rgb(m.light)];
  for (let i = 0; i < 65536; i++) {
    const x = ((i % 256) - 127.5) / 127.5,
      y = ((i >> 8) - 127.5) / 127.5;
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    const level = Math.min(2.999, Math.max(0, 0.83 + 1.65 * z - 0.96 * y - 0.31 * x));
    const j = Math.floor(level),
      t = level - j;
    const gloss =
      Math.exp(-13 * (x + 0.36) ** 2 - 105 * (y + 0.62) ** 2) * 0.97 +
      Math.exp(-220 * (x - 0.81) ** 2 - 11 * (y + 0.2) ** 2) * 0.57;
    const rim = 0.63 * (1 - z) ** 3;
    for (let k = 0; k < 3; k++) {
      const tone = ramp[j][k] * (1 - t) + ramp[j + 1][k] * t;
      colors[3 * i + k] = tone + (255 - tone) * gloss + rim * (reflection[k] - tone);
    }
  }
  finishes.set(m, colors);
  return colors;
}

// Intersect parallel camera rays with the rounded cube. Skip the empty space
// up to its bounding box, then only the rounded edges need extra steps.
let buffer: CanvasRenderingContext2D | null = null;
let image: ImageData;
function body(c: Pen, axis: Vec[], m: Finish, moving: boolean) {
  if (!buffer) buffer = document.createElement("canvas").getContext("2d");
  if (!buffer) return;
  const g = buffer;
  const width = moving ? 136 : Math.max(1, Math.min(320, Math.ceil(c.getTransform().a * 4.6)));
  if (!image || image.width !== width) {
    g.canvas.width = g.canvas.height = width;
    image = g.createImageData(width, width);
  }
  const data = image.data,
    light = lighting(m);
  const [[a, b, d], [e, f, h], [j, k, l]] = axis;
  const dx = 1 / (d || 1e-12),
    dy = 1 / (h || 1e-12),
    dz = 1 / (l || 1e-12);
  const step = 3.32 / width;
  for (let v = 0, idx = 0; v < width; v++) {
    const y = (v + 0.5 - width / 2) * step;
    for (let u = 0; u < width; u++, idx += 4) {
      const x = (u + 0.5 - width / 2) * step;
      const X = a * x + b * y,
        Y = e * x + f * y,
        Z = j * x + k * y;
      let depth = Math.min(Math.abs(dx) - X * dx, Math.abs(dy) - Y * dy, Math.abs(dz) - Z * dz);
      data[idx + 3] = 0;
      if (depth < -1.66) continue;
      for (let iter = 0; iter < 9; iter++) {
        const px = X + d * depth,
          py = Y + h * depth,
          pz = Z + l * depth;
        const nx = px - Math.max(-inset, Math.min(inset, px));
        const ny = py - Math.max(-inset, Math.min(inset, py));
        const nz = pz - Math.max(-inset, Math.min(inset, pz));
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        const distance = len - radius;
        if (distance < 0.0006 || (iter === 8 && distance < step * 0.45)) {
          const i = Math.min(255, Math.max(0, 128 + (123 * (a * nx + e * ny + j * nz)) / len + 3 * x)) | 0;
          const r = Math.min(255, Math.max(0, 128 + (123 * (b * nx + f * ny + k * nz)) / len + 3 * y)) | 0;
          const index = 3 * (i + 256 * r);
          data[idx] = light[index];
          data[idx + 1] = light[index + 1];
          data[idx + 2] = light[index + 2];
          data[idx + 3] = 255;
          break;
        }
        const slope = nx * d + ny * h + nz * l;
        if (slope <= 0) break;
        depth -= (distance * len) / slope;
      }
    }
  }
  g.putImageData(image, 0, 0);
  c.drawImage(g.canvas, -1.66, -1.66, 3.32, 3.32);
}

export function paintDie(c: Pen, skin: Skin, value: number, sides: number, spin: number, sign: number, angle: number) {
  const m = skins[skin];
  const numbered = sides !== 6 || value < 1 || value > 6;
  const result = numbered ? 1 : value;
  const [x, y] = tilt[result - 1];
  // Apply face alignment first so the result is always on the broad front face.
  const basis = axes(x, y, 0);
  const camera = axes(0.38 + spin, -0.42 * sign + spin * 0.74 * sign, angle + spin * 0.41 * sign);
  const axes3 = basis.map(([i, j, k]) => add(add(scale(camera[0], i), scale(camera[1], j)), scale(camera[2], k)));
  body(c, axes3, m, spin !== 0);
  for (const [i, j, k, num] of faces) {
    const s = axes3[i][2] >= 0 ? 1 : -1;
    const n = scale(axes3[i], s);
    const label = s > 0 ? num : 7 - num;
    const number = label === 1 ? value : 1 + ((Math.abs(value) + label - 2) % sides);
    face(c, n, scale(axes3[j], s), axes3[k], numbered ? number : label, m, numbered);
  }
}

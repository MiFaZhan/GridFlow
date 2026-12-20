import crypto from 'node:crypto'
import zlib from 'node:zlib'
import type {
  SliderCaptchaChallengeDTO,
  SliderCaptchaTrailPoint,
  SliderCaptchaVerifyResultDTO
} from '@proj-manager/shared'

export const CAPTCHA_CANVAS_WIDTH = 320
export const CAPTCHA_CANVAS_HEIGHT = 160
export const CAPTCHA_PUZZLE_SIZE = 64
export const CAPTCHA_TOLERANCE_PX = 5

const CORE_MARGIN = 11
const CORE_SIZE = CAPTCHA_PUZZLE_SIZE - CORE_MARGIN * 2 // 42
const TAB_RADIUS = 7.5
const TARGET_X_MIN = 92
const TARGET_X_MAX = CAPTCHA_CANVAS_WIDTH - CAPTCHA_PUZZLE_SIZE - 18 // 238
const TARGET_Y_MIN = 18
const TARGET_Y_MAX = CAPTCHA_CANVAS_HEIGHT - CAPTCHA_PUZZLE_SIZE - 18 // 78

const CHALLENGE_TTL_MS = 120_000
const TOKEN_TTL_MS = 60_000
const MAX_CHALLENGES = 5000
const MAX_TOKENS = 5000
const MIN_DURATION_MS = 180
const MAX_DURATION_MS = 25_000

interface Rgb {
  r: number
  g: number
  b: number
}

interface Palette {
  skyTop: Rgb
  skyMid: Rgb
  skyBottom: Rgb
  hillBack: Rgb
  hillMid: Rgb
  hillFront: Rgb
  glowA: Rgb
  glowB: Rgb
  accentA: Rgb
  accentB: Rgb
}

const PALETTES: readonly Palette[] = [
  // 极光紫蓝
  {
    skyTop: { r: 24, g: 24, b: 68 },
    skyMid: { r: 67, g: 56, b: 202 },
    skyBottom: { r: 129, g: 140, b: 248 },
    hillBack: { r: 49, g: 46, b: 129 },
    hillMid: { r: 30, g: 27, b: 75 },
    hillFront: { r: 23, g: 20, b: 56 },
    glowA: { r: 251, g: 146, b: 60 },
    glowB: { r: 253, g: 230, b: 138 },
    accentA: { r: 196, g: 181, b: 253 },
    accentB: { r: 251, g: 191, b: 36 }
  },
  // 深海青绿
  {
    skyTop: { r: 15, g: 23, b: 42 },
    skyMid: { r: 15, g: 118, b: 110 },
    skyBottom: { r: 45, g: 212, b: 191 },
    hillBack: { r: 17, g: 94, b: 89 },
    hillMid: { r: 19, g: 78, b: 74 },
    hillFront: { r: 15, g: 47, b: 52 },
    glowA: { r: 253, g: 224, b: 71 },
    glowB: { r: 94, g: 234, b: 212 },
    accentA: { r: 245, g: 158, b: 11 },
    accentB: { r: 153, g: 246, b: 228 }
  },
  // 落日珊瑚
  {
    skyTop: { r: 46, g: 16, b: 52 },
    skyMid: { r: 157, g: 23, b: 77 },
    skyBottom: { r: 251, g: 146, b: 60 },
    hillBack: { r: 124, g: 45, b: 78 },
    hillMid: { r: 80, g: 24, b: 62 },
    hillFront: { r: 42, g: 17, b: 45 },
    glowA: { r: 254, g: 240, b: 138 },
    glowB: { r: 253, g: 186, b: 116 },
    accentA: { r: 244, g: 114, b: 182 },
    accentB: { r: 254, g: 215, b: 170 }
  },
  // 晴空松林
  {
    skyTop: { r: 23, g: 37, b: 84 },
    skyMid: { r: 37, g: 99, b: 235 },
    skyBottom: { r: 125, g: 211, b: 252 },
    hillBack: { r: 30, g: 64, b: 175 },
    hillMid: { r: 29, g: 78, b: 137 },
    hillFront: { r: 15, g: 52, b: 96 },
    glowA: { r: 255, g: 237, b: 213 },
    glowB: { r: 167, g: 139, b: 250 },
    accentA: { r: 52, g: 211, b: 153 },
    accentB: { r: 253, g: 224, b: 71 }
  },
  // 几何暗夜（呼应登录页角色色板）
  {
    skyTop: { r: 24, g: 24, b: 32 },
    skyMid: { r: 76, g: 48, b: 168 },
    skyBottom: { r: 108, g: 63, b: 245 },
    hillBack: { r: 54, g: 41, b: 112 },
    hillMid: { r: 37, g: 37, b: 48 },
    hillFront: { r: 24, g: 24, b: 30 },
    glowA: { r: 255, g: 155, b: 107 },
    glowB: { r: 242, g: 201, b: 76 },
    accentA: { r: 255, g: 155, b: 107 },
    accentB: { r: 56, g: 189, b: 248 }
  }
]

/* ---------------- Pure Node PNG Encoder (Zero Native Deps) ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const len = data.length
  const chunk = Buffer.allocUnsafe(12 + len)
  chunk.writeUInt32BE(len, 0)
  chunk.write(type, 4, 4, 'ascii')
  chunk.set(data, 8)
  const crc = crc32(chunk.subarray(4, 8 + len))
  chunk.writeUInt32BE(crc, 8 + len)
  return chunk
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function encodeRgbaToPng(width: number, height: number, rgba: Uint8ClampedArray): Buffer {
  const ihdr = Buffer.allocUnsafe(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = Buffer.allocUnsafe((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter type: None
    const srcStart = y * stride
    raw.set(rgba.subarray(srcStart, srcStart + stride), rowStart + 1)
  }

  const compressed = zlib.deflateSync(raw, { level: 3 })
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
}

/* ---------------- Procedural Artwork & Jigsaw Rasterizer ---------------- */

type TabDir = -1 | 0 | 1

interface JigsawShape {
  top: TabDir
  right: TabDir
  bottom: TabDir
  left: TabDir
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: lerp(a.r, b.r, t),
    g: lerp(a.g, b.g, t),
    b: lerp(a.b, b.b, t)
  }
}

function blendPixel(
  buf: Uint8ClampedArray,
  idx: number,
  r: number,
  g: number,
  b: number,
  alpha: number
) {
  if (alpha <= 0) return
  if (alpha >= 1) {
    buf[idx] = clampByte(r)
    buf[idx + 1] = clampByte(g)
    buf[idx + 2] = clampByte(b)
    buf[idx + 3] = 255
    return
  }
  const inv = 1 - alpha
  buf[idx] = clampByte(buf[idx] * inv + r * alpha)
  buf[idx + 1] = clampByte(buf[idx + 1] * inv + g * alpha)
  buf[idx + 2] = clampByte(buf[idx + 2] * inv + b * alpha)
  buf[idx + 3] = 255
}

function randomJigsawShape(exclude?: JigsawShape): JigsawShape {
  const dirs: TabDir[] = [-1, 0, 1]
  for (let attempt = 0; attempt < 12; attempt++) {
    const shape: JigsawShape = {
      top: dirs[crypto.randomInt(dirs.length)],
      right: dirs[crypto.randomInt(dirs.length)],
      bottom: dirs[crypto.randomInt(dirs.length)],
      left: dirs[crypto.randomInt(dirs.length)]
    }
    const nonFlat = [shape.top, shape.right, shape.bottom, shape.left].filter((d) => d !== 0).length
    const hasOutward =
      shape.top === 1 || shape.right === 1 || shape.bottom === 1 || shape.left === 1
    if (nonFlat < 2 || !hasOutward) continue
    if (
      exclude &&
      shape.top === exclude.top &&
      shape.right === exclude.right &&
      shape.bottom === exclude.bottom &&
      shape.left === exclude.left
    ) {
      continue
    }
    return shape
  }
  return { top: 1, right: -1, bottom: 0, left: 1 }
}

/** 判断局部坐标 (lx, ly) 是否落在 64x64 拼图轮廓内 */
function isPointInJigsaw(lx: number, ly: number, shape: JigsawShape): boolean {
  const min = CORE_MARGIN
  const max = CORE_MARGIN + CORE_SIZE
  const mid = CORE_MARGIN + CORE_SIZE / 2
  const r = TAB_RADIUS
  const r2 = r * r
  const cornerR = 4.5
  const neckOffset = 2.4

  // 圆角主方块
  let insideCore = lx >= min && lx <= max && ly >= min && ly <= max
  if (insideCore) {
    if (lx < min + cornerR && ly < min + cornerR) {
      const dx = lx - (min + cornerR)
      const dy = ly - (min + cornerR)
      insideCore = dx * dx + dy * dy <= cornerR * cornerR
    } else if (lx > max - cornerR && ly < min + cornerR) {
      const dx = lx - (max - cornerR)
      const dy = ly - (min + cornerR)
      insideCore = dx * dx + dy * dy <= cornerR * cornerR
    } else if (lx < min + cornerR && ly > max - cornerR) {
      const dx = lx - (min + cornerR)
      const dy = ly - (max - cornerR)
      insideCore = dx * dx + dy * dy <= cornerR * cornerR
    } else if (lx > max - cornerR && ly > max - cornerR) {
      const dx = lx - (max - cornerR)
      const dy = ly - (max - cornerR)
      insideCore = dx * dx + dy * dy <= cornerR * cornerR
    }
  }

  let inside = insideCore

  // 顶部凹凸耳
  if (shape.top !== 0) {
    const cy = shape.top === 1 ? min - (r - neckOffset) : min + (r - neckOffset)
    const dist2 = (lx - mid) * (lx - mid) + (ly - cy) * (ly - cy)
    if (shape.top === 1 && dist2 <= r2) inside = true
    if (shape.top === -1 && dist2 <= r2) inside = false
  }
  // 右侧凹凸耳
  if (shape.right !== 0) {
    const cx = shape.right === 1 ? max + (r - neckOffset) : max - (r - neckOffset)
    const dist2 = (lx - cx) * (lx - cx) + (ly - mid) * (ly - mid)
    if (shape.right === 1 && dist2 <= r2) inside = true
    if (shape.right === -1 && dist2 <= r2) inside = false
  }
  // 底部凹凸耳
  if (shape.bottom !== 0) {
    const cy = shape.bottom === 1 ? max + (r - neckOffset) : max - (r - neckOffset)
    const dist2 = (lx - mid) * (lx - mid) + (ly - cy) * (ly - cy)
    if (shape.bottom === 1 && dist2 <= r2) inside = true
    if (shape.bottom === -1 && dist2 <= r2) inside = false
  }
  // 左侧凹凸耳
  if (shape.left !== 0) {
    const cx = shape.left === 1 ? min - (r - neckOffset) : min + (r - neckOffset)
    const dist2 = (lx - cx) * (lx - cx) + (ly - mid) * (ly - mid)
    if (shape.left === 1 && dist2 <= r2) inside = true
    if (shape.left === -1 && dist2 <= r2) inside = false
  }

  return inside
}

/** 2x2 超采样抗锯齿拼图蒙版（值域 0..1） */
function buildJigsawMask(shape: JigsawShape): Float32Array {
  const mask = new Float32Array(CAPTCHA_PUZZLE_SIZE * CAPTCHA_PUZZLE_SIZE)
  const offsets = [0.25, 0.75]
  for (let y = 0; y < CAPTCHA_PUZZLE_SIZE; y++) {
    for (let x = 0; x < CAPTCHA_PUZZLE_SIZE; x++) {
      let hits = 0
      for (const oy of offsets) {
        for (const ox of offsets) {
          if (isPointInJigsaw(x + ox, y + oy, shape)) hits++
        }
      }
      mask[y * CAPTCHA_PUZZLE_SIZE + x] = hits / 4
    }
  }
  return mask
}

function drawProceduralBackground(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4)
  const palette = PALETTES[crypto.randomInt(PALETTES.length)]
  const tilt = (crypto.randomInt(60) - 30) / 100

  // 1. 平滑三段渐变底色
  for (let y = 0; y < height; y++) {
    const ny = y / (height - 1)
    for (let x = 0; x < width; x++) {
      const nx = x / (width - 1)
      const t = Math.max(0, Math.min(1, ny * 0.85 + nx * tilt * 0.35 + 0.05))
      const c =
        t < 0.52
          ? lerpRgb(palette.skyTop, palette.skyMid, t / 0.52)
          : lerpRgb(palette.skyMid, palette.skyBottom, (t - 0.52) / 0.48)
      const idx = (y * width + x) * 4
      rgba[idx] = clampByte(c.r)
      rgba[idx + 1] = clampByte(c.g)
      rgba[idx + 2] = clampByte(c.b)
      rgba[idx + 3] = 255
    }
  }

  // 2. 柔和光斑（2 个径向渐变圆）
  const glows = [
    {
      cx: crypto.randomInt(50, width - 50),
      cy: crypto.randomInt(20, Math.floor(height * 0.6)),
      r: crypto.randomInt(44, 76),
      color: palette.glowA,
      alpha: 0.42
    },
    {
      cx: crypto.randomInt(40, width - 40),
      cy: crypto.randomInt(30, Math.floor(height * 0.72)),
      r: crypto.randomInt(36, 68),
      color: palette.glowB,
      alpha: 0.3
    }
  ]

  for (const g of glows) {
    const x0 = Math.max(0, Math.floor(g.cx - g.r))
    const x1 = Math.min(width - 1, Math.ceil(g.cx + g.r))
    const y0 = Math.max(0, Math.floor(g.cy - g.r))
    const y1 = Math.min(height - 1, Math.ceil(g.cy + g.r))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - g.cx, y - g.cy) / g.r
        if (d >= 1) continue
        const falloff = (1 - d) * (1 - d) * g.alpha
        blendPixel(rgba, (y * width + x) * 4, g.color.r, g.color.g, g.color.b, falloff)
      }
    }
  }

  // 3. 几何装饰环与圆片（提供清晰视觉锚点，便于人眼轻松对齐拼图）
  const circles = Array.from({ length: 7 }, (_, i) => ({
    cx: crypto.randomInt(20, width - 20),
    cy: crypto.randomInt(16, height - 16),
    r: crypto.randomInt(10, 32),
    ring: i % 2 === 0,
    color: i % 3 === 0 ? palette.accentA : i % 3 === 1 ? palette.accentB : palette.glowB,
    alpha: i % 2 === 0 ? 0.32 : 0.22
  }))

  for (const c of circles) {
    const x0 = Math.max(0, Math.floor(c.cx - c.r - 2))
    const x1 = Math.min(width - 1, Math.ceil(c.cx + c.r + 2))
    const y0 = Math.max(0, Math.floor(c.cy - c.r - 2))
    const y1 = Math.min(height - 1, Math.ceil(c.cy + c.r + 2))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - c.cx, y - c.cy)
        let coverage = 0
        if (c.ring) {
          const ringDist = Math.abs(d - c.r)
          if (ringDist < 2.4) coverage = Math.max(0, 1 - ringDist / 2.4)
        } else if (d < c.r + 1) {
          coverage = Math.max(0, Math.min(1, c.r + 1 - d))
        }
        if (coverage > 0) {
          blendPixel(rgba, (y * width + x) * 4, c.color.r, c.color.g, c.color.b, coverage * c.alpha)
        }
      }
    }
  }

  // 4. 三层起伏波浪山峦剪影
  const layers = [
    {
      baseY: height * (0.52 + crypto.randomInt(0, 10) / 100),
      amp1: 14 + crypto.randomInt(0, 8),
      freq1: 0.016 + crypto.randomInt(0, 6) / 1000,
      phase1: crypto.randomInt(0, 628) / 100,
      amp2: 6 + crypto.randomInt(0, 6),
      freq2: 0.036,
      phase2: crypto.randomInt(0, 628) / 100,
      color: palette.hillBack,
      alpha: 0.78
    },
    {
      baseY: height * (0.68 + crypto.randomInt(0, 8) / 100),
      amp1: 11 + crypto.randomInt(0, 7),
      freq1: 0.02 + crypto.randomInt(0, 7) / 1000,
      phase1: crypto.randomInt(0, 628) / 100,
      amp2: 5 + crypto.randomInt(0, 5),
      freq2: 0.044,
      phase2: crypto.randomInt(0, 628) / 100,
      color: palette.hillMid,
      alpha: 0.88
    },
    {
      baseY: height * (0.82 + crypto.randomInt(0, 6) / 100),
      amp1: 8 + crypto.randomInt(0, 6),
      freq1: 0.024 + crypto.randomInt(0, 8) / 1000,
      phase1: crypto.randomInt(0, 628) / 100,
      amp2: 4,
      freq2: 0.052,
      phase2: crypto.randomInt(0, 628) / 100,
      color: palette.hillFront,
      alpha: 0.94
    }
  ]

  for (const layer of layers) {
    for (let x = 0; x < width; x++) {
      const ridgeY =
        layer.baseY +
        Math.sin(x * layer.freq1 + layer.phase1) * layer.amp1 +
        Math.cos(x * layer.freq2 + layer.phase2) * layer.amp2
      const startY = Math.max(0, Math.floor(ridgeY - 1))
      for (let y = startY; y < height; y++) {
        const edge = Math.max(0, Math.min(1, y - ridgeY + 0.5))
        if (edge <= 0) continue
        const depthFade = 1 - ((y - ridgeY) / height) * 0.25
        blendPixel(
          rgba,
          (y * width + x) * 4,
          layer.color.r * depthFade,
          layer.color.g * depthFade,
          layer.color.b * depthFade,
          edge * layer.alpha
        )
      }
    }
  }

  // 5. 细微装饰曲线与胶片颗粒（提升防脚本边缘提取能力）
  const wavePhase = crypto.randomInt(0, 628) / 100
  const waveBaseY = crypto.randomInt(26, Math.floor(height * 0.58))
  for (let x = 0; x < width; x++) {
    const cy = waveBaseY + Math.sin(x * 0.028 + wavePhase) * 18
    for (let dy = -2; dy <= 2; dy++) {
      const py = Math.round(cy) + dy
      if (py < 0 || py >= height) continue
      const dist = Math.abs(py - cy)
      if (dist < 1.35) {
        blendPixel(rgba, (py * width + x) * 4, 255, 255, 255, (1 - dist / 1.35) * 0.24)
      }
    }
  }

  // 轻量确定性哈希微噪点（快速，无额外随机数调用开销）
  let seed = crypto.randomInt(1, 0x7fffffff)
  for (let i = 0; i < rgba.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const delta = ((seed >>> 24) % 9) - 4
    rgba[i] = clampByte(rgba[i] + delta)
    rgba[i + 1] = clampByte(rgba[i + 1] + delta)
    rgba[i + 2] = clampByte(rgba[i + 2] + delta)
  }

  return rgba
}

function isMaskEdge(mask: Float32Array, x: number, y: number): boolean {
  const s = CAPTCHA_PUZZLE_SIZE
  const self = mask[y * s + x]
  if (self < 0.5) return false
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || nx >= s || ny < 0 || ny >= s) return true
      if (mask[ny * s + nx] < 0.5) return true
    }
  }
  return false
}

function renderCaptchaImages(targetX: number, puzzleY: number): {
  backgroundImage: string
  puzzleImage: string
} {
  const bg = drawProceduralBackground(CAPTCHA_CANVAS_WIDTH, CAPTCHA_CANVAS_HEIGHT)
  const shape = randomJigsawShape()
  const mask = buildJigsawMask(shape)

  const puzzleRgba = new Uint8ClampedArray(CAPTCHA_PUZZLE_SIZE * CAPTCHA_PUZZLE_SIZE * 4)

  // 1. 先从干净原图裁出拼图块（含轻微提亮、清晰高光边与柔和外投影）
  for (let ly = 0; ly < CAPTCHA_PUZZLE_SIZE; ly++) {
    for (let lx = 0; lx < CAPTCHA_PUZZLE_SIZE; lx++) {
      const m = mask[ly * CAPTCHA_PUZZLE_SIZE + lx]
      const dstIdx = (ly * CAPTCHA_PUZZLE_SIZE + lx) * 4
      if (m > 0) {
        const bgIdx = ((puzzleY + ly) * CAPTCHA_CANVAS_WIDTH + (targetX + lx)) * 4
        let r = bg[bgIdx] * 1.06 + 6
        let g = bg[bgIdx + 1] * 1.06 + 6
        let b = bg[bgIdx + 2] * 1.06 + 6

        if (isMaskEdge(mask, lx, ly)) {
          r = lerp(r, 255, 0.82)
          g = lerp(g, 255, 0.82)
          b = lerp(b, 255, 0.82)
        }

        puzzleRgba[dstIdx] = clampByte(r)
        puzzleRgba[dstIdx + 1] = clampByte(g)
        puzzleRgba[dstIdx + 2] = clampByte(b)
        puzzleRgba[dstIdx + 3] = clampByte(m * 255)
      } else {
        // 外部微阴影：检查左上方 2px 处是否属于拼图实体
        const sx = lx - 1
        const sy = ly - 2
        if (sx >= 0 && sy >= 0) {
          const shadowMask = mask[sy * CAPTCHA_PUZZLE_SIZE + sx]
          if (shadowMask > 0.2) {
            puzzleRgba[dstIdx] = 15
            puzzleRgba[dstIdx + 1] = 23
            puzzleRgba[dstIdx + 2] = 42
            puzzleRgba[dstIdx + 3] = clampByte(shadowMask * 115)
          }
        }
      }
    }
  }

  // 2. 在底图渲染一个不同形状、低对比度的干扰影子（距离目标 ≥ 72px），干扰单纯最暗矩形脚本，但不影响人眼识别
  const decoyShape = randomJigsawShape(shape)
  const decoyMask = buildJigsawMask(decoyShape)
  const decoyX =
    targetX >= 170
      ? crypto.randomInt(TARGET_X_MIN - 24, targetX - 72)
      : crypto.randomInt(targetX + 72, Math.max(targetX + 73, CAPTCHA_CANVAS_WIDTH - CAPTCHA_PUZZLE_SIZE - 8))
  const decoyY = Math.max(
    TARGET_Y_MIN,
    Math.min(TARGET_Y_MAX, puzzleY + (puzzleY > 48 ? -16 : 16))
  )

  if (decoyX >= 8 && decoyX + CAPTCHA_PUZZLE_SIZE <= CAPTCHA_CANVAS_WIDTH - 4) {
    for (let ly = 0; ly < CAPTCHA_PUZZLE_SIZE; ly++) {
      for (let lx = 0; lx < CAPTCHA_PUZZLE_SIZE; lx++) {
        const m = decoyMask[ly * CAPTCHA_PUZZLE_SIZE + lx]
        if (m <= 0) continue
        const bgIdx = ((decoyY + ly) * CAPTCHA_CANVAS_WIDTH + (decoyX + lx)) * 4
        blendPixel(bg, bgIdx, 15, 23, 42, m * 0.24)
      }
    }
  }

  // 3. 在底图目标位置压印真实缺口（暗化凹槽 + 内阴影 + 清晰内描边）
  for (let ly = 0; ly < CAPTCHA_PUZZLE_SIZE; ly++) {
    for (let lx = 0; lx < CAPTCHA_PUZZLE_SIZE; lx++) {
      const m = mask[ly * CAPTCHA_PUZZLE_SIZE + lx]
      if (m <= 0) continue
      const bgIdx = ((puzzleY + ly) * CAPTCHA_CANVAS_WIDTH + (targetX + lx)) * 4
      // 凹槽暗底
      blendPixel(bg, bgIdx, 10, 14, 28, m * 0.62)

      // 左上角内投影
      const upInside = ly >= 2 ? mask[(ly - 2) * CAPTCHA_PUZZLE_SIZE + lx] : 0
      const leftInside = lx >= 2 ? mask[ly * CAPTCHA_PUZZLE_SIZE + (lx - 2)] : 0
      if (m > 0.5 && (upInside < 0.5 || leftInside < 0.5)) {
        blendPixel(bg, bgIdx, 0, 0, 0, 0.35)
      }

      // 细白描边，增强视觉辨识
      if (isMaskEdge(mask, lx, ly)) {
        blendPixel(bg, bgIdx, 255, 255, 255, 0.48)
      }
    }
  }

  const bgPng = encodeRgbaToPng(CAPTCHA_CANVAS_WIDTH, CAPTCHA_CANVAS_HEIGHT, bg)
  const puzzlePng = encodeRgbaToPng(CAPTCHA_PUZZLE_SIZE, CAPTCHA_PUZZLE_SIZE, puzzleRgba)

  return {
    backgroundImage: `data:image/png;base64,${bgPng.toString('base64')}`,
    puzzleImage: `data:image/png;base64,${puzzlePng.toString('base64')}`
  }
}

/* ---------------- Challenge / Behavioral Verification Service ---------------- */

interface StoredChallenge {
  targetX: number
  puzzleY: number
  expiresAt: number
}

interface StoredPassToken {
  expiresAt: number
}

export interface SliderCaptchaVerifyFailure {
  ok: false
  code: 'CAPTCHA_EXPIRED' | 'CAPTCHA_MISMATCH' | 'CAPTCHA_BEHAVIOR_INVALID'
  message: string
}

export interface SliderCaptchaVerifySuccess {
  ok: true
  result: SliderCaptchaVerifyResultDTO
}

export type SliderCaptchaVerifyOutcome = SliderCaptchaVerifySuccess | SliderCaptchaVerifyFailure

export interface SliderCaptchaServiceOptions {
  now?: () => number
  challengeTtlMs?: number
  tokenTtlMs?: number
  tolerancePx?: number
}

function isHumanLikeTrail(
  submittedX: number,
  durationMs: number,
  trail: SliderCaptchaTrailPoint[]
): boolean {
  if (!Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
    return false
  }
  if (!Array.isArray(trail) || trail.length < 4) {
    return false
  }

  // 验证起点、终点与时间单调性
  const first = trail[0]
  const last = trail[trail.length - 1]
  if (first.x > 30 || Math.abs(last.x - submittedX) > 10) {
    return false
  }

  let prevT = -1
  let maxSingleJump = 0
  const dxList: number[] = []
  const dtList: number[] = []
  let yVarianceCount = 0

  for (let i = 0; i < trail.length; i++) {
    const pt = trail[i]
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.t)) {
      return false
    }
    if (pt.t < prevT || pt.t > durationMs + 1000) {
      return false
    }
    prevT = pt.t

    if (i > 0) {
      const prev = trail[i - 1]
      const dx = pt.x - prev.x
      const dt = pt.t - prev.t
      if (Math.abs(dx) > maxSingleJump) maxSingleJump = Math.abs(dx)
      dxList.push(Math.round(dx * 10) / 10)
      dtList.push(Math.round(dt))
      if (Math.abs(pt.y - first.y) >= 0.5) yVarianceCount++
    }
  }

  // 拦截单步瞬移脚本（短轨迹一步跳过绝大部分距离）
  if (submittedX >= 60 && trail.length < 6 && maxSingleJump > submittedX * 0.85) {
    return false
  }

  // 拦截完全等步长 + 等时间间隔 + 零纵轴抖动的纯合成线性脚本
  if (trail.length >= 8 && yVarianceCount === 0) {
    const uniqueDx = new Set(dxList)
    const uniqueDt = new Set(dtList)
    if (uniqueDx.size <= 1 && uniqueDt.size <= 1) {
      return false
    }
  }

  return true
}

export class SliderCaptchaService {
  private readonly challenges = new Map<string, StoredChallenge>()
  private readonly passTokens = new Map<string, StoredPassToken>()
  private readonly now: () => number
  private readonly challengeTtlMs: number
  private readonly tokenTtlMs: number
  private readonly tolerancePx: number

  constructor(options: SliderCaptchaServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.challengeTtlMs = options.challengeTtlMs ?? CHALLENGE_TTL_MS
    this.tokenTtlMs = options.tokenTtlMs ?? TOKEN_TTL_MS
    this.tolerancePx = options.tolerancePx ?? CAPTCHA_TOLERANCE_PX
  }

  private pruneExpired(): void {
    const ts = this.now()
    for (const [id, item] of this.challenges) {
      if (item.expiresAt <= ts) this.challenges.delete(id)
    }
    for (const [token, item] of this.passTokens) {
      if (item.expiresAt <= ts) this.passTokens.delete(token)
    }
  }

  private enforceCap<T>(map: Map<string, T>, max: number): void {
    while (map.size >= max) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  /** 生成一次新的滑块拼图挑战（targetX 仅保留在服务端） */
  createChallenge(fixedCoords?: { targetX?: number; puzzleY?: number }): SliderCaptchaChallengeDTO {
    this.pruneExpired()
    this.enforceCap(this.challenges, MAX_CHALLENGES)

    const targetX =
      fixedCoords?.targetX !== undefined
        ? fixedCoords.targetX
        : crypto.randomInt(TARGET_X_MIN, TARGET_X_MAX + 1)
    const puzzleY =
      fixedCoords?.puzzleY !== undefined
        ? fixedCoords.puzzleY
        : crypto.randomInt(TARGET_Y_MIN, TARGET_Y_MAX + 1)

    const captchaId = crypto.randomBytes(18).toString('base64url')
    const { backgroundImage, puzzleImage } = renderCaptchaImages(targetX, puzzleY)

    this.challenges.set(captchaId, {
      targetX,
      puzzleY,
      expiresAt: this.now() + this.challengeTtlMs
    })

    return {
      captchaId,
      width: CAPTCHA_CANVAS_WIDTH,
      height: CAPTCHA_CANVAS_HEIGHT,
      puzzleWidth: CAPTCHA_PUZZLE_SIZE,
      puzzleHeight: CAPTCHA_PUZZLE_SIZE,
      puzzleY,
      backgroundImage,
      puzzleImage,
      expiresInSec: Math.round(this.challengeTtlMs / 1000)
    }
  }

  /**
   * 校验滑块拖动结果：
   * 无论成功或失败，captchaId 校验一次后立即作废，防止针对同一张图二分试探坐标。
   */
  verifyChallenge(input: {
    captchaId: string
    x: number
    durationMs: number
    trail: SliderCaptchaTrailPoint[]
  }): SliderCaptchaVerifyOutcome {
    const challenge = this.challenges.get(input.captchaId)
    this.challenges.delete(input.captchaId)

    const ts = this.now()
    if (!challenge || challenge.expiresAt <= ts) {
      return {
        ok: false,
        code: 'CAPTCHA_EXPIRED',
        message: '验证已过期，请重新拖动拼图'
      }
    }

    if (!isHumanLikeTrail(input.x, input.durationMs, input.trail)) {
      return {
        ok: false,
        code: 'CAPTCHA_BEHAVIOR_INVALID',
        message: '操作行为异常，请手动拖动滑块完成拼图'
      }
    }

    if (Math.abs(input.x - challenge.targetX) > this.tolerancePx) {
      return {
        ok: false,
        code: 'CAPTCHA_MISMATCH',
        message: '拼图位置未对齐，请重试'
      }
    }

    this.pruneExpired()
    this.enforceCap(this.passTokens, MAX_TOKENS)

    const captchaToken = crypto.randomBytes(24).toString('base64url')
    this.passTokens.set(captchaToken, {
      expiresAt: ts + this.tokenTtlMs
    })

    return {
      ok: true,
      result: {
        captchaToken,
        expiresInSec: Math.round(this.tokenTtlMs / 1000)
      }
    }
  }

  /** 原子校验并一次性消费登录票据 */
  consumePassToken(captchaToken: string | undefined): boolean {
    if (!captchaToken) return false
    const record = this.passTokens.get(captchaToken)
    if (!record) return false
    this.passTokens.delete(captchaToken)
    return record.expiresAt > this.now()
  }

  /** 仅供测试清理状态 */
  clear(): void {
    this.challenges.clear()
    this.passTokens.clear()
  }
}

export const sliderCaptchaService = new SliderCaptchaService()

// Focal length from the printed tag sheet, no tape measure needed.
//
// Idea (Zhang 2000): a planar board with known layout seen under perspective
// gives a homography H = λ·K·[r1 r2 t]. With K = diag(f, f, 1) and the
// principal point at the image centre, r1 ⟂ r2 and |r1| = |r2| are two linear
// equations in u = 1/f². Both vanish for a fronto-parallel view (h31 = h32 = 0),
// so only tilted views carry information — the HUD shows the tilt.
//
// The estimate does not depend on the physical size of the board: scaling the
// board coordinates scales h1, h2 together and the equations are homogeneous.
// The printer's "fit to page" cannot spoil f (it does spoil `size` later).
//
// Needs vendor/svd.js (SVD.svdcmp). Plain script, global AjnaCalib.
;(function (root) {
  const SVD = root.SVD

  // Hartley normalisation: centre and scale so the mean distance is √2.
  function normalise(pts) {
    const n = pts.length
    let cx = 0, cy = 0
    for (const p of pts) { cx += p.x; cy += p.y }
    cx /= n; cy /= n
    let d = 0
    for (const p of pts) d += Math.hypot(p.x - cx, p.y - cy)
    const s = Math.SQRT2 / (d / n || 1)
    // T maps original → normalised
    const T = [[s, 0, -s * cx], [0, s, -s * cy], [0, 0, 1]]
    return { pts: pts.map(p => ({ x: s * (p.x - cx), y: s * (p.y - cy) })), T }
  }

  function mul3(A, B) {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j]
    return C
  }

  function inv3(M) {
    const [a, b, c] = M[0], [d, e, f] = M[1], [g, h, i] = M[2]
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g
    const det = a * A + b * B + c * C
    return [
      [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
      [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
      [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
    ]
  }

  function apply(H, p) {
    const w = H[2][0] * p.x + H[2][1] * p.y + H[2][2]
    return { x: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / w, y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / w }
  }

  // DLT: src (board, mm) → dst (image, px). ≥ 4 points. Returns 3×3 H with unit Frobenius norm.
  function homography(src, dst) {
    const n = src.length
    if (n < 4) return null
    const S = normalise(src), D = normalise(dst)
    const A = []
    for (let i = 0; i < n; i++) {
      const { x: X, y: Y } = S.pts[i], { x, y } = D.pts[i]
      A.push([-X, -Y, -1, 0, 0, 0, x * X, x * Y, x])
      A.push([0, 0, 0, -X, -Y, -1, y * X, y * Y, y])
    }
    while (A.length < 9) A.push([0, 0, 0, 0, 0, 0, 0, 0, 0])  // svdcmp wants m ≥ n
    const w = new Array(9).fill(0), v = Array.from({ length: 9 }, () => new Array(9).fill(0))
    SVD.svdcmp(A, A.length, 9, w, v)
    let best = 0
    for (let j = 1; j < 9; j++) if (w[j] < w[best]) best = j
    const h = v.map(row => row[best])
    const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]]
    const H = mul3(mul3(inv3(D.T), Hn), S.T)
    let norm = 0
    for (const row of H) for (const x of row) norm += x * x
    norm = Math.sqrt(norm)
    const sign = H[2][2] < 0 ? -1 : 1
    return H.map(row => row.map(x => sign * x / norm))
  }

  function rmsError(H, src, dst) {
    let s = 0
    for (let i = 0; i < src.length; i++) { const p = apply(H, src[i]); s += (p.x - dst[i].x) ** 2 + (p.y - dst[i].y) ** 2 }
    return Math.sqrt(s / src.length)
  }

  // The two Zhang constraints as a·u + b = 0 with u = 1/f² (centred pixel coordinates).
  function constraints(H) {
    const h11 = H[0][0], h12 = H[0][1], h21 = H[1][0], h22 = H[1][1], h31 = H[2][0], h32 = H[2][1]
    return [
      { a: h11 * h12 + h21 * h22, b: h31 * h32 },
      { a: h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22, b: h31 * h31 - h32 * h32 },
    ]
  }

  // Tilt of the board against the optical axis, given a (provisional) f. Degrees.
  function tiltDeg(H, f) {
    const r1 = [H[0][0] / f, H[1][0] / f, H[2][0]], r2 = [H[0][1] / f, H[1][1] / f, H[2][1]]
    const n1 = Math.hypot(...r1), n2 = Math.hypot(...r2)
    const a = r1.map(x => x / n1), b = r2.map(x => x / n2)
    const r3z = a[0] * b[1] - a[1] * b[0]
    return Math.acos(Math.min(1, Math.abs(r3z))) * 180 / Math.PI
  }

  // Accumulates frames. Options: minTilt (deg), maxRms (px), provisionalF (px).
  function Estimator({ minTilt = 20, maxRms = 3, provisionalF } = {}) {
    this.minTilt = minTilt; this.maxRms = maxRms; this.provisionalF = provisionalF
    this.reset()
  }
  Estimator.prototype.reset = function () {
    this.sumAB = 0; this.sumAA = 0; this.perFrame = []; this.frames = 0; this.rejected = { tilt: 0, rms: 0, points: 0 }
    this.last = null
  }
  // src/dst: matched board (mm) and CENTRED image points (px, y down). Returns the frame report.
  Estimator.prototype.add = function (src, dst) {
    this.frames++
    if (src.length < 8) { this.rejected.points++; return (this.last = { ok: false, why: 'points' }) }
    const H = homography(src, dst)
    if (!H) { this.rejected.points++; return (this.last = { ok: false, why: 'points' }) }
    const rms = rmsError(H, src, dst)
    const fProv = this.f() || this.provisionalF
    const tilt = tiltDeg(H, fProv)
    const [c1, c2] = constraints(H)
    const u = -(c1.a * c1.b + c2.a * c2.b) / (c1.a * c1.a + c2.a * c2.a)
    const fFrame = u > 0 ? 1 / Math.sqrt(u) : NaN
    const report = { ok: true, H, rms, tilt, fFrame }
    if (rms > this.maxRms) { this.rejected.rms++; report.ok = false; report.why = 'rms' }
    else if (tilt < this.minTilt) { this.rejected.tilt++; report.ok = false; report.why = 'tilt' }
    if (report.ok) {
      this.sumAB += c1.a * c1.b + c2.a * c2.b
      this.sumAA += c1.a * c1.a + c2.a * c2.a
      if (Number.isFinite(fFrame)) this.perFrame.push(fFrame)
    }
    return (this.last = report)
  }
  // Least-squares f over all accepted frames (null until it is defined).
  Estimator.prototype.f = function () {
    if (!this.sumAA) return null
    const u = -this.sumAB / this.sumAA
    return u > 0 ? 1 / Math.sqrt(u) : null
  }
  Estimator.prototype.median = function () {
    const s = [...this.perFrame].sort((a, b) => a - b)
    return s.length ? s[Math.floor(s.length / 2)] : null
  }
  Estimator.prototype.spread = function () {
    // median absolute deviation, scaled to σ
    const m = this.median()
    if (m == null) return null
    const d = this.perFrame.map(x => Math.abs(x - m)).sort((a, b) => a - b)
    return 1.4826 * d[Math.floor(d.length / 2)]
  }
  Estimator.prototype.accepted = function () { return this.perFrame.length }

  root.AjnaCalib = { homography, rmsError, constraints, tiltDeg, Estimator, apply }
})(typeof globalThis !== 'undefined' ? globalThis : this)

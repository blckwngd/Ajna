// AnchorLock — while a tag of an anchored object is in view, the object (and
// its Sammelobjekt children with a `local` offset) hangs on the DETECTED pose
// in camera space instead of its geo position (docs/marker.md, step 4).
//
// Chain, all as Babylon matrices (row-vector convention: A.multiply(B) applies
// A first, then B):
//   objectWorld = inverse(tagInObject) · tagInCamera · cameraWorld
// where tagInCamera comes from POSIT and tagInObject from the tag's `pose` in
// the anchor list (identity for a single tag). No heading, no GPS, no compass
// enters: whatever the camera sees is where the thing is drawn — the perspective
// is the camera's own, so a "verzogene" Tafel cannot happen.
//
// POSIT's frames are left-handed (x right, y up, z forward/away); the scene
// camera is right-handed (x right, y up, −z forward) and the tag frame has +z
// out of the face. Both differ from POSIT by a z-flip: R' = F·R·F, t' = F·t.
//
// Takes the BABYLON namespace as a parameter so the math runs in node tests.

const F = [1, 1, -1]

/** POSIT pose → tag-in-camera matrix (metres, scene camera frame). */
export function tagInCamera(B, pose) {
  const R = pose.bestRotation, t = pose.bestTranslation
  // M[i][j] = R'[j][i] (transpose for row vectors); R'[j][i] = F[j]·R[j][i]·F[i]
  const e = (j, i) => F[j] * R[j][i] * F[i]
  return B.Matrix.FromValues(
    e(0, 0), e(1, 0), e(2, 0), 0,
    e(0, 1), e(1, 1), e(2, 1), 0,
    e(0, 2), e(1, 2), e(2, 2), 0,
    t[0] / 1000, t[1] / 1000, -t[2] / 1000, 1,
  )
}

/** Tag pose in the object frame ({x,y,z} m, {rx,ry,rz} deg) → matrix, same
 *  convention as the placeholder planes (rotation.set(rx, −ry, rz)). */
export function tagInObject(B, pose) {
  const p = pose || {}
  const d = Math.PI / 180
  const q = B.Quaternion.RotationYawPitchRoll(-(p.ry || 0) * d, (p.rx || 0) * d, (p.rz || 0) * d)
  return B.Matrix.Compose(B.Vector3.One(), q, new B.Vector3(p.x || 0, p.y || 0, p.z || 0))
}

/** World matrix of the anchored object from one detection. */
export function objectWorldFromDetection(B, cameraWorld, positPose, tagPose) {
  const inv = tagInObject(B, tagPose).invert()
  return inv.multiply(tagInCamera(B, positPose)).multiply(cameraWorld)
}

/** World matrix of a child with `local = {east, north, up, heading}` in its parent's frame
 *  (parent-local: +x right/east, +y up, +z facing/north). */
export function childWorldFromLocal(B, parentWorld, local) {
  const d = Math.PI / 180
  const q = B.Quaternion.RotationYawPitchRoll(-(Number(local?.heading) || 0) * d, 0, 0)
  const m = B.Matrix.Compose(B.Vector3.One(), q, new B.Vector3(Number(local?.east) || 0, Number(local?.up) || 0, Number(local?.north) || 0))
  return m.multiply(parentWorld)
}

/**
 * Record fields for an object placed AT a tag whose world matrix is `M`
 * (tag frame: +z out of the face). heading follows rotation.y = −heading.
 * @returns {{lat:number, lon:number, altitude:number, heading:number}}
 */
export function anchorPlacementFromTagWorld(B, M, geo, altitudeRef = 'ground') {
  const p = M.getTranslation()
  const w = geo.toWorld(p.x, 0, p.z)
  // same rule as the gizmo save: 'msl' counts from the origin altitude, 'ground' from the terrain below
  const ground = altitudeRef === 'msl'
    ? -(Number.isFinite(geo.groundAltitude) ? geo.groundAltitude : (geo.origin?.altitude || 0))
    : (geo.terrainHeightAt?.(w.lat, w.lon) || 0)
  const facing = B.Vector3.TransformNormal(new B.Vector3(0, 0, 1), M)
  const yaw = Math.atan2(facing.x, facing.z)
  const heading = ((-yaw * 180 / Math.PI) % 360 + 360) % 360
  return { lat: w.lat, lon: w.lon, altitude: p.y - ground, heading }
}

/** Pose entry ({x,y,z,rx,ry,rz}) of a tag with world matrix `tagWorld` for an
 *  object whose world matrix is `objectWorld` — the inverse of tagInObject(). */
export function tagPoseInObject(B, tagWorld, objectWorld) {
  const rel = tagWorld.multiply(B.Matrix.Invert(objectWorld))
  const pos = new B.Vector3(), rot = new B.Quaternion(), scl = new B.Vector3()
  rel.decompose(scl, rot, pos)
  const e = rot.toEulerAngles()
  const d = 180 / Math.PI
  const r = (v) => +(v * d).toFixed(2)
  return { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4), z: +pos.z.toFixed(4), rx: r(e.x), ry: r(-e.y), rz: r(e.z) }
}

function applyWorld(B, root, M) {
  const pos = new B.Vector3(), rot = new B.Quaternion(), scl = new B.Vector3()
  M.decompose(scl, rot, pos)
  if (root.parent) {
    // root under a parent node: express the world matrix in the parent's frame
    const local = M.multiply(B.Matrix.Invert(root.parent.getWorldMatrix()))
    local.decompose(scl, rot, pos)
  }
  root.position.copyFrom(pos)
  if (!root.rotationQuaternion) root.rotationQuaternion = new B.Quaternion()
  root.rotationQuaternion.copyFrom(rot)
  try { root.computeWorldMatrix?.(true) } catch {}   // Cache sofort nachziehen, falls doch jemand die Knotenmatrix liest
}

function releaseRoot(root) {
  // back to Euler writers (smoother, server updates) — same as the gizmo detach
  if (root.rotationQuaternion) { root.rotation.copyFrom(root.rotationQuaternion.toEulerAngles()); root.rotationQuaternion = null }
}

export class AnchorLock {
  /**
   * @param {{B:object, getCameraWorld:()=>object, getObject:(id:string)=>object|null,
   *          childrenOf:(id:string)=>object[], holdMs?:number, fadeMs?:number, maxDepth?:number}} o
   */
  constructor({ B, getCameraWorld, getCameraWorldAt, getObject, childrenOf, holdMs = 1500, fadeMs = 800, maxDepth = 3 }) {
    this.B = B
    this.getCameraWorld = getCameraWorld
    // Kameralage zum AUFNAHMEZEITPUNKT der Erkennung: die Erkennung kommt 15-mal
    // je Sekunde, die Kamera dreht 60-mal — gegen die aktuelle Kamera gesetzt,
    // reiste das Objekt bis zur nächsten Erkennung mit und sprang dann zurück.
    this.getCameraWorldAt = getCameraWorldAt || null
    this.getObject = getObject
    this.childrenOf = childrenOf || (() => [])
    // A tag drops out for a few frames all the time: a hand in front of it,
    // motion blur, the edge of the picture when one leans in. The object stays
    // at its last detected pose for holdMs (that IS where it is), and when the
    // hold runs out it glides back to its geo pose over fadeMs instead of
    // jumping — a jump reads as "it vanished". Both tunable: window.anchorLock.
    this.holdMs = holdMs
    this.fadeMs = fadeMs
    this.maxDepth = maxDepth
    this.enabled = true
    this._locked = new Map()   // objId → { at, ids: [objId, ...childIds] }
    this._lastM = new Map()    // objId → { pos, rot } der zuletzt gesetzten Lage (Glättung)
    this._fading = new Map()   // id (object or child) → { from: {pos, rot}, at } gliding back after release
    this.smoothPosM = 0.03     // kleinere Änderungen werden halb übernommen, größere sofort
    this.smoothRotDeg = 12
  }

  /** Per frame with the fresh detections (ArucoTracking.detections()). */
  update(detections, now = performance.now()) {
    const seen = new Set()
    if (this.enabled) {
      const best = new Map()   // one detection per object: the largest tag
      for (const d of detections || []) { const b = best.get(d.objId); if (!b || d.side > b.side) best.set(d.objId, d) }
      for (const d of best.values()) { seen.add(d.objId); this._lock(d, now) }
    }
    for (const [id, l] of this._locked) if (!seen.has(id) && now - l.at > this.holdMs) this._release(id, now)
    this._fade(now)
  }

  /** Is this object currently drawn at a detected pose? */
  isLocked(id) { return this._locked.has(id) }
  lockedIds() { return [...this._locked.keys()] }
  /** Is this object (or child) still gliding back after a release? */
  isFading(id) { return this._fading.has(id) }

  /** Drop every lock at once, no glide — tracking is being switched off. */
  releaseAll() { for (const id of [...this._locked.keys()]) this._release(id, null); this._fading.clear() }

  // Runs every frame AFTER the engine wrote the geo pose (GameObject.update
  // precedes scene.render, this hook runs inside it): what is in root now is
  // the target, the remembered locked pose is the start — blend between them.
  _fade(now) {
    if (!this._fading.size) return
    const B = this.B
    const lockedNow = new Set()
    for (const l of this._locked.values()) for (const oid of l.ids) lockedNow.add(oid)
    for (const [oid, f] of this._fading) {
      const go = this.getObject(oid)
      const t = this.fadeMs > 0 ? (now - f.at) / this.fadeMs : 1
      if (lockedNow.has(oid) || !go?.root || t >= 1) { this._fading.delete(oid); continue }
      const k = t * t * (3 - 2 * t)   // smoothstep: no kick at either end
      const root = go.root
      const targetRot = root.rotationQuaternion
        ? root.rotationQuaternion.clone()
        : B.Quaternion.RotationYawPitchRoll(root.rotation.y, root.rotation.x, root.rotation.z)
      const pos = B.Vector3.Lerp(f.from.pos, root.position, k)
      const rot = B.Quaternion.Slerp(f.from.rot, targetRot, k)
      root.position.copyFrom(pos)
      if (root.rotationQuaternion) root.rotationQuaternion.copyFrom(rot)
      else root.rotation.copyFrom(rot.toEulerAngles())
    }
  }

  _lock(d, now) {
    const B = this.B
    const go = this.getObject(d.objId)
    if (!go?.root) return
    const cam = (this.getCameraWorldAt && Number.isFinite(d.capturedAt) ? this.getCameraWorldAt(d.capturedAt) : null) || this.getCameraWorld()
    if (!cam) return
    let M = objectWorldFromDetection(B, cam, d.pose, d.cand?.tag?.pose)
    M = this._smoothMatrix(d.objId, M)
    const ids = [d.objId]
    go.transformPaused = true
    applyWorld(B, go.root, M)
    // Kinder bekommen die hier berechnete Matrix, nicht root.getWorldMatrix():
    // die ist innerhalb desselben Bilds noch der Cache von vorher — am Gerät
    // sprangen die Kinder bei jeder Bewegung erratisch.
    this._placeChildren(d.objId, M, ids, 1)
    this._locked.set(d.objId, { at: now, ids })
  }

  // Motion-adaptive smoothing of the locked pose: POSIT noise of a few mm and
  // degrees is halved, real motion passes at once.
  _smoothMatrix(id, M) {
    const B = this.B
    const pos = new B.Vector3(), rot = new B.Quaternion(), scl = new B.Vector3()
    M.decompose(scl, rot, pos)
    const prev = this._lastM.get(id)
    if (prev) {
      const dp = B.Vector3.Distance(pos, prev.pos)
      const dot = Math.min(1, Math.abs(B.Quaternion.Dot(rot, prev.rot)))
      const dAng = 2 * Math.acos(dot) * 180 / Math.PI
      if (dp < this.smoothPosM) B.Vector3.LerpToRef(prev.pos, pos, 0.5, pos)
      if (dAng < this.smoothRotDeg) B.Quaternion.SlerpToRef(prev.rot, rot, 0.5, rot)
    }
    this._lastM.set(id, { pos: pos.clone(), rot: rot.clone() })
    return B.Matrix.Compose(B.Vector3.One(), rot, pos)
  }

  _placeChildren(parentId, parentWorld, ids, depth) {
    if (depth > this.maxDepth) return
    for (const c of this.childrenOf(parentId) || []) {
      if (!c?.local || !Number.isFinite(Number(c.local.east)) || !Number.isFinite(Number(c.local.north))) continue
      const cgo = this.getObject(c.id)
      if (!cgo?.root) continue
      cgo.transformPaused = true
      const M = childWorldFromLocal(this.B, parentWorld, c.local)
      applyWorld(this.B, cgo.root, M)
      ids.push(c.id)
      this._placeChildren(c.id, M, ids, depth + 1)
    }
  }

  /** `now` null: let go at once (switching off); a number: glide back from here. */
  _release(id, now) {
    const l = this._locked.get(id)
    this._locked.delete(id)
    this._lastM.delete(id)
    for (const oid of l?.ids || []) {
      const go = this.getObject(oid)
      if (!go?.root) continue
      const root = go.root
      if (now != null && this.fadeMs > 0) {
        const rot = root.rotationQuaternion
          ? root.rotationQuaternion.clone()
          : this.B.Quaternion.RotationYawPitchRoll(root.rotation.y, root.rotation.x, root.rotation.z)
        this._fading.set(oid, { from: { pos: root.position.clone(), rot }, at: now })
      } else {
        this._fading.delete(oid)
      }
      go.transformPaused = false
      releaseRoot(root)
    }
  }
}

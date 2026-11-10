// anchors.js — read an object's anchor: the list of tags (image or ArUco) that
// pin it to the physical world. Decisions in docs/marker.md.
//
// Payload (state.anchor; keys English like every payload key):
//   {
//     mode: 'fixed' | 'mobile',
//     tags: [
//       { kind: 'aruco', dict: 'ARUCO_MIP_36h12', id: 17, sizeM: 0.06, pose },
//       { kind: 'image', image: 'https://…/plakat.jpg', sizeM: 0.42, heightM?, pose }
//     ]
//   }
//   pose = { x, y, z, rx, ry, rz } — metres and degrees in the OBJECT frame. A
//   tag with the identity pose sits at the object's position facing the object's
//   heading; +x is the tag's right (as seen by a viewer in front of it), +y up,
//   +z out of the tag face towards the viewer. No tag is special; removing one
//   is removing a list entry.
//
// Legacy: state.marker = { image, widthM, heightM?, headingDeg?, alt? } reads as
// an anchor with a single image tag; nothing has to be migrated.

export const DEFAULT_DICT = 'ARUCO_MIP_36h12'
const IDENTITY = Object.freeze({ x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 })

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }

export function normalizePose(p) {
  if (!p || typeof p !== 'object') return { ...IDENTITY }
  return { x: num(p.x), y: num(p.y), z: num(p.z), rx: num(p.rx), ry: num(p.ry), rz: num(p.rz) }
}

function normalizeTag(t) {
  if (!t || typeof t !== 'object') return null
  const sizeM = Number(t.sizeM)
  if (!(sizeM > 0)) return null
  const pose = normalizePose(t.pose)
  if (t.kind === 'aruco') {
    const id = Number(t.id)
    if (!Number.isInteger(id) || id < 0) return null
    const dict = typeof t.dict === 'string' && t.dict ? t.dict : DEFAULT_DICT
    return { kind: 'aruco', dict, id, sizeM, pose }
  }
  if (t.kind === 'image' && typeof t.image === 'string' && t.image) {
    const heightM = Number(t.heightM)
    return { kind: 'image', image: t.image, sizeM, heightM: heightM > 0 ? heightM : null, pose }
  }
  return null
}

/**
 * The object's anchor or null. `legacy` carries the extra fields of the old
 * single-marker form (headingDeg, alt) for consumers that still use them.
 * @returns {{mode:'fixed'|'mobile', tags:object[], legacy:object|null}|null}
 */
export function anchorOf(obj) {
  if (!obj || typeof obj !== 'object') return null
  const st = (obj.state && typeof obj.state === 'object') ? obj.state : {}
  const a = st.anchor || obj.anchor
  if (a && Array.isArray(a.tags)) {
    const tags = a.tags.map(normalizeTag).filter(Boolean)
    if (!tags.length) return null
    return { mode: a.mode === 'mobile' ? 'mobile' : 'fixed', tags, legacy: null }
  }
  const mk = st.marker || obj.marker
  if (mk && typeof mk === 'object' && mk.image && Number(mk.widthM) > 0) {
    const heightM = Number(mk.heightM)
    return {
      mode: 'fixed',
      legacy: { headingDeg: mk.headingDeg != null ? +mk.headingDeg : null, alt: mk.alt != null ? +mk.alt : null },
      tags: [{ kind: 'image', image: mk.image, sizeM: +mk.widthM, heightM: heightM > 0 ? heightM : null, pose: { ...IDENTITY } }],
    }
  }
  return null
}

export const arucoTagsOf = (obj) => (anchorOf(obj)?.tags || []).filter(t => t.kind === 'aruco')
export const imageTagsOf = (obj) => (anchorOf(obj)?.tags || []).filter(t => t.kind === 'image')

/** Lookup key of an ArUco tag: dictionary and id. The same key may occur at
 *  several places in the world — the radius around the player disambiguates. */
export const arucoKey = (tag) => `${tag.dict}:${tag.id}`

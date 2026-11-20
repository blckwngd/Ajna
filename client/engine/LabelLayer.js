// LabelLayer — Beschriftungen für Objekte im 3D-/AR-Blick.
//
// Zeigt zu jedem Objekt mit `appearance.label` eine Tafel, die mitwandert und
// die Entfernung nennt. Was draufsteht, bestimmt die Vorlage im Objekt
// (siehe core/Appearance.js) — der Client liefert nur Werte ein. Kein Agent
// bringt Code in den Client.
//
// WARUM EINE ZENTRALE EBENE UND NICHT JE KOMPONENTE
// Drei Dinge lassen sich pro Objekt gar nicht entscheiden:
//   • WELCHE Tafel angeschaut wird — das ist ein Vergleich ALLER Winkel,
//   • welche 25 die nächsten sind (Deckel gegen Textwüste),
//   • und die gemeinsame Zeichenfläche, denn eine eigene Textur pro Objekt
//     wären bei 30 Ständen 30 Canvas.
// Deshalb: EIN AdvancedDynamicTexture im Vollbild, ein TextBlock je Objekt
// (`linkWithMesh`), und EIN Durchlauf, der alles zusammen entscheidet.
//
// WARUM BABYLON-GUI UND KEIN HTML-OVERLAY
// In einer immersiven WebXR-Sitzung ist DOM schlicht nicht sichtbar. Die
// Vollbildtextur wird in die Szene gerendert und funktioniert dort — das ist
// der Grund, nicht Bequemlichkeit.
//
// WARUM GETAKTET
// Die Entfernung ändert sich mit jedem Schritt. Alle Tafeln pro Frame neu zu
// setzen ist genau die Hauptthread-Arbeit, die Ajna schon einmal die Bildrate
// gekostet hat (Hover-Pick pro pointermove). Der schwere Durchlauf läuft
// deshalb 4×/s; pro Frame wird nur die Fokus-Größe weich nachgezogen, und das
// betrifft höchstens zwei Tafeln.

import * as GUI from 'babylonjs-gui'
import { resolveLabel, labelScaleForDistance } from '../core/Appearance.js'

// Trefferpunkte-Balken: bewusst schmal — er soll die Figur begleiten, nicht
// überdecken. Jenseits von HP_SICHT_M wäre er nur noch ein flimmernder Punkt.
const HP_BREITE_PX = 46
const HP_HOEHE_PX = 5
const HP_SICHT_M = 120

/**
 * Farbe nach Anteil: grün → gelb → rot.
 * Die Schwellen sind so gesetzt, dass „gelb" tatsächlich als Warnung wirkt und
 * nicht schon bei der ersten Schramme erscheint.
 */
function hpFarbe(anteil) {
  if (anteil > 0.6) return '#4caf50'
  if (anteil > 0.3) return '#e0b020'
  return '#d84a3a'
}

const UPDATE_MS = 250          // schwerer Durchlauf: 4×/s reicht fürs Auge
const MAX_DISTANCE_M = 1500    // darüber: ausblenden

// Sprechblase: wie lange ein Satz über der Figur steht. Lesezeit wächst mit
// der Länge, bleibt aber begrenzt — eine Blase, die eine Minute hängt, ist
// kein Satz mehr, sondern ein Schild.
const BUBBLE_MIN_MS = 3500
const BUBBLE_MAX_MS = 12000
const BUBBLE_MS_PER_CHAR = 55
const BUBBLE_MAX_CHARS = 160   // längere Sätze werden gekürzt; der Chat hat den Rest
const BUBBLE_WIDTH_PX = 260

// Schriftgröße und Tafelzahl hängen an der BREITE DER GUI-TEXTUR, nicht an
// festen Pixeln. Grund: Babylon rechnet Schriftgrößen in Textur-Pixeln, und die
// Textur ist so breit wie der Renderpuffer. Auf einem Telefon sind das gut 390
// Pixel (bei aktiver Render-Skalierung noch weniger), am Schreibtisch 1440 —
// dieselben 18 px füllten am Telefon also den vierfachen Bildschirmanteil.
// Genau das machte die Tafeln am Handy erschlagend groß.
const REF_BREITE_PX = 1280     // Bezugsbreite, auf die sich BASE_FONT_PX bezieht
const BASE_FONT_PX = 18        // × Entfernungsfaktor 0.7…1.4
const FONT_MIN_PX = 9          // darunter unlesbar
const FONT_MAX_PX = 20         // darüber erschlagend
const SCHMAL_PX = 700          // ab hier gilt die Anzeige als „Telefon"
const MAX_VISIBLE_BREIT = 25   // mehr Tafeln liest ohnehin niemand
const MAX_VISIBLE_SCHMAL = 10  // auf einem Telefon ist der Platz früher voll
const FOCUS_ANGLE_DEG = 12     // Sichtkegel, in dem eine Tafel „angeschaut" ist
const FOCUS_SCALE = 1.3
const EASE = 0.18              // Annäherung pro Frame an die Zielgröße

// Säule vom Boden zur Tafel. Ohne sie schwebt die Beschriftung im Bild und man
// sieht nicht, WO sie hingehört — mit ihr liest das Auge die Entfernung schon
// aus der Perspektive, bevor es die Zahl liest.
const POLE_MIN_M = 2.0         // steht ein Objekt AUF dem Boden, bekommt es
                               // trotzdem einen Mast — sonst klebte die Tafel
                               // ohne Bezugspunkt am Untergrund
const POLE_MAX_M = 40          // darüber: kein Mast. Ein Flugzeug in 10 km
                               // Höhe bekommt keine Säule bis zum Erdboden.
// 10 cm auf 2 m Höhe: schlank wie ein Schildpfosten, aber auf mittlerer
// Distanz noch als Strich erkennbar. Echte Perspektive ist hier Absicht — die
// Verjüngung IST die Tiefeninformation; in der Ferne verschwindet sie, dort
// trägt die Zahl auf der Tafel.
const POLE_DIAMETER_M = 0.1

/** @type {WeakMap<object, LabelLayer>} eine Ebene pro Szene */
const layers = new WeakMap()

export function labelLayerFor(scene) {
  let l = layers.get(scene)
  if (!l) { l = new LabelLayer(scene); layers.set(scene, l) }
  return l
}

class LabelLayer {

  constructor(scene) {
    this.scene = scene
    this.entries = new Map()      // GameObject → { text, record, scale, target, dist }
    this.bubbles = new Map()      // GameObject → { rect, text, until }
    this.texture = null
    this._lastPass = 0
    this._focus = null

    this._onFrame = () => this._frame()
    scene.onBeforeRenderObservable.add(this._onFrame)
  }

  /**
   * Sprechblase: ein Satz über der Figur, für ein paar Sekunden.
   *
   * Warum zusätzlich zum Toast: Der Toast sagt, WAS gesagt wurde — die Blase
   * sagt, WER. Steht man vor drei Figuren, ist das der Unterschied zwischen
   * Lesen und Verstehen. Unabhängig von der Beschriftung: Auch eine Figur
   * ohne `appearance.label` bekommt die Blase, sie hängt direkt am Objekt
   * (oder an der Mastspitze, wenn es einen Mast gibt).
   *
   * Eine zweite Blase ersetzt die erste — eine Figur spricht einen Satz nach
   * dem anderen, nicht zwei übereinander.
   *
   * @param {object} gameObject
   * @param {string} text
   */
  say(gameObject, text) {
    const satz = String(text ?? '').trim()
    if (!gameObject?.root || !satz) return
    const kurz = satz.length > BUBBLE_MAX_CHARS ? satz.slice(0, BUBBLE_MAX_CHARS - 1) + '…' : satz
    let b = this.bubbles.get(gameObject)
    if (!b) {
      const rect = new GUI.Rectangle(`bubble_${gameObject.id}`)
      rect.width = `${BUBBLE_WIDTH_PX}px`
      rect.adaptHeightToChildren = true
      rect.cornerRadius = 10
      rect.thickness = 0
      rect.background = 'rgba(255,255,255,0.93)'
      rect.paddingTop = rect.paddingBottom = '6px'
      rect.isPointerBlocker = false
      rect.zIndex = 20
      const t = new GUI.TextBlock(`bubbletext_${gameObject.id}`)
      t.color = '#15151a'
      t.fontWeight = '500'
      t.textWrapping = GUI.TextWrapping.WordWrap
      t.resizeToFit = true
      t.paddingLeft = t.paddingRight = '10px'
      t.paddingTop = t.paddingBottom = '6px'
      t.isPointerBlocker = false
      rect.addControl(t)
      this._ensureTexture().addControl(rect)
      const anchor = this.entries.get(gameObject)?.pole?.tip || gameObject.root
      rect.linkWithMesh(anchor)
      // Über der Namenstafel, nicht auf ihr: die Tafel bleibt lesbar.
      rect.linkOffsetY = this.entries.has(gameObject) ? -64 : -40
      b = { rect, text: t, until: 0 }
      this.bubbles.set(gameObject, b)
    }
    b.text.text = kurz
    b.text.fontSize = Math.max(FONT_MIN_PX + 3, this._basisFontPx())
    b.rect.isVisible = true
    b.until = performance.now()
      + Math.max(BUBBLE_MIN_MS, Math.min(BUBBLE_MAX_MS, kurz.length * BUBBLE_MS_PER_CHAR))
  }

  _removeBubble(gameObject) {
    const b = this.bubbles.get(gameObject)
    if (!b) return
    try { b.rect.linkWithMesh(null); this.texture?.removeControl(b.rect); b.rect.dispose() } catch { /* Szene evtl. weg */ }
    this.bubbles.delete(gameObject)
  }

  /** Zeichenfläche erst anlegen, wenn wirklich eine Tafel gebraucht wird. */
  _ensureTexture() {
    if (!this.texture) {
      this.texture = GUI.AdvancedDynamicTexture.CreateFullscreenUI('ajna-labels', true, this.scene)
      // Nicht anklickbar: die Tafeln sollen Klicks auf Objekte NICHT abfangen.
      this.texture.isForeground = true
      this.texture.rootContainer.isPointerBlocker = false
    }
    return this.texture
  }

  register(gameObject, record) {
    if (this.entries.has(gameObject)) { this.entries.get(gameObject).record = record; return }
    const t = new GUI.TextBlock(`label_${gameObject.id}`)
    t.text = ''
    t.color = '#ffffff'
    t.fontSize = BASE_FONT_PX
    t.fontWeight = '600'
    // Kontur statt Hintergrundkasten: liest sich über Himmel, Hauswand und
    // Wiese gleichermaßen und kostet keine zweite Fläche.
    t.outlineWidth = 4
    t.outlineColor = 'rgba(0,0,0,0.85)'
    t.resizeToFit = true
    t.isPointerBlocker = false
    t.isVisible = false
    t.transformCenterX = 0.5
    t.transformCenterY = 1
    this._ensureTexture().addControl(t)

    // TREFFERPUNKTE ALS BALKEN, nicht als Text.
    //
    // Ein ASCII-Balken in der Beschriftung war zwar billig, aber er zwang jede
    // kampffähige Figur zu einer dauerhaft sichtbaren Tafel — Namen aller
    // Gegner, nah wie fern, fett im Bild. Der Balken ist jetzt ein eigenes,
    // schmales Element: Er erscheint NUR bei Verletzung, und der Name muss
    // dafür nicht mehr eingeblendet werden.
    const bar = new GUI.Rectangle(`hpbg_${gameObject.id}`)
    bar.width = `${HP_BREITE_PX}px`
    bar.height = `${HP_HOEHE_PX}px`
    bar.thickness = 1
    bar.color = 'rgba(0,0,0,0.75)'
    bar.background = 'rgba(0,0,0,0.45)'
    bar.cornerRadius = 2
    bar.isPointerBlocker = false
    bar.isVisible = false
    const fill = new GUI.Rectangle(`hpfill_${gameObject.id}`)
    fill.height = '100%'
    fill.thickness = 0
    fill.cornerRadius = 1
    fill.isPointerBlocker = false
    // Links andocken, damit der Balken von rechts nach links leer läuft.
    fill.horizontalAlignment = GUI.Control.HORIZONTAL_ALIGNMENT_LEFT
    bar.addControl(fill)
    this._ensureTexture().addControl(bar)

    // Mast bauen und die Tafel an SEINE SPITZE hängen, nicht an das Objekt:
    // So sitzt die Beschriftung wie ein Schild auf einem Pfahl, und die Säule
    // führt das Auge zum Boden hinunter.
    const pole = this._buildPole(gameObject)
    t.linkWithMesh(pole ? pole.tip : gameObject.root)
    t.linkOffsetY = -14
    // Balken über die Figur, unabhängig von der Tafel: Er soll auch dann
    // stehen, wenn gar keine Beschriftung gezeigt wird.
    bar.linkWithMesh(pole ? pole.tip : gameObject.root)
    bar.linkOffsetY = -2

    this.entries.set(gameObject, { text: t, bar, fill, record, pole, scale: 1, target: 1, dist: Infinity })
  }

  /** Breite der GUI-Textur in Pixeln (= Renderpuffer-Breite). */
  _texturBreite() {
    const b = this.scene?.getEngine?.()?.getRenderWidth?.()
    return Number.isFinite(b) && b > 0 ? b : REF_BREITE_PX
  }

  /**
   * Grundschriftgröße für diese Anzeige. Skaliert mit der Texturbreite, damit
   * eine Tafel überall ungefähr denselben BILDSCHIRMANTEIL einnimmt, nach unten
   * wie nach oben begrenzt.
   * @returns {number} Pixel
   */
  _basisFontPx() {
    const roh = BASE_FONT_PX * this._texturBreite() / REF_BREITE_PX
    return Math.max(FONT_MIN_PX, Math.min(FONT_MAX_PX, Math.round(roh)))
  }

  /** Wie viele Tafeln gleichzeitig? Auf schmalen Anzeigen weniger. */
  _maxTafeln() {
    return this._texturBreite() < SCHMAL_PX ? MAX_VISIBLE_SCHMAL : MAX_VISIBLE_BREIT
  }

  /**
   * Schmale Säule vom Boden bis zur Tafel, plus ein unsichtbarer Knoten an der
   * Spitze als Aufhängepunkt.
   *
   * Die Höhe ist die Höhe des Objekts ÜBER GRUND — bei Objekten, die auf dem
   * Boden stehen (Stände, POIs), also 0; deshalb die Untergrenze. Die
   * Bodenhöhe kommt aus dem GeoTransformer und folgt damit dem Relief.
   *
   * @returns {{mesh: object, tip: object}|null}
   */
  _buildPole(gameObject) {
    // Verankerte Objekte (Marker) hängen am erkannten Tag, nicht am Boden: ein
    // Tag in der Hand oder am Roboter bekäme eine Säule bis zum Erdboden, die
    // nur stört (am Gerät 20.11.). Ihr Schild hängt direkt am Objekt.
    if (gameObject._anchor) return null
    const geoComp = gameObject.components?.find(c => c.geo && Number.isFinite(c.lat))
    if (!geoComp) return null
    const rootY = gameObject.root?.position?.y
    if (!Number.isFinite(rootY)) return null

    // Höhe über Grund: Wurzel minus Geländehöhe an dieser Stelle. Deckt beide
    // Höhenbezüge ab ('ground' wie 'msl'), ohne sie unterscheiden zu müssen.
    const groundY = geoComp.geo.terrainHeightAt?.(geoComp.lat, geoComp.lon) ?? 0
    const drop = rootY - groundY
    if (!Number.isFinite(drop) || drop > POLE_MAX_M) return null

    const height = Math.max(POLE_MIN_M, drop)
    const mesh = BABYLON.MeshBuilder.CreateCylinder(`pole_${gameObject.id}`,
      { height, diameter: POLE_DIAMETER_M, tessellation: 6 }, this.scene)
    const mat = new BABYLON.StandardMaterial(`pole_mat_${gameObject.id}`, this.scene)
    const hex = typeof gameObject._appearance?.color === 'string' ? gameObject._appearance.color : '#dddddd'
    try { mat.emissiveColor = BABYLON.Color3.FromHexString(hex).scale(0.8) } catch { mat.emissiveColor = new BABYLON.Color3(0.85, 0.85, 0.85) }
    mat.disableLighting = true      // gleichmäßig sichtbar, auch im Schatten
    mat.alpha = 0.75
    mesh.material = mat
    mesh.isPickable = false         // fängt keine Klicks auf das Objekt ab
    mesh.parent = gameObject.root
    // Mitte des Zylinders liegt auf halber Höhe; das Objekt sitzt oben.
    mesh.position.y = -drop + height / 2

    const tip = new BABYLON.TransformNode(`poletip_${gameObject.id}`, this.scene)
    tip.parent = gameObject.root
    tip.position.y = -drop + height
    return { mesh, tip }
  }

  unregister(gameObject) {
    const e = this.entries.get(gameObject)
    if (!e) return
    try { e.text.linkWithMesh(null); this.texture?.removeControl(e.text); e.text.dispose() } catch { /* Szene evtl. weg */ }
    try { e.bar?.linkWithMesh(null); this.texture?.removeControl(e.bar); e.bar?.dispose() } catch {}
    // Die Blase hing womöglich an der Mastspitze, die gleich verschwindet.
    this._removeBubble(gameObject)
    try { e.pole?.mesh.dispose(false, true); e.pole?.tip.dispose() } catch {}
    this.entries.delete(gameObject)
    if (this._focus === gameObject) this._focus = null
  }

  dispose() {
    this.scene.onBeforeRenderObservable.removeCallback(this._onFrame)
    for (const go of [...this.entries.keys()]) this.unregister(go)
    for (const go of [...this.bubbles.keys()]) this._removeBubble(go)
    try { this.texture?.dispose() } catch {}
    this.texture = null
    layers.delete(this.scene)
  }

  // ── pro Frame: nur die Fokus-Größe weich nachziehen ────────────────────
  _frame() {
    const now = performance.now()
    if (now - this._lastPass >= UPDATE_MS) {
      this._lastPass = now
      this._pass()
      // Abgelaufene Blasen wegräumen — im getakteten Lauf, nicht je Frame.
      for (const [go, b] of this.bubbles) {
        if (now >= b.until || !go.root || go.root.isDisposed?.()) this._removeBubble(go)
      }
    }

    for (const e of this.entries.values()) {
      if (!e.text.isVisible) continue
      const d = e.target - e.scale
      if (Math.abs(d) < 0.005) continue        // fertig — Control nicht anfassen
      e.scale += d * EASE
      e.text.scaleX = e.scale
      e.text.scaleY = e.scale
    }
  }

  /** Tafel und Säule gemeinsam schalten — eine Säule ohne Schild verwirrt nur. */
  _show(e, on) {
    e.text.isVisible = on
    if (e.pole) e.pole.mesh.setEnabled(on)
  }

  // ── getaktet: Text, Entfernung, Sichtbarkeit, Fokus ────────────────────
  _pass() {
    const cam = this.scene.activeCamera
    if (!cam || !this.entries.size) return
    const eye = cam.globalPosition
    // Blickrichtung der Kamera — in XR die Blickrichtung des Kopfes.
    const fwd = cam.getForwardRay ? cam.getForwardRay(1).direction : cam.getTarget().subtract(eye).normalize()

    const candidates = []
    for (const [go, e] of this.entries) {
      const p = go.root?.absolutePosition
      if (!p) { this._show(e, false); continue }
      const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
      // Keine belastbare Position (z. B. Objekt ohne gültige Koordinaten oder
      // Origin noch nicht gesetzt) → gar keine Tafel. Sonst klebte sie an einer
      // zufälligen Bildschirmstelle und behauptete eine Entfernung, die es
      // nicht gibt. Real erlebt: eine kaputte Dummy-Position machte JEDE
      // Objektposition zu NaN, und die Tafeln standen trotzdem da.
      if (!Number.isFinite(dist)) { this._show(e, false); continue }
      e.dist = dist
      // Winkel zur Blickachse. `dot` < 0 heißt hinter der Kamera — dann ist
      // die projizierte Position bedeutungslos.
      const inv = dist > 1e-6 ? 1 / dist : 0
      const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) * inv
      if (dist > MAX_DISTANCE_M || dot <= 0) { this._show(e, false); continue }
      candidates.push({ go, e, dist, dot })
    }

    // Deckel: die nächstgelegenen gewinnen (auf schmalen Anzeigen weniger).
    candidates.sort((a, b) => a.dist - b.dist)
    const grenze = this._maxTafeln()
    const shown = candidates.slice(0, grenze)
    for (const c of candidates.slice(grenze)) this._show(c.e, false)
    // Einmal je Durchlauf bestimmen statt je Tafel — die Texturbreite ändert
    // sich nur bei Größenwechsel oder Render-Skalierung.
    const basisPx = this._basisFontPx()

    // Angeschaut = kleinster Winkel im Sichtkegel; bei Gleichstand die nähere.
    const cosLimit = Math.cos(FOCUS_ANGLE_DEG * Math.PI / 180)
    let best = null
    for (const c of shown) {
      if (c.dot < cosLimit) continue
      if (!best || c.dot > best.dot + 1e-4 || (Math.abs(c.dot - best.dot) <= 1e-4 && c.dist < best.dist)) best = c
    }
    this._focus = best ? best.go : null

    for (const c of shown) {
      const { e, go, dist } = c
      const txt = resolveLabel(e.record?.appearance?.label || '', e.record, { distanceM: dist })
      if (txt !== e.text.text) e.text.text = txt
      this._show(e, !!txt)
      if (!txt) continue

      // Schriftgröße auf GANZE Pixel: sie neu zu setzen rastert den Text neu,
      // das soll nur passieren, wenn sich wirklich etwas ändert. Der weiche
      // Fokus läuft darüber als Transform (scaleX/Y) — billig und flüssig.
      const px = Math.round(basisPx * labelScaleForDistance(dist))
      if (px !== e.text.fontSize) e.text.fontSize = px

      const focused = go === this._focus
      e.target = focused ? FOCUS_SCALE : 1
      e.text.zIndex = focused ? 10 : 0
      e.text.alpha = focused ? 1 : 0.9
    }

    // Trefferpunkte getrennt pflegen — auch für Figuren OHNE Beschriftung.
    for (const c of shown) this._pflegeHp(c.e, c.dist)
  }

  /**
   * Balken zeichnen: schmal, grün → gelb → rot.
   *
   * Sichtbar nur, wenn die Figur verletzt UND nah genug ist. Ein voller Balken
   * über jeder Figur wäre Rauschen, und aus 300 m ist ein 3 Pixel hoher Balken
   * ohnehin nicht mehr lesbar — er würde nur flimmern.
   */
  _pflegeHp(e, dist) {
    const hp = e.record?.state?.hp
    const ist = Number(hp?.ist), max = Number(hp?.max)
    const zeigen = Number.isFinite(ist) && Number.isFinite(max) && max > 0
      && ist < max && dist <= HP_SICHT_M
    if (!zeigen) {
      if (e.bar.isVisible) e.bar.isVisible = false
      return
    }
    const anteil = Math.max(0, Math.min(1, ist / max))
    e.fill.width = `${Math.round(anteil * 100)}%`
    e.fill.background = hpFarbe(anteil)
    // Nahe Figuren bekommen einen etwas größeren Balken — dieselbe Logik wie
    // bei der Schrift, damit beides zusammenpasst.
    const s = Math.max(0.55, Math.min(1.35, 1.35 - dist / (HP_SICHT_M * 1.4)))
    e.bar.width = `${Math.round(HP_BREITE_PX * s)}px`
    e.bar.height = `${Math.max(3, Math.round(HP_HOEHE_PX * s))}px`
    if (!e.bar.isVisible) e.bar.isVisible = true
  }
}

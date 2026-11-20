import PocketBase, { LocalAuthStore } from 'pocketbase'
import { anchorOf } from './anchors.js'

// Resilience: proaktiver Token-Refresh und Catch-up nach Realtime-Reconnect.
// PB-Default-Token-Exp ist 7 Tage; 1h-Heartbeat lässt sehr viel Puffer und
// merkt serverseitig revoked Tokens zeitnah. Catch-up-Poll ist Safety-Net,
// falls PB_CONNECT mal nicht feuert oder ein SSE-Event verloren geht.
// Erstabruf ohne die Kinder von Sammelobjekten, die „erst beim Aufklappen
// laden" wollen. Wörtlich gleich mit containers.LAZY_FILTER (run-ui prüft das).
const LAZY_FILTER = "parent = '' || parent.container.load != 'on_expand'"
const TOKEN_REFRESH_INTERVAL_MS = 60 * 60 * 1000  // 1h
const CATCHUP_POLL_INTERVAL_MS  = 30 * 1000       // 30s
// Dedup-Fenster: ein PB_CONNECT-Trigger ignoriert refreshes, die innerhalb
// dieser Zeit nach dem letzten Refresh feuern — verhindert Doppel-Calls
// beim initialen Boot, wo connect() ohnehin direkt refreshObjects() macht.
const REFRESH_DEDUP_WINDOW_MS   = 5 * 1000        // 5s

/**
 * AjnaClient — Eine PocketBase-Verbindung zu **einem** Ajna-Server.
 *
 * Sieht aus wie die ursprüngliche AjnaManager-API, aber strikt mit
 * EINER PB-Instance. Die Federation-Schicht (AjnaManager) bündelt
 * mehrere dieser Clients und routet Operationen anhand der Composite-ID.
 *
 * **Composite-ID-Strategie:**
 * Composite-IDs (`"<serverId>:<rohId>"`) werden NUR auf `objects.id`
 * angewendet, weil das die Records sind, die durch die Engine (GameObject,
 * objectMap, Realtime-Routing) wandern und der Federation das Ziel-
 * Routing ermöglichen müssen. Foreign-Key-Felder (owner, members,
 * subgroups, ace.subject, ace.object …) bleiben roh — sie referenzieren
 * Records auf demselben Server, FK-zu-FK-Vergleiche bleiben damit
 * konsistent (raw vs. raw). Ebenso bleiben Gruppen-, ACE-, Invitation-
 * und User-IDs roh; Federation routet sie in Phase 1 immer am Default-
 * Client.
 *
 * Records bekommen alle ein `_origin = serverId`-Tag, damit Consumer
 * (UI-Server-Badges etc.) den Origin abfragen können, ohne IDs zu parsen.
 *
 * Eingehende ID-Parameter dürfen sowohl composite (`"<server>:<raw>"`)
 * als auch roh sein; `_toRaw()` macht beides idempotent.
 *
 * @example
 *   const client = new AjnaClient({ id: 'srv-home', url: 'http://home:8090' })
 *   await client.login('me@x', 'pwd')
 *   await client.connect()
 *   const obj = client.getObjects()[0]
 *   obj.id           // → "srv-home:2kjikgp1pvkc4p5"
 *   obj._origin      // → "srv-home"
 *   obj.owner        // → roh, z. B. "xyz789"  (FK auf users im selben Server)
 */
/**
 * Sagt, WELCHES FELD der Server abgelehnt hat.
 *
 * PocketBase antwortet auf eine Feldverletzung mit „Failed to create record."
 * — ohne Feld, ohne Grund. Die Einzelheiten stehen in `response.data`, werden
 * aber von niemandem gelesen, weil die Meldung oben so endgültig klingt.
 *
 * GEMESSEN AM 17.10.2026: Ein Agent, der Figuren neben fremde Objekte setzt,
 * scheiterte an drei von acht — `objects.name` fasst 32 Zeichen, seine Namen
 * waren 33 lang. Aus „Failed to create record." lässt sich das nicht
 * erschliessen; aus „name: muss höchstens 32 Zeichen lang sein" schon.
 *
 * Der ursprüngliche Fehler bleibt als `cause` erhalten, damit niemand Daten
 * verliert, die er auswerten wollte.
 */
async function mitFeldfehler(tun, was) {
  try {
    return await tun()
  } catch (err) {
    const felder = err?.response?.data
    if (!felder || typeof felder !== 'object') throw err
    const zeilen = Object.entries(felder)
      .map(([feld, d]) => `${feld}: ${d?.message || d?.code || 'abgelehnt'}`)
    if (!zeilen.length) throw err
    const neu = new Error(`Objekt ${was} abgelehnt — ${zeilen.join('; ')}`, { cause: err })
    neu.status = err?.status
    neu.response = err?.response
    throw neu
  }
}


export class AjnaClient {
  /**
   * @param {object} opts
   * @param {string} opts.id              — stabile Server-ID (UUID o. ä.)
   * @param {string} [opts.url]           — PocketBase-URL
   * @param {string} [opts.label]         — Anzeigename (UI)
   * @param {string} [opts.authStorageKey] — LocalStorage-Key für den Auth-Token
   *                                         (Default: `ajna_auth_<id>`).
   * @param {PocketBase} [opts.pb]        — vorkonfigurierte PB-Instance
   *                                         (überschreibt url + authStorageKey)
   */
  constructor(opts) {
    if (!opts?.id) throw new Error('AjnaClient: opts.id required')
    this.id = opts.id
    this.url = opts.url ?? opts.pb?.baseUrl ?? null
    this.label = opts.label ?? this.url ?? this.id

    if (opts.pb) {
      this.pb = opts.pb
    } else {
      // Pro Server eigener LocalAuthStore-Key, damit mehrere parallele
      // PB-Instances nicht denselben "pocketbase_auth"-Slot überschreiben.
      const storageKey = opts.authStorageKey ?? `ajna_auth_${this.id}`
      this.pb = new PocketBase(opts.url, new LocalAuthStore(storageKey))
    }

    /** @type {Map<string, object>}  composite-ID → record */
    this.objectMap = new Map()

    this._objectsChangedListeners = new Set()
    this._objectEventListeners = new Set()
    this._realtimeReady = false
    this._realtimeUnsubscribe = null

    // Resilience-State (Phase 5):
    this._tokenHeartbeatTimer = null
    this._catchupPollTimer = null
    this._connectUnsubscribe = null
    this._lastRefreshAt = 0
  }

  // ===================================================================
  //  Composite-ID-Helpers
  // ===================================================================

  /** Akzeptiert composite oder roh; gibt immer roh zurück. */
  _toRaw(id) {
    if (!id) return id
    const i = String(id).indexOf(':')
    return i < 0 ? id : id.slice(i + 1)
  }

  /** Für objects-Records: composite ID + `_origin`. */
  _rewriteRecord(record) {
    if (!record) return record
    if (typeof record.id === 'string' && !record.id.startsWith(`${this.id}:`)) {
      record.id = `${this.id}:${record.id}`
    }
    record._origin = this.id
    // Server-Basis-URL mitführen, damit relative Asset-Pfade (z. B.
    // appearance.gltf = "/models/Fox.glb") gegen DEN Server aufgelöst werden,
    // von dem das Objekt stammt — und nicht gegen die App-Origin. Ein Agent
    // kennt den öffentlichen Hostnamen des Clients nicht (Phone nutzt evtl.
    // einen anderen Alias als localhost), darum erst hier beim Empfang binden.
    record._serverUrl = this.url
    return record
  }

  /** Für nicht-objects-Records: nur `_origin` taggen, id bleibt roh. */
  _tagOrigin(record) {
    if (!record) return record
    record._origin = this.id
    return record
  }

  _tagOriginList(list) {
    return Array.isArray(list) ? list.map(r => this._tagOrigin(r)) : list
  }

  // ===================================================================
  //  Auth
  // ===================================================================

  async login(email, password) {
    return this.pb.collection('users').authWithPassword(email, password)
  }

  logout() {
    this.pb.authStore.clear()
  }

  isLoggedIn() {
    return this.pb.authStore.isValid
  }

  /**
   * Der Anmeldezustand in drei Worten — die EINE Quelle für alles, was ihn
   * anzeigt.
   *
   * WARUM DAS NÖTIG IST. `authStore.isValid` prüft die Ablaufzeit des Tokens,
   * `authStore.record` nur, ob überhaupt ein Datensatz liegt. Bei einem
   * ABGELAUFENEN Token sagen beide etwas anderes, und genau das war in der
   * Oberfläche zu sehen: „Einstellungen → Zugang" las den Datensatz und zeigte
   * „eingeloggt", die Serverliste las die Gültigkeit und zeigte nichts, und die
   * Anfragen liefen in 401 — also keine Inhalte. Drei Symptome, eine Ursache.
   *
   * `expired` ist deshalb ein eigener Zustand und nicht einfach `none`: wer
   * eben noch angemeldet war, soll das lesen können, statt vor einem
   * unerklärten Login-Formular zu sitzen.
   *
   * @returns {'none'|'valid'|'expired'}
   */
  sessionState() {
    if (this.pb.authStore.isValid) return 'valid'
    return (this.pb.authStore.record || this.pb.authStore.model) ? 'expired' : 'none'
  }

  /**
   * Prüft das gespeicherte Token GEGEN den Server (authRefresh) — anders als
   * isLoggedIn(), das nur lokal (authStore.isValid) prüft. Für die Server-UI,
   * damit „eingeloggt" echte Erreichbarkeit widerspiegelt.
   * @param {number} [timeoutMs=5000]
   * @returns {Promise<'logged-out'|'confirmed'|'revoked'|'unreachable'>}
   *   logged-out  — kein/abgelaufenes Token
   *   confirmed   — Server akzeptiert das Token
   *   revoked     — Server lehnt ab (401) → Token lokal geleert
   *   unreachable — Netz-/Server-Fehler oder Timeout → Token bleibt, unbestätigt
   */
  async verifySession(timeoutMs = 5000) {
    if (!this.pb.authStore.isValid) return 'logged-out'
    // Single-Flight + Cooldown — SCHLEIFENSCHUTZ: ein erfolgreicher authRefresh
    // speichert ein NEUES Token → authStore.onChange → serversChanged → der
    // ServerDialog rendert und verifiziert erneut → Endlosschleife, die den
    // Browser mit Requests flutet (ERR_INSUFFICIENT_RESOURCES, UI eingefroren).
    // Deshalb: parallele Aufrufe teilen EINEN Request, und ein Ergebnis gilt
    // 30 s — egal wie oft Dialog/Manager in der Zeit fragen.
    const now = Date.now()
    if (this._verifyInflight) return this._verifyInflight
    if (this._verifyResult && now - (this._verifyAt || 0) < 30000) return this._verifyResult
    this._verifyInflight = (async () => {
      try {
        await Promise.race([
          this.pb.collection('users').authRefresh(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))
        ])
        return 'confirmed'
      } catch (err) {
        if (err?.status === 401) { this.pb.authStore.clear(); return 'revoked' }
        return 'unreachable'
      }
    })()
    try {
      const res = await this._verifyInflight
      this._verifyResult = res
      this._verifyAt = Date.now()
      return res
    } finally {
      this._verifyInflight = null
    }
  }

  /**
   * Aktuell eingeloggter User auf DIESEM Server. ID wird composite-form
   * normalisiert, damit Vergleiche mit Object-Owner-Feldern konsistent
   * möglich sind — Foreign-Keys werden NICHT vom Server umgeschrieben,
   * deshalb wandelt der Caller bei Bedarf via composeId() um.
   */
  currentUser() {
    // AN DIE GÜLTIGKEIT GEBUNDEN. Ein abgelaufenes Token ist keine Anmeldung,
    // und ein Datensatz, der eine vortäuscht, ist schlimmer als keiner: jeder
    // Aufrufer prüft hiermit „bin ich angemeldet?", und die Antwort muss
    // dieselbe sein wie die von isLoggedIn(). Wer den Datensatz trotzdem
    // braucht — etwa um nach dem Ablauf noch zu sagen, WER abgemeldet wurde —
    // nimmt currentUserRaw().
    if (!this.pb.authStore.isValid) return null
    const u = this.pb.authStore.record || this.pb.authStore.model || null
    return u ? { ...u, _origin: this.id } : null
  }

  /** Roher User-Record ohne ID-Umschrift — für Federation-internen Gebrauch. */
  currentUserRaw() {
    return this.pb.authStore.record || this.pb.authStore.model || null
  }

  /**
   * Eigenen Nutzerdatensatz ändern (Anzeigename, Telefon, app_data …).
   *
   * Anwendungen speichern ihre nutzerbezogenen Daten in `app_data`, unter
   * ihrem eigenen Schlüssel — genau dafür ist das Feld generisch. Ohne diese
   * Methode musste jede Anwendung dafür an der Bibliothek vorbei auf das
   * PocketBase-SDK greifen; das ist der einzige Grund, warum es sie gibt.
   *
   * Fremde Nutzer ändert das NICHT: die Rechteregel der users-Collection
   * lässt nur den eigenen Datensatz zu. Wer das für andere braucht, ist ein
   * Agent mit Superuser-Rechten und arbeitet ohnehin nicht mit dieser Klasse.
   *
   * @param {object} fields  zu ändernde Felder
   * @returns {Promise<object>} der aktualisierte Datensatz (composite-ID)
   */
  async updateCurrentUser(fields) {
    const me = this.currentUserRaw()
    if (!me) throw new Error('nicht eingeloggt')
    const rec = await this.pb.collection('users').update(me.id, fields)
    return { ...rec, _origin: this.id }
  }

  onAuthChanged(callback) {
    return this.pb.authStore.onChange((_token, record) =>
      callback(record ? { ...record, _origin: this.id } : null)
    )
  }

  // ===================================================================
  //  Connect / Disconnect
  // ===================================================================

  async connect() {
    // Boot-Refresh: prüft, ob das gespeicherte Token serverseitig noch
    // akzeptiert wird. `authStore.isValid` macht nur eine lokale JWT-Exp-
    // Prüfung — ein revoked Token oder ein PB-Restart mit gesäuberter
    // Session bleibt sonst unbemerkt, bis der erste Request 401 wirft.
    // SDK leert den AuthStore bei 401 NICHT von selbst, das machen wir hier.
    if (this.pb.authStore.isValid) {
      try {
        await this.pb.collection('users').authRefresh()
      } catch (err) {
        if (err?.status === 401) {
          console.warn(`[ajna:${this.id}] gespeichertes Token revoked → authStore geleert`)
          this.pb.authStore.clear()
        } else {
          // Netz-Fehler etc.: Token bleibt, Heartbeat probiert später erneut.
          console.warn(`[ajna:${this.id}] boot authRefresh fehlgeschlagen:`, err?.message || err)
        }
      }
    }

    this._startTokenHeartbeat()
    this._wireRealtimeReconnect()
    this._startCatchupPoll()

    await this.refreshObjects()
  }

  async disconnect() {
    this._stopTokenHeartbeat()
    this._stopCatchupPoll()
    this._unwireRealtimeReconnect()

    if (typeof this._realtimeUnsubscribe === 'function') {
      try { this._realtimeUnsubscribe() } catch {}
    }
    this._realtimeUnsubscribe = null
    this._realtimeReady = false
    this.objectMap.clear()
    // World-View nachziehen — sonst bleiben die Objekte dieses Clients
    // im merged Snapshot stehen, bis der nächste Realtime-Event kommt.
    this._emitObjectsChanged()
    try { await this.pb.realtime.unsubscribe() } catch {}
  }

  // ===================================================================
  //  Objects — Read
  // ===================================================================

  getObjects() {
    return Array.from(this.objectMap.values())
  }

  getObjectById(id) {
    // Erlaubt composite ODER roh — wir indexieren intern composite.
    if (typeof id === 'string' && id.includes(':')) return this.objectMap.get(id)
    return this.objectMap.get(`${this.id}:${id}`)
  }

  /**
   * Den Objektbestand neu holen.
   *
   * SINGLE-FLIGHT, UND DAS IST EIN SCHLEIFENSCHUTZ. Diese Methode feuert am
   * Ende `objectsChanged` — ein Aufrufer, der in genau diesem Ereignis wieder
   * `refreshObjects()` ruft (eine naheliegende Art, eine Liste aktuell zu
   * halten), dreht sich sonst im Kreis. Früher brach das SDK den Kreis durch
   * Auto-Stornierung ab; seit `requestKey: null` tut es das nicht mehr, und aus
   * der Fehlermeldung wurde eine Endlosschleife von Vollabrufen.
   *
   * Gemeldet am 20.10.2026 aus HeimatRadars Orga-Sicht: „Die Anmeldungen
   * liessen sich nicht laden" bei jeder Freigabe — das war der abgebrochene
   * Zwilling. Parallele Aufrufe teilen deshalb EINEN Abruf; dasselbe Mittel
   * wie bei `verifySession`.
   */
  async refreshObjects() {
    if (this._refreshInflight) return this._refreshInflight
    this._refreshInflight = this._refreshObjectsNow()
      .finally(() => { this._refreshInflight = null })
    return this._refreshInflight
  }

  async _refreshObjectsNow() {
    // Timestamp VOR dem Request stempeln — der Catch-up-Trigger aus
    // PB_CONNECT prüft das Fenster, um Doppel-Calls beim Boot zu sparen.
    this._lastRefreshAt = Date.now()
    // `requestKey: null` schaltet die Auto-Stornierung des SDK ab.
    //
    // WARUM: Ohne Schlüssel storniert das SDK eine laufende Anfrage, sobald eine
    // gleichartige startet. Beim Boot passiert genau das zwischen `connect()`
    // und dem Nachzieher aus PB_CONNECT — der Erstabruf fliegt, und sein `await`
    // wirft einen „AbortError" bis in den Agenten, der daran stirbt. Mit
    // wachsendem Objektbestand dauert der Erstabruf länger und trifft das
    // Nachzieher-Fenster zuverlässig; aus der gelegentlichen Flanke wurde ein
    // Agent, der gar nicht mehr hochkam.
    //
    // Den Abbruch bloss abzufangen wäre schlimmer: Der Aufrufer liefe mit einer
    // LEEREN Objektliste weiter — ein Agent fand daraufhin sein eigenes Werkzeug
    // nicht und legte ein zweites an. Lieber gar nicht erst stornieren lassen.
    //
    // Kinder eines Sammelobjekts mit „erst beim Aufklappen laden" bleiben
    // draussen (dieselbe Zeichenkette wie containers.LAZY_FILTER — hier
    // wiederholt, weil Agenten diesen Client ohne die Oberfläche laden);
    // loadChildren() holt sie, wenn der Spieler aufklappt.
    // Ein Server ohne die Sammelobjekt-Felder (älteres Schema) antwortet auf den
    // Filter mit 400 — dann ohne Filter laden und es sich für diesen Client merken,
    // sonst spammt jeder Catch-up-Poll den Fehler (in der App gegen den
    // Produktionsserver gesehen, 20.11.).
    let objects
    try {
      objects = await this.pb.collection('objects').getFullList(this._lazyFilterOk === false ? { requestKey: null } : { requestKey: null, filter: LAZY_FILTER })
    } catch (err) {
      if (err?.status === 400 && this._lazyFilterOk !== false) {
        this._lazyFilterOk = false
        console.warn(`[ajna:${this.id}] Server kennt die Sammelobjekt-Felder nicht — Abruf ohne Filter`)
        objects = await this.pb.collection('objects').getFullList({ requestKey: null })
      } else throw err
    }
    this.objectMap.clear()
    for (const o of objects) {
      this._rewriteRecord(o)
      this.objectMap.set(o.id, o)
    }
    this._emitObjectsChanged()
    await this._ensureRealtime()
    return this.getObjects()
  }

  // ===================================================================
  //  Objects — Write
  // ===================================================================

  async createObject(data) {
    const obj = this._rewriteRecord(
      await mitFeldfehler(() => this.pb.collection('objects').create(data), 'anlegen'))
    this.objectMap.set(obj.id, obj)
    this._emitObjectsChanged()
    return obj
  }

  // ── Verankerung (docs/marker.md): Tag-Liste am Objekt ─────────────────
  /** Current anchor as stored (normalised), or an empty one. */
  anchorOf(id) {
    const rec = this.getObjectById(id)
    return anchorOf(rec) || { mode: 'fixed', tags: [], legacy: null }
  }

  /** Add a tag ({kind, dict, id, sizeM, pose?}) to the object's anchor. */
  async addAnchorTag(id, tag) {
    const rec = this.getObjectById(id)
    const a = anchorOf(rec) || { mode: 'fixed', tags: [] }
    const tags = [...a.tags, tag]
    return this.updateObject(id, { state: { ...(rec?.state || {}), anchor: { mode: a.mode, tags } } })
  }

  /** Remove the tag at `index` — the others keep their poses (the object frame is the reference). */
  async removeAnchorTag(id, index) {
    const rec = this.getObjectById(id)
    const a = anchorOf(rec)
    if (!a) return rec
    const tags = a.tags.filter((_, i) => i !== index)
    const state = { ...(rec?.state || {}) }
    if (tags.length) state.anchor = { mode: a.mode, tags }
    else { delete state.anchor; delete state.marker }
    return this.updateObject(id, { state })
  }

  /** 'fixed' (player snaps to the tag) or 'mobile' (object follows the tag). */
  async setAnchorMode(id, mode) {
    const rec = this.getObjectById(id)
    const a = anchorOf(rec)
    if (!a) throw new Error('Objekt hat keine Verankerung')
    return this.updateObject(id, { state: { ...(rec?.state || {}), anchor: { mode: mode === 'mobile' ? 'mobile' : 'fixed', tags: a.tags } } })
  }

  async updateObject(id, data) {
    const raw = this._toRaw(id)
    const obj = this._rewriteRecord(
      await mitFeldfehler(() => this.pb.collection('objects').update(raw, data), 'ändern'))
    this.objectMap.set(obj.id, obj)
    this._emitObjectsChanged()
    return obj
  }

  /**
   * @param {string} id
   * @param {{children?: 'delete'|'detach'}} [o]  ein Sammelobjekt mit Inhalt
   *        braucht die Ansage — ohne sie antwortet der Server 409 has_children
   */
  async deleteObject(id, { children = null } = {}) {
    const raw = this._toRaw(id)
    await this.pb.collection('objects').delete(raw, children ? { query: { children } } : {})
    this.objectMap.delete(`${this.id}:${raw}`)
    this._emitObjectsChanged()
  }

  /** Kinder eines Sammelobjekts nachladen — für „erst beim Aufklappen laden". */
  async loadChildren(id) {
    const raw = this._toRaw(id)
    const kids = await this.pb.collection('objects').getFullList({ requestKey: null, filter: `parent = "${raw}"` })
    for (const k of kids) { this._rewriteRecord(k); this.objectMap.set(k.id, k) }
    this._emitObjectsChanged()
    return kids
  }

  /**
   * Einen ganzen Baum in einem Aufruf anlegen (POST /api/objects/tree,
   * docs/sammelobjekte.md). `objects` sind gewöhnliche Objekte mit
   * `children: [...]`; Wurzeln dürfen `parent` (rohe ID) tragen.
   * @returns {Promise<{ok:boolean, count:number, objects:Array}>}
   */
  async createTree(objects) {
    const res = await this.pb.send('/api/objects/tree', { method: 'POST', body: { objects } })
    // refreshObjects, nicht loadObjects — das gibt es nur am Manager. Beim
    // ersten Start des Directors stand die Truhe deshalb leer da.
    await this.refreshObjects()
    return res
  }

  // ── Sammelobjekte (docs/sammelobjekte.md) ─────────────────────────────
  // Alles, was ein Agent oder die Oberfläche mit Sammelobjekten tut, läuft
  // über diese Methoden — kein `updateObject({ parent })` von Hand.

  /**
   * Ein Objekt zum Sammelobjekt machen (`container: {}` oder mit Angaben
   * badge/view/expanded/load) oder es wieder zum einfachen Objekt machen
   * (`null`; geht nur, solange es leer ist — sonst 409 has_children).
   */
  async setContainer(id, container = {}) {
    return this.updateObject(id, { container: container === null ? null : { ...container } })
  }

  /**
   * „Hierin platzieren": `id` kommt in das Sammelobjekt `containerId`.
   * Ohne Angabe bleibt es stehen, wo es steht (der Server rechnet den
   * Versatz aus). `local` setzt den Versatz ausdrücklich ({east, north, up,
   * heading} in Metern/Grad relativ zum Sammelobjekt); `lat`/`lon`/`altitude`
   * setzen stattdessen eine neue Weltlage, aus der der Versatz folgt.
   * Braucht `edit` auf beiden Objekten.
   */
  async placeInto(id, containerId, { local = null, lat, lon, altitude } = {}) {
    const patch = { parent: this._toRaw(containerId) }
    if (local) patch.local = { ...local }
    else if (lat !== undefined && lon !== undefined) {
      patch.lat = lat; patch.lon = lon
      if (altitude !== undefined) patch.altitude = altitude
    } else patch.local = { from: 'world' }
    return this.updateObject(id, patch)
  }

  /** „Herausnehmen": eine Ebene höher (der Server macht das), die Weltlage bleibt. */
  async takeOut(id) {
    return this.updateObject(id, { parent: '' })
  }

  /** Den Versatz eines eingehängten Objekts ändern ({east, north, up, heading}). */
  async setLocal(id, local) {
    return this.updateObject(id, { local: { ...local } })
  }

  /** Das Sammelobjekt, in dem `id` hängt — aus dem Zwischenspeicher, oder null. */
  parentOf(id) {
    const rec = this.objectMap.get(this._composite(id))
    const p = rec && rec.parent ? this._toRaw(rec.parent) : ''
    return p ? (this.objectMap.get(`${this.id}:${p}`) || null) : null
  }

  /** Die direkten Kinder von `id` — aus dem Zwischenspeicher (nachladen: loadChildren). */
  childrenOf(id) {
    const raw = this._toRaw(id)
    const kids = []
    for (const o of this.objectMap.values()) if (o.parent && this._toRaw(o.parent) === raw) kids.push(o)
    return kids
  }

  /** Alle Nachfahren von `id`, Ebene für Ebene — aus dem Zwischenspeicher. */
  descendantsOf(id) {
    const out = [], seen = new Set()
    const queue = [this._toRaw(id)]
    while (queue.length) {
      const cur = queue.shift()
      for (const k of this.childrenOf(cur)) {
        if (seen.has(k.id)) continue
        seen.add(k.id); out.push(k); queue.push(k.id)
      }
    }
    return out
  }

  _composite(id) { return String(id).includes(':') ? id : `${this.id}:${id}` }

  async setAnimation(id, state) {
    return this.updateObject(id, { animation_state: state })
  }

  async moveObject(id, lat, lon, altitude = undefined) {
    const patch = altitude === undefined ? { lat, lon } : { lat, lon, altitude }
    return this.updateObject(id, patch)
  }

  // ===================================================================
  //  Quests / Handel (server-autoritativ, gedeckte Belohnungen)
  // ===================================================================
  //
  // Ein Auftrag ist ein Objekt `type: "call"`. Belohnungen werden NIE erzeugt:
  // sie sind echte Objekte aus dem Inventar des Ausstellers, die beim Posten
  // treuhänderisch gebunden werden. Der Abschluss ist ein atomarer Tausch
  // (requiresItems ↔ rewardItems) — deshalb läuft alles über Server-Routen.

  /**
   * Auftrag veröffentlichen und die Belohnung treuhänderisch binden.
   * Nur der Aussteller; jedes Reward-Item muss in SEINEM Inventar liegen.
   *
   * `verify` bestimmt, WER über den Abschluss entscheidet:
   *   • 'items' (Default) — der Server, deterministisch (geforderte Items da?).
   *   • 'agent'           — DU als Aussteller mit eigener Logik (Monster erlegt,
   *     Ort erreicht, …). Der Spieler löst completeQuest() aus, der Auftrag geht
   *     auf 'pending', du bekommst ihn über onQuestPending() und entscheidest
   *     per approveQuest()/rejectQuest().
   *
   * Forderungen an den Spieler gehen auf zwei Arten:
   *   • `requires`      — Gattung + Anzahl, z. B.
   *     `[{ match: { name: 'Wolfsfell' }, count: 3 }]` („bring mir 3 Wolfsfelle").
   *     Der Server sucht sie beim Abschluss im Inventar des Spielers.
   *   • `requiresItems` — konkrete Instanzen („bring mir GENAU dieses Objekt").
   *
   * `repeatable` macht den Auftrag mehrfach spielbar: pro Durchlauf werden nur
   * `rewardPerRun` Gegenstände aus dem hinterlegten Vorrat ausgezahlt, danach
   * geht er zurück auf „offen" — bis der Vorrat erschöpft ist. Der Vorrat
   * begrenzt die Wiederholungen also von selbst (nichts wird erzeugt).
   *
   * @param {string} callId
   * @param {{rewardItems: string[], requires?: Array<{match:{type?:string,name?:string,tag?:string},count?:number}>,
   *          requiresItems?: string[], verify?: 'items'|'agent',
   *          repeatable?: boolean, rewardPerRun?: number}} opts
   */
  async publishQuest(callId, { rewardItems = [], requires = [], requiresItems = [], verify = 'items', repeatable = false, rewardPerRun = 1 } = {}) {
    const raw = this._toRaw(callId)
    return this.pb.send(`/api/objects/${raw}/quest/publish`, {
      method: 'POST',
      body: {
        rewardItems: rewardItems.map(id => this._toRaw(id)),
        requiresItems: requiresItems.map(id => this._toRaw(id)),
        requires,
        verify,
        repeatable,
        rewardPerRun
      }
    })
  }

  /**
   * Auftrag annehmen (jeder mit view-Recht; hält ihn für dich reserviert).
   *
   * `ort` trägt den Standort bei, falls der Auftrag „nur vor Ort" verlangt —
   * entweder als Koordinate (`at`) oder nur als „ich bin im Umkreis" (`nah`).
   * WAS davon rausgeht, entscheidet der Manager anhand der Freigabe-Stufe;
   * hier wird nur weitergereicht.
   *
   * @param {string} callId
   * @param {{at?: {lat, lon}, nah?: boolean}|null} [ort]
   */
  async acceptQuest(callId, ort = null) {
    const raw = this._toRaw(callId)
    return this.pb.send(`/api/objects/${raw}/quest/accept`, { method: 'POST', body: ort || {} })
  }

  /**
   * Auftrag abschließen: geforderte Items gehen an den Aussteller, die
   * hinterlegte Belohnung an dich — atomar und serverseitig geprüft.
   *
   * Bei Aufträgen in der echten Welt gibt es nichts abzugeben; dort verlangt
   * der Auftrag einen NACHWEIS (`state.call.nachweis`). `proof` trägt ihn bei:
   * `{note, photos[], at:{lat,lon}}`. Fehlt etwas, antwortet der Server mit 400
   * und einer Liste der Lücken statt mit einem stillen Fehlschlag.
   *
   * @param {string} callId
   * @param {{note?: string, photos?: string[], at?: {lat:number, lon:number}}} [proof]
   */
  async completeQuest(callId, proof = null) {
    const raw = this._toRaw(callId)
    const body = proof ? { proof } : {}
    return this.pb.send(`/api/objects/${raw}/quest/complete`, { method: 'POST', body })
  }

  /**
   * Beweisbilder zu einem Auftrag ablegen — VOR dem Melden.
   *
   * Warum vorher und als eigener Datensatz: Ein Dateifeld kann eine JSON-Route
   * nicht entgegennehmen, und die Größen-/Typprüfung soll die Collection
   * machen, nicht handgeschriebener Code. Die Kennung des Datensatzes wandert
   * dann als `proof.proofId` in `quest/complete`; der Server prüft dort, dass
   * er dem Melder und diesem Auftrag gehört.
   *
   * Die Bilder müssen bereits aufbereitet sein (verkleinert, ohne Metadaten) —
   * siehe core/BildAufbereitung.js.
   *
   * @param {string} callId    Auftrags-ID (composite oder roh)
   * @param {{marke: string, bilder: File[], notiz?: string}} o
   */
  async ladeNachweisHoch(callId, { marke, bilder = [], notiz = '' }) {
    const raw = this._toRaw(callId)
    const ich = this.pb.authStore.record?.id
    if (!ich) throw new Error('nicht angemeldet')
    const fd = new FormData()
    fd.append('call', raw)
    fd.append('user', ich)
    fd.append('submission', String(marke || '').slice(0, 40))
    if (notiz) fd.append('note', String(notiz).slice(0, 500))
    for (const b of bilder.slice(0, 3)) fd.append('images', b)
    return this._tagOrigin(await this.pb.collection('quest_proofs').create(fd))
  }

  /** Beweis-Datensätze zu einem Auftrag (nur Melder und Aussteller sehen sie). */
  async nachweiseZu(callId) {
    const raw = this._toRaw(callId)
    return (await this.pb.collection('quest_proofs').getFullList({
      filter: `call = "${raw}"`, sort: '-created',
    })).map(r => this._tagOrigin(r))
  }

  /**
   * Adresse eines Beweisbildes; `thumb` z. B. "320x240" für die Übersicht.
   *
   * Der Name der Methode wechselte in der SDK-Reihe (getUrl → getURL). Beide
   * abfragen, statt sich auf eine Fassung festzulegen — ein kaputter Bildlink
   * wäre ein stiller Fehler, den niemand im Log sieht.
   */
  nachweisBildUrl(rec, dateiname, { thumb = '', token = '' } = {}) {
    const opt = {}
    if (thumb) opt.thumb = thumb
    // OHNE TOKEN GIBT ES KEIN BILD. `quest_proofs.images` ist `protected`
    // (Migration 1789100000): PocketBase prüft den Abruf gegen die `viewRule`
    // des Datensatzes, braucht dafür aber einen Datei-Token. Fehlt er, kommt
    // 403 — ein kaputtes Bild, nicht ein fremdes.
    if (token) opt.token = token
    const f = this.pb.files
    if (typeof f?.getURL === 'function') return f.getURL(rec, dateiname, opt)
    if (typeof f?.getUrl === 'function') return f.getUrl(rec, dateiname, opt)
    return this.pb.getFileUrl(rec, dateiname, opt)
  }

  /**
   * Kurzlebiger Datei-Token für geschützte Dateien.
   *
   * ER IST KEIN RECHT, SONDERN EIN AUSWEIS. PocketBase prüft den Abruf
   * zusätzlich gegen die `viewRule` des Datensatzes — der Token sagt nur, WER
   * fragt. Deshalb ist es unbedenklich, ihn an eine Bildadresse zu hängen.
   *
   * ZWISCHENGESPEICHERT, ABER KURZ. Die Vorgabe der Instanz liegt bei etwa
   * zwei Minuten; wir behalten ihn 60 Sekunden und holen dann neu. Längeres
   * Festhalten hiesse, dass eine offen stehende Ansicht irgendwann lauter
   * abgelaufene Adressen zeigt — und ein abgelaufener Token ist von einem
   * fehlenden Recht nicht zu unterscheiden, also eine schlechte Fehlermeldung.
   */
  async fileToken() {
    const jetzt = Date.now()
    if (this._fileToken && jetzt < (this._fileTokenBis || 0)) return this._fileToken
    // Nebenläufige Aufrufe teilen EINEN Request — eine Abnahme-Ansicht mit
    // sechs Bildern soll nicht sechs Token ziehen.
    if (this._fileTokenInflight) return this._fileTokenInflight
    this._fileTokenInflight = (async () => {
      try {
        const t = await this.pb.files.getToken()
        this._fileToken = t
        this._fileTokenBis = Date.now() + 60_000
        return t
      } catch (err) {
        console.warn('[ajna] Datei-Token:', err?.message || err)
        return ''
      } finally {
        this._fileTokenInflight = null
      }
    })()
    return this._fileTokenInflight
  }

  /**
   * Regionsliste der Aufträge. Der Server entscheidet, was ich sehen und
   * annehmen darf — der Client baut diese Regeln nicht nach.
   *
   * @param {{lat?: number, lon?: number, radius?: number, mine?: boolean}} [opts]
   */
  async questsNear({ lat, lon, radius = 2000, mine = false } = {}) {
    const p = new URLSearchParams()
    if (Number.isFinite(lat) && Number.isFinite(lon)) { p.set('lat', String(lat)); p.set('lon', String(lon)) }
    if (radius) p.set('radius', String(radius))
    if (mine) p.set('mine', '1')
    // Eigener requestKey je Variante. QuestService.laden() feuert Region- und
    // mine-Abfrage parallel über Promise.all; beide gehen an denselben Pfad.
    // Ohne eigenen Schlüssel leitet das SDK für beide denselben ab und storniert
    // die erste — Symptom: "The request was autocancelled" und eine leere Liste.
    // Nicht requestKey:null, damit die nützliche Seite erhalten bleibt: eine
    // neue Regionsabfrage soll eine noch laufende, veraltete weiterhin ablösen.
    const res = await this.pb.send(`/api/quests/near?${p.toString()}`, {
      method: 'GET',
      requestKey: mine ? 'quests-near-mine' : 'quests-near-region',
    })
    const liste = Array.isArray(res?.quests) ? res.quests : []
    // Dieselben zusammengesetzten IDs wie bei Objekten — ein Auftrag IST ein
    // Objekt, und jede Aktion darauf muss wieder beim richtigen Server landen.
    for (const q of liste) this._rewriteRecord(q)
    return { quests: liste, karma: Number(res?.karma) || 0 }
  }

  /**
   * Schwarm-Abnahme: eine Einreichung bestätigen oder zurückweisen.
   * Eine Stimme je Person und Einreichungs-Durchgang.
   *
   * @param {string} callId
   * @param {'ok'|'nein'} verdict
   * @param {string} [note] Begründung — bei Ablehnung sinnvoll.
   */
  async confirmQuest(callId, verdict, note = '') {
    const raw = this._toRaw(callId)
    const body = { verdict }
    if (note) body.note = note
    return this.pb.send(`/api/objects/${raw}/quest/confirm`, { method: 'POST', body })
  }

  /**
   * Angenommenen Auftrag zurückgeben (nur der Bearbeiter). Der Auftrag bleibt
   * ausgeschrieben und ist sofort wieder zu haben — anders als cancelQuest(),
   * das die AUSSCHREIBUNG des Ausstellers beendet.
   */
  async abandonQuest(callId) {
    const raw = this._toRaw(callId)
    return this.pb.send(`/api/objects/${raw}/quest/abandon`, { method: 'POST', body: {} })
  }

  /** Auftrag abbrechen (nur Aussteller) — gibt die Treuhand wieder frei. */
  async cancelQuest(callId) {
    const raw = this._toRaw(callId)
    return this.pb.send(`/api/objects/${raw}/quest/cancel`, { method: 'POST', body: {} })
  }

  /**
   * Für Agents (verify: 'agent'): Abschluss freigeben, nachdem die EIGENE
   * Bedingung erfüllt ist. Der Server prüft weiter die Deckung und tauscht
   * atomar — freigeben kannst du also nur deine eigene hinterlegte Treuhand.
   * Über `requiresItems` bestimmst du dabei SELBST, welche Gegenstände
   * eingezogen werden — damit lassen sich Mengen-/Gattungs-/Sonderregeln
   * komplett agent-seitig abbilden. Der Server prüft nur, dass sie dem Spieler
   * gehören (und dass die Belohnung gedeckt ist).
   *
   * @param {string} callId
   * @param {{user?: string, requiresItems?: string[]}} [opts] Completer; sonst pendingBy/claimedBy.
   */
  async approveQuest(callId, { user, requiresItems = [] } = {}) {
    const raw = this._toRaw(callId)
    const body = {}
    if (user) body.user = this._toRaw(user)
    if (requiresItems.length) body.requiresItems = requiresItems.map(id => this._toRaw(id))
    return this.pb.send(`/api/objects/${raw}/quest/approve`, { method: 'POST', body })
  }

  /** Für Agents: Abschluss ablehnen — Auftrag geht zurück in den Umlauf. */
  async rejectQuest(callId, { reason } = {}) {
    const raw = this._toRaw(callId)
    return this.pb.send(`/api/objects/${raw}/quest/reject`, { method: 'POST', body: reason ? { reason } : {} })
  }

  /**
   * Für Agents: feuert, wenn zu einem EIGENEN Auftrag eine Abschluss-Prüfung
   * ansteht (Status 'pending'). Hier gehört die freie Agent-Logik hin — prüfe
   * was immer du willst (Monster erlegt, Spieler am Ort, Uhrzeit …) und rufe
   * dann approveQuest() oder rejectQuest().
   *
   * @param {(call: object, ctx: {completer: string|null}) => void} callback
   * @returns {() => void} unsubscribe
   */
  onQuestPending(callback) {
    return this.onObjectEvent((record, action) => {
      if (action === 'delete' || record?.type !== 'call') return
      const c = record.state?.call
      if (!c || c.status !== 'pending') return
      if (record.owner !== this.currentUser()?.id) return   // nur eigene Aufträge
      try { callback(record, { completer: c.pendingBy || c.claimedBy || null }) }
      catch (err) { console.warn('[quest] onQuestPending handler:', err?.message || err) }
    })
  }

  // ===================================================================
  //  Subscriptions
  // ===================================================================

  onObjectsChanged(listener) {
    this._objectsChangedListeners.add(listener)
    return () => this._objectsChangedListeners.delete(listener)
  }

  /**
   * Collection-weiter Realtime-Hook MIT Action. Liefert pro Event
   * `(record, action)` mit action ∈ {create, update, delete} aus dem
   * `objects`-`*`-Abo — anders als onObjectsChanged (nur Snapshot) und
   * watchObject (nur für eine bekannte ID). Für Agents/Bridges, die auf
   * neue/geänderte Objekte action-abhängig reagieren. Feuert NICHT für den
   * initialen Load (der läuft über refreshObjects/getFullList, nicht über
   * das Abo). Gibt unsubscribe zurück.
   */
  onObjectEvent(listener) {
    this._objectEventListeners.add(listener)
    return () => this._objectEventListeners.delete(listener)
  }

  async watchObject(id, callback) {
    const raw = this._toRaw(id)
    return this.pb.collection('objects').subscribe(raw, e => {
      const rec = this._rewriteRecord(e.record)
      if (e.action === 'delete') this.objectMap.delete(rec.id)
      else this.objectMap.set(rec.id, rec)
      this._emitObjectsChanged()
      callback(rec, e.action)
    })
  }

  // ===================================================================
  //  Interaktionen
  // ===================================================================

  async interact(objectId, action, payload) {
    const raw = this._toRaw(objectId)
    const body = payload === undefined ? { action } : { action, payload }
    return this.pb.send(`/api/objects/${raw}/interact`, { method: 'POST', body })
  }

  /**
   * Interaktionen an einem Objekt abonnieren.
   *
   * EIN Ereignis, ZWEI Themen (Server: /api/objects/{id}/interact):
   *   `interact:<id>:owner` — die volle Fassung `{ action, source, ts, payload }`,
   *     nur für den Betreiber des Objekts (Besitzer oder ACE-Recht `owner`);
   *     der Realtime-Wächter lässt sonst niemanden darauf.
   *   `interact:<id>` — `{ action, ts }` für alle, die das Objekt sehen;
   *     `source` steht nur im Echo an den Auslöser selbst, damit sein Viewer
   *     die Reaktion nicht doppelt zeigt. `payload` kommt hier nie an.
   * Der Server stellt je Client genau EINE der beiden zu; wer beide Themen
   * hält, bekommt die volle Fassung.
   *
   * `owner: true` (Vorgabe, für Agents) abonniert beide — ist das Konto nicht
   * Betreiber, filtert der Wächter das Betreiber-Thema still heraus und es
   * bleibt die öffentliche Fassung. Viewer, die je Weltobjekt ein Abo halten,
   * setzen `owner: false` (AjnaManager.subscribeInteract): sie brauchen nur
   * `action`, und jedes Betreiber-Thema kostete dem Wächter eine Abfrage.
   *
   * @param {string} objectId
   * @param {(evt: {action:string, source?:string|null, ts:string, payload?:any}) => void} callback
   * @param {{owner?: boolean}} [opts]
   * @returns {Promise<() => void>} unsubscribe (für beide Themen)
   */
  async onInteract(objectId, callback, { owner = true } = {}) {
    const raw = this._toRaw(objectId)
    const subscribe = (topic) => this.pb.realtime.subscribe(topic, msg => {
      let data
      try { data = typeof msg === 'string' ? JSON.parse(msg) : msg }
      catch { data = { action: '?', raw: msg } }
      callback(data)
    })
    const offs = [await subscribe(`interact:${raw}`)]
    if (owner) offs.push(await subscribe(`interact:${raw}:owner`))
    return () => { for (const off of offs) { try { off() } catch {} } }
  }

  // ===================================================================
  //  Agent-Kommandos (objektlos)
  // ===================================================================
  // Für Aktionen, die an KEINEM Objekt hängen („erzeuge hier ein Monster").
  // Reiner Transport — der Agent entscheidet, was er annimmt, und drosselt.

  /**
   * Kommando an einen Agent schicken.
   * @param {string} source   Agent-Quelle, z. B. 'world-director'
   * @param {string} command  Kommando-Name, z. B. 'spawn'
   * @param {any} [payload]
   * @returns {Promise<{ok:boolean, delivered:number}>} delivered=0 → Agent läuft nicht
   */
  async sendAgentCommand(source, command, payload) {
    return this.pb.send(`/api/agents/${encodeURIComponent(source)}/command`, {
      method: 'POST', body: { command, payload }
    })
  }

  // ===================================================================
  //  Chat — Nachrichten an EINEN Empfänger
  // ===================================================================

  /**
   * Nachricht an ein Konto schicken.
   *
   * Nutzer-zu-Nutzer, nicht objektgebunden: Dieselbe Bahn trägt Gespräche mit
   * Figuren, Direktnachrichten und später einen Weltchat. `object` ist reiner
   * Kontext — spricht ein Spieler eine Figur an, geht die Nachricht an deren
   * KONTO (`objects.owner`), und der Agent erfährt darin, welche seiner Figuren
   * gemeint war.
   *
   * Ephemer: kein Datenbankschreibvorgang, wer offline ist bekommt nichts.
   *
   * `ephemeral: true` bittet den Empfänger, den Inhalt ANZUZEIGEN, aber NICHT
   * ZU SPEICHERN — für Auskünfte, die ein Agent im Auftrag des Spielers abruft
   * und die niemand liegen lassen soll. Ajnas Client hält sich daran: solche
   * Zeilen landen nicht im gespeicherten Verlauf. Es ist eine Kennzeichnung,
   * keine Durchsetzung (siehe `docs/fluechtige-daten.md`).
   *
   * @param {string} to      Konto-ID des Empfängers (roh oder composite)
   * @param {{text: string, object?: string, meta?: any, ephemeral?: boolean}} msg
   * @returns {Promise<{ok:boolean, delivered:number}>} delivered=0 → niemand verbunden
   */
  async sendChat(to, { text, object = null, meta = null, ephemeral = false } = {}) {
    return this.pb.send('/api/chat/send', {
      method: 'POST',
      body: {
        to: this._toRaw(to),
        text,
        object: object ? this._toRaw(object) : null,
        meta,
        ephemeral: ephemeral === true,
      },
    })
  }

  /**
   * Eingehende Nachrichten an das eigene Konto abonnieren.
   *
   * `msg.ephemeral === true` heißt: anzeigen, aber nicht speichern. Wer den
   * Rückruf selbst auswertet, ist dafür verantwortlich — der Verlaufsspeicher
   * hält sich bereits daran.
   *
   * @param {(msg: {from:string, to:string, object:string|null, text:string, meta:any, ephemeral:boolean, ts:string}) => void} callback
   * @returns {Promise<() => void>} unsubscribe
   */
  async onChat(callback, { inbox = true } = {}) {
    const me = this.currentUserRaw()
    if (!me) throw new Error('onChat: not logged in')
    const topic = `chat:${me.id}`
    const deliver = (d, extra) => callback({
      ...d,
      // Objekt-Kontext in composite Form, damit Aufrufer ihn direkt
      // gegen getObjectById() halten können.
      object: d.object ? `${this.id}:${d.object}` : null,
      _origin: this.id,
      ...extra,
    })
    const off = await this.pb.realtime.subscribe(topic, (evt) => {
      try {
        const d = typeof evt === 'string' ? JSON.parse(evt) : evt
        deliver(d, { stored: false })
      } catch (err) {
        console.warn('[chat] Ereignis nicht lesbar:', err?.message || err)
      }
    })
    // POSTFACH LEEREN — nach dem Abo, nicht davor: Was zwischen Abholen und
    // Abo einträfe, läge sonst unbemerkt bis zum nächsten Start. Jede Zeile
    // wird nach der Übergabe gelöscht; der Empfänger ist der Einzige, der das
    // darf (deleteRule). `stored: true` sagt dem Aufrufer, dass die Nachricht
    // gewartet hat — ein Agent antwortet auf einen drei Stunden alten Gruß
    // besser nicht, ein Spieler will ihn trotzdem lesen.
    if (inbox) this._drainInbox(deliver).catch(err => console.warn('[chat] Postfach:', err?.message || err))
    return off
  }

  async _drainInbox(deliver) {
    const rows = await this.pb.collection('chat_inbox').getFullList({ sort: 'created' })
    for (const r of rows) {
      try {
        deliver({ from: r.from, to: r.to, object: r.object || null, text: r.text,
                  meta: r.meta ?? null, ephemeral: false, ts: r.ts || r.created }, { stored: true })
      } catch (err) { console.warn('[chat] Postfach-Zeile:', err?.message || err) }
      try { await this.pb.collection('chat_inbox').delete(r.id) } catch (err) { console.warn('[chat] Postfach löschen:', err?.message || err) }
    }
  }

  /**
   * Für Agents: eigene Kommandos abonnieren.
   * @param {(evt: {command:string, payload:any, source:string|null, anonymous?:boolean, ts:string}) => void} callback
   * @param {{public?: boolean}} [opts]
   *   `public: true` abonniert ZUSÄTZLICH das Topic für ANONYME Aufrufer
   *   (`agent:<source>:public`). Der Server nimmt Kommandos ohne Anmeldung an,
   *   legt sie aber nur dort ab — ein Agent, der es nicht abonniert, bekommt
   *   nichts davon. Wer es abonniert, prüft die Legitimation selbst (etwa ein
   *   signiertes Token im payload); `evt.source` ist dann null.
   * @returns {Promise<() => void>} unsubscribe (für beide Topics)
   */
  async onAgentCommand(source, callback, { public: oeffentlich = false } = {}) {
    const abo = (topic) => this.pb.realtime.subscribe(topic, msg => {
      let data
      try { data = typeof msg === 'string' ? JSON.parse(msg) : msg }
      catch { data = { command: '?', raw: msg } }
      callback(data)
    })
    const offs = [await abo(`agent:${source}`)]
    if (oeffentlich) offs.push(await abo(`agent:${source}:public`))
    return () => { for (const off of offs) { try { off() } catch {} } }
  }

  // ===================================================================
  //  Naehe (Privatsphaere-Stufe „Nähe")
  // ===================================================================
  // Meldet OBJEKT-IDs, nie Koordinaten — der Client kennt seine Position und
  // rechnet den Umkreis selbst aus. Siehe POST /api/proximity in main.pb.js.

  /**
   * Meldet Nähe-Übergänge (betreten/verlassen) für Objekte dieses Servers.
   * @param {{enter?: string[], leave?: string[]}} moves  rohe Objekt-IDs
   */
  async reportProximity({ enter = [], leave = [] } = {}) {
    if (!enter.length && !leave.length) return { ok: true, delivered: 0 }
    return this.pb.send('/api/proximity', {
      method: 'POST',
      body: { enter: enter.map(id => this._toRaw(id)), leave: leave.map(id => this._toRaw(id)) }
    })
  }

  /**
   * Für Agents: „kommt jemand zu meinem Objekt?" — Näherungs-Auslöser.
   * @param {string} objectId
   * @param {(evt: {state:'enter'|'leave', source:string, ts:string}) => void} callback
   */
  async onProximity(objectId, callback) {
    const raw = this._toRaw(objectId)
    return this.pb.realtime.subscribe(`proximity:${raw}`, msg => {
      let data
      try { data = typeof msg === 'string' ? JSON.parse(msg) : msg }
      catch { data = { state: '?', raw: msg } }
      callback(data)
    })
  }

  // ===================================================================
  //  Inventar-Lifecycle (server-autoritativ)
  // ===================================================================

  /** Objekt ins Inventar aufnehmen (setzt carried_by serverseitig). */
  async pickup(objectId) {
    const raw = this._toRaw(objectId)
    return this.pb.send(`/api/objects/${raw}/pickup`, { method: 'POST', body: {} })
  }

  /**
   * Getragenes Objekt wieder in die Welt setzen — an einer Position oder,
   * mit `parent` (ID eines Sammelobjekts), in dieses hinein; dann sitzt es
   * am Sammelobjekt und lat/lon entfallen.
   */
  async place(objectId, { lat, lon, altitude, parent } = {}) {
    const raw = this._toRaw(objectId)
    const body = parent ? { parent: this._toRaw(parent) } : { lat, lon }
    if (!parent && altitude !== undefined) body.altitude = altitude
    return this.pb.send(`/api/objects/${raw}/place`, { method: 'POST', body })
  }

  // ===================================================================
  //  Interest-Areas — datenschutzfreundliche Präsenz (/ajnaapi)
  // ===================================================================
  // Server-Logik (kein PB-Hook): /ajnaapi/* läuft über den Express-API-Server.
  // `pb.send` löst Base-URL (= dieser Server, via Caddy) und das Auth-Token
  // automatisch — Viewer wie Agents nutzen denselben Pfad, statt fetch/Base/
  // Token von Hand zu bauen (das führte in Agents zu /ajnaapi-404).

  /**
   * Veröffentlicht den eigenen UNSCHARFEN Interessensbereich (Opt-in-Präsenz).
   * @param {{latMin:number,latMax:number,lonMin:number,lonMax:number}} bbox  bereits gefuzzte BBOX
   * @param {string[]} [sources]  eingeblendete Agent-Quellen (z. B. ['wigle'])
   */
  async publishInterestArea(bbox, sources = []) {
    return this.pb.send('/ajnaapi/interest-areas', { method: 'POST', body: { bbox, sources } })
  }

  /** Entfernt den eigenen Interessensbereich (Opt-out / Logout). */
  async deleteInterestArea() {
    return this.pb.send('/ajnaapi/interest-areas', { method: 'DELETE' })
  }

  /**
   * Liest das anonymisierte Aggregat aktiver Interessensbereiche (für Agents).
   * @param {string} [source]  nur Bereiche von Spielern, die diese Quelle zeigen
   * @returns {Promise<Array<{latMin:number,latMax:number,lonMin:number,lonMax:number}>>}
   */
  async fetchInterestAreas(source) {
    const q = source ? `?source=${encodeURIComponent(source)}` : ''
    const res = await this.pb.send(`/ajnaapi/interest-areas${q}`, { method: 'GET' })
    return Array.isArray(res?.areas) ? res.areas : []
  }

  // ===================================================================
  //  Berechtigungen
  // ===================================================================

  async listPermissions(objectId) {
    const raw = this._toRaw(objectId)
    const list = await this.pb.collection('object_permissions').getFullList({
      filter: `object = "${raw}"`,
      sort: '+created'
    })
    return this._tagOriginList(list)
  }

  /**
   * Eigene effektive Rechte auf ein Objekt (aus dem serverseitigen Cache).
   * Deckt Besitz + user-/group-ACEs ab; implizite Audiences (authenticated/…)
   * landen NICHT im Cache — für sie bleibt es beim view-über-Sichtbarkeit.
   * @returns {Promise<{rights:string[], interact_actions:string[]}|null>}
   */
  async myRights(objectId) {
    const me = this.currentUser?.()
    if (!me) return null
    const raw = this._toRaw(objectId)
    try {
      const row = await this.pb.collection('effective_permissions')
        .getFirstListItem(`object = "${raw}" && user = "${me.id}"`)
      return { rights: row.rights || [], interact_actions: row.interact_actions || [] }
    } catch { return null }   // kein Cache-Eintrag = keine expliziten Rechte
  }

  async addPermission(objectId, ace) {
    const raw = this._toRaw(objectId)
    const rec = await this.pb.collection('object_permissions').create({
      object: raw,
      subject_type: ace.subject_type,
      subject: ace.subject || '',
      rights: ace.rights || [],
      interact_actions: ace.interact_actions || []
    })
    return this._tagOrigin(rec)
  }

  async updatePermission(aceId, patch) {
    const raw = this._toRaw(aceId)
    return this._tagOrigin(await this.pb.collection('object_permissions').update(raw, patch))
  }

  async removePermission(aceId) {
    const raw = this._toRaw(aceId)
    return this.pb.collection('object_permissions').delete(raw)
  }

  async getEffectiveRights(objectId) {
    const raw = this._toRaw(objectId)
    return this.pb.send(`/api/objects/${raw}/effective-rights`, { method: 'GET' })
  }

  /**
   * Kontaktdaten des Kontos, das ein Objekt angelegt hat.
   *
   * Das geht NICHT über `users`: dort gilt `id = @request.auth.id`, niemand
   * sieht ein fremdes Konto. Erlaubt ist der Zugriff nur, wer entweder selbst
   * der Besitzer ist oder in einer ACE die Interaktion `contact` zugesprochen
   * bekommen hat — ausdrücklich als Benutzer oder Gruppe, nicht über
   * `everyone`/`authenticated`. Alles andere beantwortet der Server mit 403.
   *
   * `app` ist der Name EINER Anwendung; nur deren Abschnitt aus `app_data`
   * kommt mit. Ohne `app` kommt kein `app_data`.
   */
  async getObjectOwner(objectId, { app } = {}) {
    const raw = this._toRaw(objectId)
    const q = app ? `?app=${encodeURIComponent(app)}` : ''
    return this.pb.send(`/api/objects/${raw}/owner${q}`, { method: 'GET' })
  }

  // ===================================================================
  //  Gruppen
  // ===================================================================

  async listGroups() {
    const list = await this.pb.collection('groups').getFullList({ sort: '+name' })
    return this._tagOriginList(list)
  }

  async createGroup(name, { members = [], subgroups = [] } = {}) {
    const data = { name, members, subgroups }
    if (this.isLoggedIn()) data.owner = this.currentUserRaw().id
    return this._tagOrigin(await this.pb.collection('groups').create(data))
  }

  async updateGroup(id, patch) {
    const raw = this._toRaw(id)
    return this._tagOrigin(await this.pb.collection('groups').update(raw, patch))
  }

  async deleteGroup(id) {
    const raw = this._toRaw(id)
    return this.pb.collection('groups').delete(raw)
  }

  // ===================================================================
  //  Einladungen
  // ===================================================================

  async inviteToGroup(groupId, target) {
    const raw = this._toRaw(groupId)
    const body = typeof target === 'string'
      ? { email: target }
      : { email: target?.email, name: target?.name }
    return this.pb.send(`/api/groups/${raw}/invite`, { method: 'POST', body })
  }

  async acceptInvitation(invitationId) {
    const raw = this._toRaw(invitationId)
    return this.pb.send(`/api/invitations/${raw}/accept`, { method: 'POST' })
  }

  async declineInvitation(invitationId) {
    const raw = this._toRaw(invitationId)
    return this.pb.send(`/api/invitations/${raw}/decline`, { method: 'POST' })
  }

  async cancelInvitation(invitationId) {
    const raw = this._toRaw(invitationId)
    return this.pb.collection('invitations').delete(raw)
  }

  async listIncomingInvitations() {
    if (!this.isLoggedIn()) return []
    const me = this.currentUserRaw().id
    const list = await this.pb.collection('invitations').getFullList({
      filter: `invitee = "${me}" && status = "pending"`,
      sort: '-created'
    })
    return this._tagOriginList(list)
  }

  async listOutgoingInvitations() {
    if (!this.isLoggedIn()) return []
    const me = this.currentUserRaw().id
    const list = await this.pb.collection('invitations').getFullList({
      filter: `inviter = "${me}" && status = "pending"`,
      sort: '-created'
    })
    return this._tagOriginList(list)
  }

  // ===================================================================
  //  Freunde (Collection `friendships`, Paket 0c)
  // ===================================================================
  // Eine Freundschaft gibt genau eines her: das Konto als Gegenüber für
  // `sendChat`, auch wenn es nicht in der Nähe ist. Keine Position, kein
  // Zugriff. Die Zeilen tragen die Anzeigenamen (vom Server gestempelt),
  // weil ein Konto fremde Nutzer nicht lesen darf.

  /** Ein Konto über Handle oder E-Mail finden — nur bei genauer Übereinstimmung. */
  async resolveUser(q) {
    return this.pb.send(`/api/users/resolve?q=${encodeURIComponent(String(q || '').trim())}`, { method: 'GET' })
  }

  /** Alle Zeilen, an denen ich beteiligt bin (eingeladen, angenommen, abgelehnt). */
  async listFriendships() {
    if (!this.isLoggedIn()) return []
    const list = await this.pb.collection('friendships').getFullList({ sort: '-updated' })
    return this._tagOriginList(list)
  }

  /**
   * Einladen. Antwortet der Server mit `reverse_accepted`, hatte die andere
   * Seite schon eingeladen — dann ist man jetzt befreundet; der Aufrufer
   * bekommt das als `{ accepted: true }` statt als Fehler.
   */
  async inviteFriend(userId) {
    const me = this.currentUserRaw()
    if (!me) throw new Error('inviteFriend: not logged in')
    try {
      const rec = await this.pb.collection('friendships').create({ from: me.id, to: this._toRaw(userId), status: 'invited' })
      return { invited: true, record: this._tagOrigin(rec) }
    } catch (err) {
      const code = err?.response?.data?.code || err?.response?.code
      if (code === 'reverse_accepted') return { accepted: true, id: err?.response?.data?.id || err?.response?.id }
      if (code === 'already_friends') return { accepted: true, already: true }
      throw err
    }
  }

  /** Annehmen oder ablehnen — nur als eingeladene Seite. */
  async respondFriendship(id, status) {
    const raw = this._toRaw(id)
    return this._tagOrigin(await this.pb.collection('friendships').update(raw, { status }))
  }

  /** Entfernen oder zurückziehen — beide Seiten dürfen. */
  async removeFriendship(id) {
    return this.pb.collection('friendships').delete(this._toRaw(id))
  }

  /** Änderungen an meinen Zeilen (Realtime, nach den Leseregeln gefiltert). */
  async onFriendshipsChanged(callback) {
    return this.pb.collection('friendships').subscribe('*', (e) => {
      try { callback({ action: e.action, record: this._tagOrigin(e.record) }) } catch {}
    })
  }

  // ===================================================================
  //  Öffentliche Einstellungen — lesbar VOR dem Login
  // ===================================================================
  // Manches muss ein Client wissen, bevor irgendjemand angemeldet ist: Nimmt
  // die Instanz Gastkonten an? Ist eine E-Mail-Adresse Pflicht? Die Regel
  // liegt in `settings` (nur für Angemeldete); markiert die Verwaltung einen
  // Datensatz mit `public = true`, zeigt ihn die View `public_settings` für
  // alle. So hält keine Anwendung eine eigene Kopie der Instanz-Regel vor.

  /**
   * Öffentliche Einstellungen der Instanz als `{ key: value }`. Anonym.
   * Nicht veröffentlichte Schlüssel fehlen — der Aufrufer legt seine Vorgabe
   * daneben: `settings['signup.guests'] ?? true`.
   * @returns {Promise<Record<string, any>>}
   */
  async publicSettings() {
    const list = await this.pb.collection('public_settings').getFullList({ sort: '+key' })
    const aus = {}
    for (const r of list) aus[r.key] = r.value
    return aus
  }

  /**
   * Anmelderegel der Instanz für Formulare ohne Login (docs/gastkonten.md).
   * Fehlende Datensätze → Ajnas Vorgaben (beides true). Ein als Text
   * gespeicherter Wert („false") zählt wie im Server-Hook als JSON.
   * @returns {Promise<{guests: boolean, requireEmail: boolean}>}
   */
  async signupPolicy() {
    const s = await this.publicSettings()
    const bool = (v, vorgabe) => {
      if (typeof v === 'boolean') return v
      if (typeof v === 'string') {
        try { const p = JSON.parse(v); if (typeof p === 'boolean') return p } catch { /* kein JSON */ }
      }
      return vorgabe
    }
    return { guests: bool(s['signup.guests'], true), requireEmail: bool(s['signup.require_email'], true) }
  }

  // ===================================================================
  //  Users
  // ===================================================================

  async listUsers() {
    const list = await this.pb.collection('users').getFullList({ sort: '+email' })
    return this._tagOriginList(list)
  }

  // ===================================================================
  //  Agent-Manifests
  // ===================================================================

  /** Liest alle Manifests (was auf diesem Server an Agents aktiv ist). */
  async listAgentManifests() {
    const list = await this.pb.collection('agent_manifests').getFullList({ sort: '+agent_name' })
    return this._tagOriginList(list)
  }

  /**
   * Upsert: findet das eigene Manifest für eine source (owner = me) und
   * aktualisiert es, oder legt ein neues an. Wird von Bridge-Agents beim
   * Boot aufgerufen.
   *
   * @param {{source: string, agent_name: string, description?: string, layers?: any[],
   *          delegates?: string[]}} manifest
   *   `delegates`: weitere Konto-IDs, die diesen Namen führen dürfen. Setzen
   *   kann sie nur, wem das Manifest gehört (updateRule) — und gelesen werden
   *   nur die des Namensinhabers. Siehe Migration 1787800000.
   */
  async upsertAgentManifest(manifest) {
    if (!manifest?.source) throw new Error('upsertAgentManifest: source missing')
    const me = this.currentUserRaw()
    if (!me) throw new Error('upsertAgentManifest: not logged in')

    let existing = null
    try {
      existing = await this.pb.collection('agent_manifests').getFirstListItem(
        `source = {:source} && owner = {:owner}`,
        { filter: `source = "${manifest.source.replace(/"/g, '\\"')}" && owner = "${me.id}"` }
      )
    } catch (err) {
      if (err?.status !== 404) throw err
    }

    const payload = {
      source: manifest.source,
      agent_name: manifest.agent_name || manifest.source,
      description: manifest.description || '',
      layers: manifest.layers || [],
      owner: me.id
    }
    // Render-Grenzen nur mitschicken, wenn der Agent sich dazu äussert — sonst
    // überschriebe ein Agent, der sie nicht kennt, bei jedem Start die Werte
    // eines anderen. (Dieselbe Regel wie bei `delegates` unten.)
    //
    // DIESE ZEILEN HABEN GEFEHLT: Der Client LAS beide Werte, aber die Nutzlast
    // trug sie nie — `adsb-bridge` setzt seit jeher `render_budget: 0` und wurde
    // trotzdem bei 50 gedeckelt. Siehe Migration 1788500000.
    if (Number.isFinite(Number(manifest.render_budget))) payload.render_budget = Number(manifest.render_budget)
    if (Number.isFinite(Number(manifest.render_range_m))) payload.render_range_m = Number(manifest.render_range_m)
    // Nur mitschreiben, wenn der Aufrufer sich dazu äußert — sonst löschte ein
    // Agent, der nichts von Delegation weiß, bei jedem Start die Liste.
    if (Array.isArray(manifest.delegates)) {
      payload.delegates = manifest.delegates.map(x => String(x || '').trim()).filter(Boolean)
    }

    if (existing) {
      return this._tagOrigin(await this.pb.collection('agent_manifests').update(existing.id, payload))
    }
    return this._tagOrigin(await this.pb.collection('agent_manifests').create(payload))
  }

  getMyDefaultPermissions() {
    return this.currentUserRaw()?.default_permissions || []
  }

  async setMyDefaultPermissions(aces) {
    const me = this.currentUserRaw()
    if (!me) throw new Error('not logged in')
    return this._tagOrigin(
      await this.pb.collection('users').update(me.id, { default_permissions: aces })
    )
  }

  canCreateObjects() { return this.pb.authStore.isValid }

  // ===================================================================
  //  Resilience — Token-Refresh + Realtime-Catch-up (Phase 5)
  // ===================================================================

  // 1h-Heartbeat, der `authRefresh()` proaktiv triggert. PB-Default-Exp ist
  // 7 Tage; mit 1h Intervall haben wir massiv Puffer und merken auch ein
  // serverseitig revoked Token zeitnah (→ authStore.clear → onAuthChanged
  // feuert → UI zeigt Re-Login).
  _startTokenHeartbeat() {
    if (this._tokenHeartbeatTimer) return
    this._tokenHeartbeatTimer = setInterval(() => {
      if (!this.pb.authStore.isValid) return
      this.pb.collection('users').authRefresh().catch(err => {
        if (err?.status === 401) {
          console.warn(`[ajna:${this.id}] token revoked → authStore geleert`)
          this.pb.authStore.clear()
        }
        // Andere Fehler (Netz etc.): nächstes Intervall versucht es wieder.
      })
    }, TOKEN_REFRESH_INTERVAL_MS)
  }

  _stopTokenHeartbeat() {
    if (this._tokenHeartbeatTimer) {
      clearInterval(this._tokenHeartbeatTimer)
      this._tokenHeartbeatTimer = null
    }
  }

  // PB_CONNECT feuert jedes Mal, wenn das SDK eine (neue) EventSource-
  // Verbindung etabliert — initial UND nach Re-Connects (Backoff macht das
  // SDK intern, ab Version 0.20.1). Wir nutzen das als Trigger, um die
  // Objekt-Liste neu zu laden: PB hat keinen Replay-Mechanismus für SSE,
  // also würden Events, die während des Disconnects geschahen, sonst nie
  // beim Client ankommen.
  _wireRealtimeReconnect() {
    if (this._connectUnsubscribe) return
    this.pb.realtime.subscribe('PB_CONNECT', () => {
      // Dedup: refreshObjects() (aus connect() oder dem Catch-up-Poll) ist
      // gerade erst durchgelaufen — kein Doppel-Call.
      if (Date.now() - this._lastRefreshAt < REFRESH_DEDUP_WINDOW_MS) return
      console.log(`[ajna:${this.id}] PB realtime re-connected → catch-up refresh`)
      this.refreshObjects().catch(err =>
        console.warn(`[ajna:${this.id}] catch-up refresh on reconnect failed:`, err?.message || err)
      )
    })
      .then(unsub => { this._connectUnsubscribe = unsub })
      .catch(err =>
        console.warn(`[ajna:${this.id}] PB_CONNECT subscribe failed:`, err?.message || err)
      )
  }

  _unwireRealtimeReconnect() {
    if (typeof this._connectUnsubscribe === 'function') {
      try { this._connectUnsubscribe() } catch {}
    }
    this._connectUnsubscribe = null
  }

  // Catch-up-Poll als Safety-Net: alle 30s die Objekt-Liste neu laden, falls
  // PB_CONNECT mal nicht feuert (z. B. Browser-Tab-Sleep / Capacitor-Background
  // mit eingeschränkter EventSource) oder ein einzelner Realtime-Event auf
  // der Leitung verloren ging. getFullList ist bei unserer Größenordnung
  // billig genug, um das laufen zu lassen.
  _startCatchupPoll() {
    if (this._catchupPollTimer) return
    this._catchupPollTimer = setInterval(() => {
      if (!this.pb.authStore.isValid) return
      this.refreshObjects().catch(err =>
        console.warn(`[ajna:${this.id}] catch-up poll failed:`, err?.message || err)
      )
    }, CATCHUP_POLL_INTERVAL_MS)
  }

  _stopCatchupPoll() {
    if (this._catchupPollTimer) {
      clearInterval(this._catchupPollTimer)
      this._catchupPollTimer = null
    }
  }

  // ===================================================================
  //  Internals
  // ===================================================================

  _emitObjectsChanged() {
    const snapshot = this.getObjects()
    for (const l of this._objectsChangedListeners) {
      try { l(snapshot) } catch (e) { console.error('AjnaClient listener error', e) }
    }
  }

  _emitObjectEvent(record, action) {
    for (const l of this._objectEventListeners) {
      try { l(record, action) } catch (e) { console.error('AjnaClient object-event listener error', e) }
    }
  }

  async _ensureRealtime() {
    if (this._realtimeReady) return
    this._realtimeReady = true
    this._realtimeUnsubscribe = await this.pb.collection('objects').subscribe('*', e => {
      const rec = this._rewriteRecord(e.record)
      if (e.action === 'delete') this.objectMap.delete(rec.id)
      else this.objectMap.set(rec.id, rec)
      this._emitObjectsChanged()
      this._emitObjectEvent(rec, e.action)
    })
  }
}

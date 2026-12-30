// Bottom-Tab-Bar + Tab-Views fuer die Mobile-/Capacitor-Variante.
//
// Strategie: keine Duplikation von map.js' Logik. Diese Shell setzt nur die
// Container-DOM-Struktur (drei Tabs: Karte, AR, Einstellungen) und delegiert:
//   • Map-Tab: enthaelt das #map-Element. map.bundle.js initialisiert Leaflet
//     dort wie immer; die Shell ruft beim Tab-Wechsel `invalidateSize()` auf,
//     damit Leaflet nach Sichtbarwerden korrekt nachrechnet.
//   • AR-Tab: Stub fuer Phase B (Capacitor-Background-Geolocation/BLE).
//   • Einstellungen-Tab: Login-Form + Buttons fuer die in map.js angelegten
//     Dialog-Instanzen (window.ajnaUI). Damit lebt der bestehende EditorUI-
//     Sidebar nur noch versteckt im DOM, seine Funktionen sind im Tab erreichbar.

import { getAccessoryHub } from './AccessoryHub.js'
import { WandManager } from './WandManager.js'
import { UwbManager } from './UwbManager.js'
import { WandAudioFeedback } from './WandAudioFeedback.js'
import { PermissionDialog } from './PermissionDialog.js'
import { InterestArea } from './InterestArea.js'
import { ProximityReporter } from './ProximityReporter.js'
import { PresenceService } from './PresenceService.js'
import { t, SPRACHEN, sprache, setzeSprache, serverFehler } from './i18n.js'
import { startCompass, currentHeading } from './Compass.js'
import { klickDaneben } from './klickDaneben.js'
import { infoHint } from './InfoHint.js'
import { ScannerView } from './ScannerView.js'
import { PocketMode } from './PocketMode.js'
import { DEFAULT_RANGE_M } from './scanMap.js'
import { ALL, scanMode } from './scanModes.js'
import { ViewFrame, gpsText } from './ViewFrame.js'
import { MapCard } from './MapCard.js'
import { TAPE_H, drawTape } from './compassTape.js'
import { icon } from './icons.js'
import { CHOICES, THEMES, setThemeChoice, themeChoice } from './theme.js'
import { hapticPattern } from './aim/haptics.js'
import { ObjectActions } from './ObjectActions.js'
import { Toast } from './Toast.js'
import { listCameras } from './ArPassthrough.js'
import { interactionReply, protokolliereInteraktion } from './InteractionReply.js'
import { privacy } from './PrivacyPolicy.js'
import { messageLog, CATS } from './MessageLog.js'
import { MessageLogPanel } from './MessageLogPanel.js'
import { FriendsDialog } from './FriendsDialog.js'
import { Minimap } from './Minimap.js'
import { QuestPanel } from './QuestPanel.js'
import { QuestEditor } from './QuestEditor.js'
import { QuestService } from './QuestService.js'
import { callFelder } from './questMapping.js'
import { isMultiServer, serverLabelFor } from './ServerBadge.js'
import { RANGE_DEFS, RANGE_EVENT, readRange, writeRange, valueFromSlider, sliderFromValue, formatRange }
  from './renderRange.js'
import { isAdvanced, setAdvanced } from './advancedMode.js'
import { devicesEnabled, setDevicesEnabled } from './deviceFunctions.js'
import { getFabBar } from './FabBar.js'
import { getAimSession } from './aim/AimSession.js'
import { ACTIONS, ACTION_LABELS } from './aim/inputMapping.js'
import { runProbe, describeProbe } from './aim/probe.js'
import { nearbyStatusText } from './nearbyStatus.js'

// Wie lange auf eine Antwort gewartet wird, bevor der Hinweis doch erscheint.
// Vier Sekunden: lang genug, dass ein laufender Agent zuerst da ist (gemessen
// antwortet der World-Director in deutlich unter einer Sekunde), kurz genug,
// dass niemand ratlos vor der Figur steht.
const STILLE_MS = 4000

// Eingeblendete Agent-Quellen (für den Interest-Area-Publish): alles, was im
// Agent-Filter nicht explizit deaktiviert ist.
function enabledSourcesFrom(filters) { return filters?.shownSources?.() || [] }

const ALIGN_KEY = 'ajna_wand_alignment'  // persisted manual north-alignment offset (deg)
const UWB_NET_KEY = 'ajna_uwb_network'   // persisted active PANS network id

// Tabs, in denen die Minimap angeboten wird. Auf der großen Karte wäre eine
// Minikarte sinnlos, der Scanner ist selbst eine, in den Einstellungen stört
// sie nur.
const MINIMAP_TABS = new Set(['ar'])

const TAB_DEFS = [
  { id: 'map',      label: 'Karte' },
  { id: 'ar',       label: 'AR' },
  { id: 'nearby',   label: 'Scanner' },
  { id: 'settings', label: 'Einstellungen' }
]

/** Symbol and colour of each settings page. */
const SECTION_LOOK = {
  account:  { icon: 'account',  color: 'people' },
  privacy:  { icon: 'lock',     color: 'info' },
  display:  { icon: 'language', color: 'game' },
  range:    { icon: 'eye',      color: 'live' },
  pocket:   { icon: 'pocket',   color: 'game' },
  ar:       { icon: 'ar',       color: 'game' },
  tracking: { icon: 'tracking', color: 'tech' },
  devices:  { icon: 'devices',  color: 'tech' },
  system:   { icon: 'system',   color: 'all' },
  debug:    { icon: 'debug',    color: 'all' },
  help:     { icon: 'help',     color: 'info' },
}
const THEME_LABELS = { dark: 'Dunkel', light: 'Hell', auto: 'Automatisch' }
const TAPE_MS = 100

export class MobileShell {
  /**
   * @param {object} opts
   * @param {import('./AjnaManager.js').AjnaManager} opts.ajna
   * @param {() => object | null} opts.getUI  Liefert die in map.js angelegten Dialoge.
   */
  constructor({ ajna, getUI } = {}) {
    this.ajna = ajna
    this.getUI = getUI
    this.activeTab = 'map'
    this._unsubs = []
    this._debugTimer = null
    this._logPanel = null     // Chat-/Verlaufsfenster (schwebender Auslöser)
    this.wand = null          // shared WandManager (from AccessoryHub)
    this.wandConnected = false
    this.uwb = null           // shared UwbManager (from AccessoryHub)
    this.uwbConnected = false
    this._arLoaded = false    // AR (Babylon) bundle injected lazily on first open
  }

  init() {
    this._wireTabs()
    this._wireXrLaunch()
    this._wireAccessories()
    this._renderSettings()
    // Chat-/Verlaufsfenster: schwebender Auslöser (💬) in jeder View. Der Verlauf
    // selbst ist persistent (MessageLog); hier nur die Ansicht.
    this._logPanel = new MessageLogPanel({ ajna: this.ajna, toast: this._toast })
    // Global erreichbar: Der Toast lebt in JEDEM Bündel, das Fenster nur hier.
    // Ohne diesen Haken könnte ein Toast aus der Karten- oder AR-Ansicht das
    // Gespräch nicht öffnen (siehe Bündel-Falle bei window.ajnaLog).
    window.ajnaLogPanel = this._logPanel
    // Freundesliste: eigener Knopf (👥), Fenster mit Einladungen, Freunden
    // und „Gespräch" — das öffnet den Chat mit dem Konto, auch aus der Ferne.
    // Global wie das Chatfenster: Es liefert Namen für Nachrichten von
    // Freunden (MessageLogPanel._nameFor), und das in jedem Bündel.
    this._friends = new FriendsDialog({ ajna: this.ajna, logPanel: this._logPanel })
    window.ajnaFriends = this._friends
    // Inhaltsfilter als schwebender Knopf. Er wird oft gebraucht; über
    // Einstellungen → Verwaltung sind es drei Antipper.
    //
    // Die Shell meldet ihn an, nicht die Ansichten: `getUI()` zeigt auf die
    // AKTIVE Ansicht, der Knopf wirkt also in Karte UND AR, und keine der
    // beiden streitet mit der anderen um dieselbe Kennung.
    this._filterFab = getFabBar().createLauncher({
      id: 'filter', label: 'Inhaltsfilter', icon: 'filter', hotkey: 'f',
      onClick: () => {
        const dlg = this.getUI?.()?.filterDialog
        if (!dlg?.open) { console.warn('[mobile] filterDialog nicht verfuegbar'); return }
        dlg.open()
      },
    })
    // Aufträge: eigener Bereich mit drei Reitern (verfügbar / aktiv / prüfen).
    // Bewusst in JEDER Ansicht erreichbar — anders als die Minimap, die über
    // der großen Karte sinnlos wäre. Ein Auftrag interessiert unabhängig davon,
    // wo man gerade hinschaut.
    this._quests = new QuestService({
      ajna: this.ajna,
      getPosition: () => this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null,
    })
    this._questEditor = new QuestEditor({
      parent: document.body,
      onSave: (f) => this._questSpeichern(f, false),
      onPublish: (f) => this._questSpeichern(f, true),
      onWithdraw: (f) => this._quests.zurueckziehen(f).then(() => this._questsLaden()),
    })
    this._questPanel = new QuestPanel({
      parent: document.body,
      onShowOnMap: (q) => {
        // Zeigte bisher nur einen Toast mit dem FREITEXT-Ortsfeld — stand dort
        // nichts, kam „Ort unbekannt", und zur Karte ging es nie. Der Auftrag
        // hat aber Koordinaten; die Freitextzeile ist eine Beschreibung für
        // Menschen, kein Ort für die Karte.
        const lat = Number(q.roh?.lat), lon = Number(q.roh?.lon)
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          this._toast?.show(t('Dieser Auftrag hat keine Position.'),
            { title: q.titel || t('Auftrag') })
          return
        }
        this._questPanel?.close?.()
        this.switchTo('map')
        // Nach dem Reiterwechsel: Leaflet muss erst wieder Maße haben.
        requestAnimationFrame(() => {
          try {
            const z = Math.max(Number(window.map?.getZoom?.()) || 0, 17)
            window.map?.setView?.([lat, lon], z)
          } catch (err) { console.debug('[quests] Karte:', err?.message || err) }
        })
      },
      onEdit: (q) => this._questBearbeiten(q),
      onReload: () => this._questsLaden(),
      onAction: (q, aktion, extra) => this._questAktion(q, aktion, extra),
      // Bilder gehen vor der Meldung raus — sie brauchen ein Dateifeld, das
      // eine JSON-Route nicht entgegennimmt.
      onNachweis: (q, dateien, opts) => this._quests.nachweisBilder(q, dateien, opts),
      onBelege: (q) => this._quests.nachweiseAnsehen(q),
    })
    // Der Bearbeiten-Dialog und das Kontextmenü (AR- und Karten-Bündel)
    // erreichen den Auftrags-Editor über diesen Haken — dasselbe Muster wie
    // ajnaTalkTo. Mit `position` entsteht ein neuer Auftrag an der
    // angeklickten Stelle; ohne wird ein bestehender bearbeitet.
    window.ajnaQuestEditor = (rec, position = null) =>
      this._questBearbeiten(rec ? this._questAus(rec) : null, {
        position,
        // Aus dem Objekt-Editor heraus wird nur bearbeitet: Ausschreiben bindet
        // die Treuhand und gehört dorthin, wo man den Auftrag auch anlegt.
        veroeffentlichen: !rec,
      })
    // AR- und Kartenansicht laufen als eigene Bündel und haben keinen Zugriff
    // auf dieses Panel. Sie rufen „Sprechen" über diesen Haken hier — dasselbe
    // Muster wie window.ajnaLog / window.ajnaCameraView.
    window.ajnaTalkTo = (rec) => this._talkTo(rec)
    // Debug-Protokoll in den Einstellungen live aus dem geteilten Store speisen
    // (so tauchen auch UWB-/Auto-Reconnect-Schritte dort auf).
    this._unsubs.push(
      this.ajna.onAuthChanged(() => this._renderSettings()),
      messageLog.onChange(() => this._refreshDebugLog())
    )
    // Wenn die Filter-Manifeste sich aendern (z. B. neuer Agent), kann der
    // Settings-Tab das spaeter anzeigen — heute noch nicht ausgewertet.
    this._debugTimer = setInterval(() => this._updateDebugInfo(), 2000)
  }

  /** The object editor lives in the map view. */
  _editOnMap(rec) {
    const ui = this.getUI?.()
    if (!ui?.editorUI?.fillEditor) { this._flashNotice(t('Editor nicht verfügbar.')); return }
    this.switchTo('map')
    try { ui.editorUI.fillEditor(rec) } catch (e) { this._flashNotice('Editor: ' + (e?.message || e)) }
  }

  // Shared wand/UWB/audio live in the AccessoryHub (one instance per page, even
  // across bundles). We grab the refs once and attach our UI listeners here.
  _wireAccessories() {
    const hub = getAccessoryHub({ ajna: this.ajna })
    this.wand = hub.wand
    this._announcer = hub.announcer || null
    this.uwb = hub.uwb
    this.wandAudio = hub.audio
    this.positionSource = hub.positionSource

    // Tab „Scanner": was um einen herum ist, mit Interaktions-Buttons. Nutzt
    // dieselbe Aktions-Quelle wie Kontextmenü/Quick-Actions (ObjectActions) und
    // die geteilte Positionsquelle. Aktiv nur, solange der Tab offen ist.
    const _nbPos = () => this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null
    // Sichtbares Interaktions-Feedback wie im AR-Pfad: Reply-Text als Toast
    // (der Toast schreibt zugleich den Verlaufs-Eintrag) + TTS-Ansage (gegated).
    this._toast = new Toast()
    // Pointing on the go (client/core/aim): one pointing device, several input
    // devices, feedback to watches. Off until the player switches it on in
    // the settings; nothing about the existing behaviour changes before that.
    this._aim = getAimSession({
      ajna: this.ajna, hub,
      notify: (text) => { try { messageLog.push(text, 'interact') } catch {} ; this._toast?.show(text, { title: 'Zeigen', log: false }) },
    })
    let _aimRefresh = null
    this._aim.manager.onChange(() => {
      if (_aimRefresh || this._aimLearning) return
      _aimRefresh = setTimeout(() => {
        _aimRefresh = null
        const meta = document.querySelector('[data-role="aim-status"]')
        if (meta) meta.textContent = this._aimStatusText()
        if (this._deviceModalOpen === 'aim' && !this._aimLearning) this._openAimModal()
      }, 400)
    })
    this._nearbyActions = new ObjectActions({
      ajna: this.ajna,
      getPosition: _nbPos,
      // „Sprechen“ öffnet den Privatchat mit dem Konto, dem die Figur gehört.
      onTalk: (rec) => this._talkTo(rec),
      onEdit: (rec) => this._editOnMap(rec),
      onInteract: (rec, key, { carded } = {}) => {
        const name = rec?.name || rec?.id || 'Objekt'
        const antwort = interactionReply(rec, key, name)
        // `log: false` — die Verlaufszeile schreiben wir selbst, mit Objekt-ID.
        if (!carded) this._toast.show(antwort, { title: name, log: false })
        protokolliereInteraktion(rec, key, antwort)
        hub.announcer?.interaction?.(rec, key)
      },
      onInteractError: (rec, key, msg) => { this._logEvent(`interact ${key} abgelehnt: ${msg}`); this._flashNotice(msg) },
    })
    // Minimap auf body-Ebene, nicht in einem View-Container: sie gehört in die
    // 3D- UND die Objekte-Ansicht, aber nicht über die große Karte. Welche Tabs
    // sie anbieten, entscheidet switchTo().
    //
    // Blickquelle: die AR-Kamera, sobald das 3D-Bündel geladen ist — sonst die
    // GPS-Position. Ohne geladene 3D-Ansicht ist das alles, was es
    // es um „was ist um MICH herum“.
    this._minimap = new Minimap({
      container: document.body,
      getView: () => {
        // Reihenfolge mit Absicht: Die 3D-Kamera weiss, wohin man SCHAUT —
        // das schlägt jeden Sensor. Danach der Gerätekompass (gilt in jeder
        // Ansicht), zuletzt der Kurs über Grund, also die Richtung, in die man
        // GEHT. Erst wenn nichts davon da ist, bleibt die Karte stehen.
        const cam = window.ajnaCameraView?.()
        if (cam && Number.isFinite(cam.lat)) {
          return Number.isFinite(cam.heading) ? cam : { ...cam, heading: currentHeading() ?? undefined }
        }
        const p = _nbPos()
        if (!p || !Number.isFinite(p.lat)) return null
        // Ohne 3D-Ansicht gibt es keine Kamera-Blickrichtung. Dann zählt der
        // Kurs über Grund — die Richtung, in die man GEHT. Er fehlt im Stand
        // und auf Geräten ohne GPS; die Karte bleibt dann einfach stehen.
        const kurs = currentHeading()
        return { lat: p.lat, lon: p.lon, heading: Number.isFinite(kurs) ? kurs : p.heading }
      },
      // Objekte als Symbole. Dieselbe Quelle und derselbe Inhaltsfilter wie
      // die Objektliste — was dort ausgeblendet ist, taucht hier nicht auf.
      getObjects: () => this.ajna.getObjects(),
      filters: window.agentFilters || null,
      // Bei mehreren Servern die Herkunft in den Tooltip — zwei Instanzen
      // erzeugen Figuren aus denselben Namenspools.
      serverNameFor: (rec) => isMultiServer(this.ajna)
        ? serverLabelFor(this.ajna, rec?._origin) : null,
    })
    this._minimap.setVisible(MINIMAP_TABS.has(this.activeTab))
    // Ein Kompass für alle Ansichten. Setzt nebenbei window.ajnaHeadingRad,
    // das bisher an zwei Stellen GELESEN und an keiner gesetzt wurde.
    startCompass()
    this._wireQuestDiag()
    // Die Karte liegt in einem anderen Bündel und kennt die Auftragsliste nicht.
    // Nimmt jemand dort einen Auftrag an, soll sie trotzdem nachziehen.
    window.ajnaQuestsReload = () => { this._questsLaden().catch(() => {}) }
    this._wireQuestRealtime()
    // Von der Karte ins Auftragsfenster — dort steht das Melde-Formular.
    window.ajnaQuestOeffnen = (id) => { this._questPanel?.zeigeAuftrag?.(id) }

    // Pocket mode: reports what comes near while the phone is put away. The
    // scanner sets what counts — its mode and its range.
    this._pocket = new PocketMode({
      ajna: this.ajna,
      positionSource: this.positionSource,
      filters: window.agentFilters || null,
      getRangeM: () => this._scanner?.rangeM || DEFAULT_RANGE_M,
      vibrate: (event, type) => this._vibrate(event, type),
      log: (text) => messageLog.push(text, 'interact'),
      // Agents deliver only around people who are there; the page's own timer
      // for that sleeps with the screen.
      onTick: () => {
        const area = this.interestArea
        if (area && Date.now() - (area.getLast()?.at || 0) > 60_000) area.publishNow()
      },
    })
    window.ajnaPocket = this._pocket   // debug access
    this._unsubs.push(this._pocket.onChange(() => { this._pushBackgroundStatus(true); this._renderSettings() }))

    const _nbRoot = document.querySelector('.shell-view[data-view="nearby"] .nearby-root')
    if (_nbRoot) {
      const vibrate = (event, type) => this._vibrate(event, type)
      this._scanner = new ScannerView({
        ajna: this.ajna,
        container: _nbRoot,
        getPosition: _nbPos,
        // Hier zählt das Gerät in der Hand: Kompass, sonst der Kurs über Grund.
        // Nicht die 3D-Kamera — die steht, solange der AR-Reiter zu ist.
        getHeading: () => {
          const deg = currentHeading()
          if (Number.isFinite(deg)) return deg
          const course = _nbPos()?.heading
          return Number.isFinite(course) ? course : null
        },
        actions: this._nearbyActions,
        // Geteilte AgentFilters-Instanz (map.js legt sie an, main.js übernimmt
        // sie): Modus, Inhaltsfilter und Herkunftsprüfung.
        filters: window.agentFilters || null,
        // Sprachausgabe: Beim Peilen laufend ansagen, was anvisiert ist
        // (unterbrechend — die letzte Ansage gilt), beim Festhalten die
        // Entscheidung. Derselbe Announcer wie in AR und am Zauberstab,
        // damit sich die Welt überall gleich anhört.
        onAim: (rec) => {
          if (rec) vibrate('target', rec.type)
          try { this._announcer?.target?.(rec) } catch {}
        },
        onSelect: (rec) => {
          vibrate(rec ? 'select' : 'deselect')
          try { this._announcer?.selected?.(rec) } catch {}
        },
        onShowOnMap: (rec) => {
          this.switchTo('map')
          try { window.map?.setView([rec.lat, rec.lon], 18) } catch {}
        },
        // „Bearbeiten": der Objekt-Editor lebt in der Karten-Ansicht → Tab
        // wechseln und dort den Editor mit dem Record öffnen.
        onEdit: (rec) => this._editOnMap(rec),
        pocket: this._pocket,
        onPocket: () => this._togglePocket(),
      })
    }
    this._wireFrames(_nbPos)
    this.gps = hub.gps   // für den Echt/Dummy-GPS-Schalter in den Einstellungen
    hub.setPositionFallback(() => window.ajnaGeo?.position || null)

    // Interest-Area-Publisher (Opt-in, Default AUS): teilt einen UNSCHARFEN
    // Bereich, damit Agents Daten in der Nähe liefern. Schalter siehe Settings.
    this.interestArea = new InterestArea({
      ajna: this.ajna,
      positionSource: this.positionSource,   // Event-getriebenes Publishing
      getPosition: () => this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null,
      getSources: () => enabledSourcesFrom(window.agentFilters)
    })
    this.interestArea.start()
    window.ajnaInterestArea = this.interestArea   // Debug-Zugriff (Konsole + Karten-Overlay)
    // Manifeste aktuell halten (map.js setzt window.agentFilters) + neu publishen,
    // sobald die Quellen geladen sind — sonst ginge die Area ohne Quellen raus.
    window.agentFilters?.startAutoRefresh?.()
    window.agentFilters?.onChange?.(() => this.interestArea?.publishNow?.())
    this._unsubs.push(() => this.interestArea?.stop())

    // Stufe „Nähe": Anwesenheit an nahen Objekten melden — per Objekt-ID, nie
    // per Koordinate. Ob und an wen etwas rausgeht, entscheidet der Manager.
    this.proximityReporter = new ProximityReporter({
      ajna: this.ajna,
      positionSource: this.positionSource,
      getPosition: () => this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null
    })
    this.proximityReporter.start()
    window.ajnaProximity = this.proximityReporter   // Debug-Zugriff
    this._unsubs.push(() => this.proximityReporter?.stop())

    // Stufe „Genau": eigene Anwesenheit als Objekt. Hier und nicht im
    // AR-Bündel, weil die Shell auch läuft, wenn der AR-Tab nie geöffnet wurde
    // — sonst wäre man auf der Karte sichtbar für alle, aber selbst unsichtbar.
    this.presence = new PresenceService({
      ajna: this.ajna,
      getPosition: () => this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null,
      getHeading: () => (typeof window.ajnaHeadingRad === 'number' ? window.ajnaHeadingRad : null),
    })
    this.presence.start()
    window.ajnaPresence = this.presence
    this._unsubs.push(() => { try { this.presence?.stop() } catch {} })
    // Apply a persisted manual north-alignment offset (optional calibration).
    const align = parseFloat(localStorage.getItem(ALIGN_KEY) || '0')
    if (Number.isFinite(align)) this.wand.setAlignmentDeg(align)

    // Apply the persisted "run in background" preference — starts the foreground
    // service + persistent notification so the app stays usable with the screen off.
    if (MobileShell._bgServiceOn()) this.wand.setBackgroundService(true)
    this._startBackgroundStatus()

    this._unsubs.push(
      this.wand.onStatusChange((connected) => { this.wandConnected = connected; this._renderSettings(); this._refreshDeviceModal() }),
      this.wand.onPointingModeChange(() => { this._renderSettings(); this._refreshDeviceModal() }),
      this.wand.onOrientation((o) => {
        const el = document.querySelector('[data-role="wand-orientation"]')
        if (el) el.textContent =
          `Heading ${o.headingDeg.toFixed(0)}° · ${o.eff || o.mode || ''} · Genauigkeit ${o.acc ?? '?'}/3`
      }),
      this.uwb.onStatusChange((connected) => { this.uwbConnected = connected; this._renderSettings(); this._refreshDeviceModal() })
    )

    // Debug-Log: capture all wand + connection events for the collapsible viewer
    // (orientation is excluded — it's continuous and would flood the log).
    this._unsubs.push(
      // Skip raw 'gesture' — the wand already sends a readable "Geste: …" log line
      // (covers Button 1 too, which only emits effects). Other events stay raw.
      this.wand.on('*', (e) => { if (e?.type !== 'gesture') this._logEvent(this._fmtWandEvent(e)) }),
      // Readable diagnostic lines: gestures (wand) + voice ptt/STT (app-side).
      this.wand.onLog((line) => this._logEvent(line)),
      this.wand.onState((name) => this._logEvent('state → ' + name)),
      this.wand.onPointingModeChange((m) => this._logEvent('mode → ' + m)),
      this.wand.onInteraction((i) => this._logEvent(`interact ${i.action}${i.name ? ' → ' + i.name : ''}`)),
      this.wand.onStatusChange((c) => this._logEvent('Stab ' + (c ? 'verbunden' : 'getrennt'))),
      this.uwb.onStatusChange((c) => this._logEvent('UWB ' + (c ? 'verbunden' : 'getrennt'))),
      this.ajna.onAuthChanged((u) => this._logEvent(u ? `login ${u.email || ''}` : 'logout')),
      // Selection lock (Button 2): show a small popup with the locked object.
      // Secondary to the screen-off audio path — the wand+TTS flow needs no screen.
      this.wand.onLock((o) => { this._logEvent(o ? `lock → ${o.name || o.id}` : 'lock aufgehoben'); this._showSelectionPopup(o) })
    )
  }

  _vibrate(event, type) {
    const pattern = hapticPattern(event, type)
    const plugin = this._aim?.plugin?.()
    if (plugin) plugin.vibrate({ pattern }).catch(() => {})
    else try { navigator.vibrate?.(pattern) } catch {}
  }

  async _togglePocket() {
    try { await this._pocket.setActive(!this._pocket.active) }
    catch (e) {
      console.warn('[pocket]', e?.message || e)
      this._flashNotice(t('Der Hosentaschen-Modus braucht die Standort-Freigabe des Telefons.'))
      this._renderSettings()
    }
  }

  /** "Run in background" preference (persisted). */
  static _bgServiceOn() { try { return localStorage.getItem('ajna_bg_service') === '1' } catch { return false } }

  // ── Die Zeile der dauerhaften Benachrichtigung ─────────────────────────
  // „Nächstes: Laterne (12 m) · 3 Objekte im Umkreis · 2 Server verbunden" statt
  // „UWB 2/3": was in der Nähe ist, interessiert unterwegs, und ob die Server
  // noch dran sind; der Gerätestand steht klein darunter.
  // Neu gerechnet bei Bewegung, Objekt- und Serveränderungen, höchstens alle 5 s, und
  // nur an den Dienst geschickt, wenn er läuft (Hintergrund an oder ein Gerät
  // verbunden) und sich der Text geändert hat.
  static STATUS_MIN_MS = 5000
  _startBackgroundStatus() {
    this._bgStatusText = ''
    const bump = () => this._pushBackgroundStatus()
    this._unsubs.push(
      this.positionSource?.onPosition?.(bump) || (() => {}),
      this.ajna.onObjectsChanged?.(bump) || (() => {}),
      this.ajna.onServersChanged?.(bump) || (() => {}),
    )
    try { window.agentFilters?.onChange?.(bump) } catch {}
    const timer = setInterval(bump, 30000)
    this._unsubs.push(() => clearInterval(timer))
    bump()
  }
  _pushBackgroundStatus(force = false) {
    const now = Date.now()
    if (!force && now - (this._bgStatusAt || 0) < MobileShell.STATUS_MIN_MS) {
      if (!this._bgStatusTimer) this._bgStatusTimer = setTimeout(() => { this._bgStatusTimer = null; this._pushBackgroundStatus() }, MobileShell.STATUS_MIN_MS)
      return
    }
    this._bgStatusAt = now
    if (!(MobileShell._bgServiceOn() || this._pocket?.active || this.wandConnected || this.uwbConnected)) return
    let text = ''
    try {
      text = nearbyStatusText({
        objects: this.ajna.getObjectList?.() || [],
        pos: this.positionSource?.getWorldPosition?.() || null,
        filters: window.agentFilters || null,
        selfId: (o) => this.ajna.isOwn?.(o),
        connectedServers: this._connectedServerCount(),
      })
    } catch (e) { console.warn('[shell] Benachrichtigungstext:', e?.message || e); return }
    if (!force && text === this._bgStatusText) return
    this._bgStatusText = text
    this.wand?.setStatusText?.(text)
  }

  /** Servers with a live realtime connection; switched-off ones do not count. null if unknown. */
  _connectedServerCount() {
    try {
      const list = this.ajna.getServers?.()
      if (!Array.isArray(list)) return null
      return list.filter(s => s.isConnected && !s.isDisconnected).length
    } catch { return null }
  }

  // Minimal "selected object" popup (body overlay, visible across tabs). The lock
  // itself + interactions work fully without it (screen-off via wand + TTS).
  _showSelectionPopup(o) {
    if (!o) { this._selPopup?.remove(); this._selPopup = null; return }
    if (!this._selPopup) {
      const el = document.createElement('div')
      el.style.cssText = 'position:fixed;left:50%;bottom:calc(var(--tabbar-height, 0px) + var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 16px);transform:translateX(-50%);z-index:6000;'
        + 'background:var(--ui-panel);color:var(--ui-ink);border:1px solid var(--ui-line);border-radius:22px;'
        + 'padding:4px 4px 4px 16px;font:15px var(--ui-font);display:flex;gap:12px;'
        + 'align-items:center;box-shadow:0 8px 32px var(--ui-shadow)'
      const label = document.createElement('span'); label.dataset.role = 'sel-name'
      const x = document.createElement('button')
      x.textContent = '✕'
      x.style.cssText = 'width:40px;height:40px;background:var(--ui-raised);border:0;color:inherit;border-radius:20px;cursor:pointer'
      x.addEventListener('click', () => this.wand?.clearLock())
      el.append(label, x)
      document.body.appendChild(el)
      this._selPopup = el
    }
    this._selPopup.querySelector('[data-role="sel-name"]').textContent = '🔒 ' + (o.name || o.id)
  }

  // Kurzlebige Hinweis-Blase (z. B. abgelehnte Interaktion aus dem Scanner) —
  // unaufdringlich, verschwindet von selbst; kein blockierendes alert().
  _flashNotice(text) {
    try {
      const el = document.createElement('div')
      el.style.cssText = 'position:fixed;left:50%;bottom:calc(var(--tabbar-height, 56px) + 24px);transform:translateX(-50%);z-index:6500;'
        + 'max-width:86vw;background:var(--ui-danger);color:var(--ui-on-danger);border-radius:14px;'
        + 'padding:10px 16px;font:15px var(--ui-font);box-shadow:0 8px 24px var(--ui-shadow)'
      el.textContent = text
      document.body.appendChild(el)
      setTimeout(() => el.remove(), 3500)
    } catch {}
  }

  _fmtWandEvent(e) {
    const d = e?.data || {}
    switch (e?.type) {
      case 'button':  return `button ${d.id}${d.long ? ' (lang)' : ''}`
      case 'tilt':    return `tilt ${d.dir}`
      case 'gesture': return `gesture ${d.name}`
      case 'effect':  return `effect ${d.domain}/${d.id}`
      default:        return `${e?.type} ${JSON.stringify(d)}`
    }
  }

  // Technische Events landen als 'debug' im geteilten Store; die onChange-
  // Subscription (init) frischt den <pre> auf.
  _logEvent(line) { messageLog.push(line, 'debug') }

  // Debug-<pre>: ALLE Kategorien, neueste zuerst (mit Uhrzeit + Icon).
  _debugLogText() {
    return messageLog.entries().slice().reverse()
      .map(e => `${new Date(e.t).toTimeString().slice(0, 8)}  ${CATS[e.cat]?.icon || ''} ${e.text}`)
      .join('\n')
  }
  _refreshDebugLog() {
    const el = document.querySelector('[data-role="debug-log"]')
    if (el) el.textContent = this._debugLogText()
  }

  destroy() {
    this._unsubs.forEach(fn => { try { fn() } catch {} })
    this._unsubs = []
    if (this._debugTimer) clearInterval(this._debugTimer)
    this._debugTimer = null
    this._selPopup?.remove(); this._selPopup = null
    this._logPanel?.destroy(); this._logPanel = null
    if (window.ajnaLogPanel) delete window.ajnaLogPanel
    this._questPanel?.destroy(); this._questPanel = null
    this._questEditor?.destroy(); this._questEditor = null
    this._quests = null
    if (window.ajnaQuestEditor) delete window.ajnaQuestEditor
    this._scanner?.destroy(); this._scanner = null
    this._mapFrame?.destroy(); this._arFrame?.destroy(); this._mapCard?.destroy()
    this._mapFrame = this._arFrame = this._mapCard = null
    clearInterval(this._tapeTimer)
    if (window.ajnaMapCard) delete window.ajnaMapCard
    if (window.ajnaTalkTo) delete window.ajnaTalkTo
  }

  // ───────────────────────────────────────────────────────────────────

  _wireTabs() {
    // Die Reiterleiste steht fest in index.html — sie ist beim ersten Bild da,
    // bevor irgendein Modul läuft. Beschriftet wird sie deshalb hier nach, sobald
    // der Katalog steht; sonst bliebe sie als einzige Fläche dauerhaft deutsch.
    for (const def of TAB_DEFS) {
      const b = document.querySelector(`.shell-tabbar button[data-tab="${def.id}"]`)
      if (!b) continue
      const text = b.querySelector('span:not(.tab-icon)')
      if (text) text.textContent = t(def.label)
      b.setAttribute('aria-label', t(def.label))
    }
    const tabs = document.querySelectorAll('.shell-tabbar button[data-tab]')
    const views = document.querySelectorAll('.shell-view[data-view]')
    tabs.forEach(btn => {
      btn.addEventListener('click', () => {
        // The open tab again: from a settings page back to the overview.
        if (btn.dataset.tab === 'settings' && this.activeTab === 'settings') this._showSection(null)
        this.switchTo(btn.dataset.tab)
      })
    })
    // Initial-Sichtbarkeit konsolidieren (HTML hatte die map-Tab schon aktiv,
    // aber bei Hot-Reload-Stand koennte das verschoben sein).
    tabs.forEach(b => b.classList.toggle('active', b.dataset.tab === this.activeTab))
    views.forEach(v => v.classList.toggle('active', v.dataset.view === this.activeTab))
  }

  switchTo(tabId) {
    if (!TAB_DEFS.find(x => x.id === tabId)) return
    this.activeTab = tabId
    document.querySelectorAll('.shell-tabbar button[data-tab]').forEach(b =>
      b.classList.toggle('active', b.dataset.tab === tabId)
    )
    document.querySelectorAll('.shell-view[data-view]').forEach(v =>
      v.classList.toggle('active', v.dataset.view === tabId)
    )
    // Leaflet zeichnet falsche Tiles, wenn die Map waehrend Display:none
    // initialisiert wurde oder die Groesse sich geaendert hat. invalidateSize
    // ist der dokumentierte Fix.
    if (tabId === 'map' && window.map?.invalidateSize) {
      requestAnimationFrame(() => {
        window.map.invalidateSize()
        window.dispatchEvent(new Event('ajna:map-shown'))
      })
    }

    this._minimap?.setVisible(MINIMAP_TABS.has(tabId))
    this._runTape(tabId === 'ar')
    // AR-View: die Babylon-Szene direkt im Tab laden. Render-Loop nur aktiv,
    // solange der AR-Tab offen ist.
    if (tabId === 'ar') {
      this._onArTab()
    } else {
      window.arPause?.()
    }
    if (tabId === 'settings') this._refreshCameraList()

    // Scanner nur bei offenem Tab live halten (Abo, Zeitgeber, Zeichnen).
    this._scanner?.setActive(tabId === 'nearby')
  }

  // The tab loads the scene right away; camera AR ("Switch Camera") runs in
  // the app itself. Immersive WebXR (ARCore) is the one thing the WebView
  // cannot do — for that the goggles button hands the page to Chrome.
  _onArTab() {
    this._ensureAr()
    requestAnimationFrame(() => window.arResume?.())
  }

  // The goggles button in the AR view: only in the app (in Chrome itself the
  // Babylon "Enter XR" button does the job).
  // The goggles 🥽 in the AR view. Tap: the app's own Cardboard split
  // (StereoView, reached through window.ajnaStereo once the AR bundle runs).
  // Long press: the older road — hand the page to Chrome for immersive WebXR
  // (which falls back to Chrome's Cardboard runtime where ARCore is missing).
  static LONG_PRESS_MS = 700
  _wireXrLaunch() {
    const btn = document.querySelector('.shell-view[data-view="ar"] [data-action="ar-stereo"]')
    if (!btn) return
    btn.hidden = false
    btn.title = btn.ariaLabel = t('Stereo-Ansicht für die Brille')
    let pressTimer = null, longPressed = false
    btn.addEventListener('pointerdown', () => {
      longPressed = false
      clearTimeout(pressTimer)
      pressTimer = setTimeout(() => { longPressed = true; this._openXrInChrome() }, MobileShell.LONG_PRESS_MS)
    })
    const cancel = () => clearTimeout(pressTimer)
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, cancel)
    btn.addEventListener('contextmenu', (e) => e.preventDefault())
    btn.addEventListener('click', () => {
      if (longPressed) { longPressed = false; return }
      const stereo = window.ajnaStereo
      if (!stereo) { this._toast?.show(t('Die AR-Ansicht lädt noch — gleich noch einmal tippen.')); return }
      stereo.toggle().catch(err => this._toast?.show(t('Stereo-Ansicht nicht möglich') + (err?.message ? ` (${err.message})` : '')))
    })
  }

  // Open the AR page in Chrome (WebXR + ARCore), carrying the login tokens and
  // the filter config so work continues there — and the wish to enter XR at
  // once (`autoxr`), which the page answers with a single tap target.
  //
  // The page itself comes from the APK via a loopback server (LocalServer
  // plugin): http://localhost is a secure context, so WebXR works and the
  // web app need not be deployed first. API and auth stay with the remote
  // server (payload.base). Without the plugin (desktop) the page is loaded
  // from that server instead.
  async _openXrInChrome() {
    const apiBase = this._arWebBase()
    if (!apiBase) {
      this._toast?.show(t('Kein erreichbarer Server konfiguriert — bitte zuerst unter Einstellungen → Verwaltung → Server eintragen.'))
      return
    }
    let pageBase = apiBase
    let LocalServer = null
    try {
      const { Capacitor, registerPlugin } = await import('@capacitor/core')
      if (Capacitor?.isNativePlatform?.()) {
        LocalServer = registerPlugin('LocalServer')
        const { url } = await LocalServer.start()
        if (url) pageBase = url   // e.g. http://localhost:43219 (bundled assets)
      }
    } catch (err) {
      console.warn('[xr] lokaler Server nicht verfügbar, nutze Server-Deploy:', err?.message || err)
    }
    const url = this._buildArDeepLink(pageBase, apiBase)
    if (!url) return
    // Chrome by name — no "open with" chooser; any browser if Chrome is missing.
    try {
      if (LocalServer) { await LocalServer.openInChrome({ url }); return }
    } catch (err) {
      console.warn('[xr] Chrome-Start über das Plugin fehlgeschlagen:', err?.message || err)
    }
    window.open(url, '_blank')
  }

  _arWebBase() {
    // The API backend must be a real server (Chrome talks to it, not to the WebView).
    const isLocal = (u) => !u || /localhost|127\.0\.0\.1|capacitor/i.test(u)
    const servers = this.ajna?.getServers?.() || []
    const real = servers.map(s => s.url).find(u => !isLocal(u))
    if (real) return real
    const def = this.ajna?.defaultClient?.url
    return isLocal(def) ? null : def
  }

  // pageBase: where Chrome loads the PAGE from (loopback server or the remote
  // server). apiBase: the API/auth backend in the payload (always the remote
  // server, even when the page comes from localhost).
  _buildArDeepLink(pageBase = null, apiBase = null) {
    const base = apiBase || this._arWebBase()
    if (!base) return null
    const page = pageBase || base
    // Carry the ENTIRE multi-server setup verbatim so EVERY connected server
    // stays logged in in Chrome: the server registry + each server's PocketBase
    // auth blob (`ajna_auth_<id>`). Copying the raw localStorage strings avoids
    // any coupling to PB's auth format.
    const auth = {}
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith('ajna_auth_')) auth[k] = localStorage.getItem(k)
    }
    const payload = {
      v: 2,
      base,
      registry: localStorage.getItem('ajna.servers.v1') || '',
      auth,
      filters: localStorage.getItem('ajna.layer_filters') || '',
      align: localStorage.getItem(ALIGN_KEY) || '',
      autoxr: 1
    }
    return `${page.replace(/\/+$/, '')}/index-ar.html#ajna=${b64url(JSON.stringify(payload))}`
  }

  // Inject the AR (Babylon) bundle once, the first time it is needed. It renders
  // into #renderCanvas / #ui already present in the shell HTML and reuses the
  // shared window.ajna / hub (see main.js).
  _ensureAr() {
    if (this._arLoaded) return
    this._arLoaded = true
    const loading = document.querySelector('[data-role="ar-loading"]')
    if (loading) loading.hidden = false
    const s = document.createElement('script')
    s.src = '/dist/ar.bundle.js'
    s.onload = () => { if (loading) loading.remove() }
    s.onerror = () => {
      this._arLoaded = false
      if (loading) loading.textContent = t('Die AR-Ansicht konnte nicht geladen werden.')
    }
    document.body.appendChild(s)
  }

  // ───────────────────────────────────────────────────────────────────

  /**
   * Gespräch mit einer Figur beginnen. Adressat ist das KONTO des Objekts —
   * dort hängt der Agent, der antwortet. Ohne Eigentümer geht das nicht: dann
   * gibt es niemanden, an den die Nachricht gehen könnte.
   */
  _talkTo(rec) {
    if (!rec) return
    if (!rec.owner) {
      this._toast?.show(t('Diese Figur hat kein Konto — niemand kann antworten.'),
        { title: rec.name || 'Objekt' })
      return
    }
    // FENSTER NICHT AUFREISSEN. „Sprechen" legte bisher sofort den Verlauf über
    // die Szene — genau in dem Moment, in dem man die Figur ansieht. Die Antwort
    // kommt als Toast; wer weiterreden will, tippt darauf. Das Gespräch ist
    // trotzdem eröffnet, die Eingabezeile also bereit, sobald das Fenster offen ist.
    this._logPanel?.talkTo({
      userId: rec.owner,
      name: rec.name || 'Unbekannt',
      objectId: rec.id,
      serverId: rec._origin || null,
    }, { open: false })

    // KEIN HINWEIS VORAB. Er stand sonst da, bevor es etwas zu beantworten gab:
    // erst „Antippen zum Antworten", dann die Antwort. Jetzt trägt die Antwort
    // den Hinweis selbst (MessageLogPanel._onChat).
    //
    // NUR WENN NIEMAND ANTWORTET, meldet sich der Rueckfall — sonst sässe der
    // Spieler vor einem stummen Bildschirm und wuesste nicht, ob er etwas falsch
    // gemacht hat. Genau dieser Fall trat ein, als kein Agent lief.
    const seit = Date.now()
    setTimeout(() => {
      if ((this._logPanel?.letzteAntwort(rec.owner) || 0) >= seit) return
      this._toast?.show(t('Niemand antwortet gerade — antippen, um trotzdem zu schreiben.'),
        { title: rec.name || 'Gespräch', onClick: () => this._logPanel?.oeffneGespraech() })
    }, STILLE_MS)
  }

  // ── Aufträge ───────────────────────────────────────────────────────────

  /**
   * `ajnaQuestDiag()` in der Browser-Konsole — warum steht dieser Knopf (nicht) da?
   *
   * Die Auftragsliste trifft ihre Entscheidungen an vier Stellen: Der Server
   * sagt, ob Annehmen in Frage kommt (`canAccept`), die Übersetzung macht daraus
   * einen Zustand, der Zustand bestimmt die Knöpfe, und die Annahme-Nähe kann
   * einen davon wieder sperren. Fehlt am Ende ein Knopf, ist von aussen nicht
   * zu sehen, welche der vier es war.
   *
   * Gibt genau das aus — je Auftrag eine Zeile.
   */
  _wireQuestDiag() {
    window.ajnaQuestDiag = () => {
      const zeilen = (this._questPanel?._quests || []).map(q => ({
        Name: q.titel,
        Zustand: q.status,
        meiner: q.meine === true,
        Probelauf: q.probelauf === true,
        veroeffentlicht: q.roh?.published !== false,
        darfAnnehmen: q.darfAnnehmen,
        darfSpielen: q.darfSpielen,
        bearbeiteIch: q.bearbeiteIch === true,
        Naehe: q.annahme?.noetig ? `${q.annahme.radiusM} m — ${q.annahme.ok ? 'ok' : q.annahme.grund}` : '—',
        Knoepfe: (q.meine && q.darfSpielen === false ? '(nur Bearbeiten)' : ''),
      }))
      if (console.table) console.table(zeilen); else console.log(zeilen)
      console.log('Bundle vom:', document.querySelector('script[src*="mobile.bundle"]')?.src || '?')
      return zeilen
    }
  }

  /**
   * Aufträge in Echtzeit — ohne ein einziges neues Abo.
   *
   * Die Objekte laufen ohnehin schon über PocketBase-Realtime durch den
   * Manager; ein Auftrag IST ein Objekt (`type: "call"`). Ein eigenes Abo wäre
   * derselbe Strom ein zweites Mal — mehr Verbindungen, mehr Zustand, dieselben
   * Daten. Deshalb nur ein Filter auf dem, was schon fliesst.
   *
   * GEBREMST: Ein Abschluss bewegt mehrere Datensätze (Auftrag, Belohnung,
   * geforderte Gegenstände) und löst dann ebenso viele Ereignisse aus. Ohne
   * Bremse liefe die Liste dreimal hintereinander.
   */
  _wireQuestRealtime() {
    let timer = null
    const nachziehen = () => {
      if (timer) return
      timer = setTimeout(() => { timer = null; this._questsLaden().catch(() => {}) }, 800)
    }
    this._questAbo = this.ajna.onObjectEvent?.((rec) => {
      if (rec?.type !== 'call') return
      // Nur was mich angeht. Fremde Aufträge ändern sich dauernd — der
      // World-Director allein schreibt im Sekundentakt.
      const ich = this.ajna.currentUser?.()?.id
      const c = rec.state?.call || {}
      if (!ich || (String(rec.owner || '') !== ich && String(c.claimedBy || '') !== ich)) return
      nachziehen()
    }) || null
  }

  /** Liste holen und in den Panel geben. Fehler stehen dort, nicht in der Konsole. */
  async _questsLaden() {
    if (!this._questPanel) return
    // EINER NACH DEM ANDEREN. Seit die Liste auch auf Realtime-Ereignisse
    // nachlädt, können zwei Läufe überlappen — und weil beide dieselbe Route
    // mit demselben Anfrage-Schlüssel benutzen, storniert das SDK den ersten.
    // Der brach dann mit „autocancelled" ab und landete als Fehlerbanner in
    // der Liste. Ein zweiter Anlauf wird gemerkt statt gestartet.
    if (this._questsLaedt) { this._questsNochmal = true; return }
    this._questsLaedt = true
    try {
      const { quests, fehler, verborgen } = await this._quests.laden()
      this._questStandMelden(quests)
      this._questPanel.setQuests(quests)
      // Ein Server, der nicht antwortet, darf die anderen nicht mitnehmen —
      // aber verschweigen lässt sich sein Ausfall auch nicht: seine Aufträge
      // fehlen dann in der Liste.
      if (fehler.length) {
        // Je Server EINE Zeile: Region und eigene Aufträge scheitern beide,
        // und zweimal dasselbe zu lesen macht es nicht klarer.
        const proServer = new Map()
        for (const f of fehler) if (!proServer.has(f.server)) proServer.set(f.server, f)
        this._questPanel.setFehler([...proServer.values()].map(f => {
          const name = f.label || f.server
          if (f.status === 401 || f.status === 403) {
            return t('{server}: nicht angemeldet — Aufträge von dort fehlen.')
              .replace('{server}', name)
          }
          return `${name}: ${f.error}`
        }).join(' · '))
      }
      // Kein Standort freigegeben, also nicht nach der Umgebung gefragt. Das
      // ist kein Ausfall, sondern eine Einstellung — und muss trotzdem
      // dastehen, sonst sieht eine unvollständige Liste vollständig aus.
      this._questPanel.setHinweis(verborgen?.length
        ? t('Für {server} ist kein Standort freigegeben — Aufträge in der Nähe bleiben ausgeblendet. Zu ändern unter Einstellungen › Standort.')
            .replace('{server}', verborgen.map(v => v.label).join(', '))
        : null)
    } catch (err) {
      this._questPanel.setFehler(err?.message || String(err))
    } finally {
      this._questsLaedt = false
      if (this._questsNochmal) {
        this._questsNochmal = false
        this._questsLaden().catch(() => {})
      }
    }
  }

  /** Knopf aus der Detailansicht. Wirft weiter — der Panel zeigt die Ablehnung. */
  /**
   * Was sich seit dem letzten Laden getan hat — und dem Spieler etwas sagt.
   *
   * Ein Auftrag wird nicht in dem Moment fertig, in dem man ihn meldet: Beim
   * Abnahmeweg „Stichprobe" entscheidet der Aussteller später, beim Schwarm
   * mehrere Leute. Bis dahin passiert für den Bearbeiter sichtbar NICHTS —
   * er hat gemeldet und erfährt nie, wie es ausging. Genau diese Übergänge
   * werden hier gemeldet.
   *
   * Verglichen wird gegen den vorigen Stand, nicht gegen eine Merkliste: Was
   * einmal gemeldet wurde, ist damit auch über einen Neustart hinweg nicht
   * doppelt zu sehen — der vorige Stand ist dann leer, und es wird nichts
   * gemeldet.
   */
  _questStandMelden(neu) {
    const vorher = this._questStand || null
    const jetzt = new Map((neu || []).map(q => [q.id, q.status]))
    if (vorher) {
      for (const q of neu || []) {
        const alt = vorher.get(q.id)
        if (!alt || alt === q.status) continue
        // Nur was MICH betrifft: Für fremde Aufträge, die ich weder halte noch
        // ausgeschrieben habe, ist ein Zustandswechsel kein Ereignis.
        if (!q.meine && !q.bearbeiteIch) continue
        const titel = q.titel || t('Auftrag')
        if (q.status === 'erledigt') {
          this._meldung(t('Auftrag „{titel}" ist abgeschlossen.').replace('{titel}', titel), titel)
        } else if (q.status === 'eingereicht') {
          this._meldung(t('Auftrag „{titel}" wartet auf Abnahme.').replace('{titel}', titel), titel)
        } else if (alt === 'eingereicht' && (q.status === 'angenommen' || q.status === 'offen')) {
          // Zurück aus der Prüfung heisst: abgelehnt. Das ist die Nachricht,
          // die am ehesten untergeht, und die am meisten zählt.
          this._meldung(t('Auftrag „{titel}" wurde zurückgewiesen.').replace('{titel}', titel), titel)
        } else if (q.status === 'abgelaufen') {
          this._meldung(t('Auftrag „{titel}" ist abgelaufen.').replace('{titel}', titel), titel)
        }
      }
    }
    this._questStand = jetzt
  }

  /** Einmal sagen — im Verlauf UND als kurze Einblendung. */
  _meldung(text, titel) {
    try { messageLog.push(text, 'interact') } catch {}
    try { this._toast?.show(text, { title: titel || t('Auftrag'), log: false }) } catch {}
  }

  async _questAktion(q, aktion, extra) {
    const proof = aktion === 'submit'
      ? this._quests.nachweisBauen({ note: extra?.note || '' })
      : null
    // Kennung der zuvor abgelegten Bilder mitgeben; der Server prüft, dass sie
    // dem Melder und diesem Auftrag gehören.
    if (proof && extra?.proofId) proof.proofId = extra.proofId
    const res = await this._quests.aktion(q, aktion, { ...(extra || {}), proof })
    // Der Server antwortet bei fehlendem Nachweis mit einer Liste der Lücken —
    // die gehört in die Meldung, nicht nur der nackte Fehlertext.
    await this._questsLaden()
    // Was gerade geschehen ist, gehört gesagt — der Zustandsvergleich beim
    // Laden meldet nur, was SPÄTER passiert (Abnahme durch andere).
    const titel = q.titel || t('Auftrag')
    if (aktion === 'submit') {
      this._meldung(res?.status === 'done'
        ? t('Auftrag „{titel}" abgeschlossen.').replace('{titel}', titel)
        : t('Auftrag „{titel}" gemeldet — wartet auf Abnahme.').replace('{titel}', titel), titel)
    } else if (aktion === 'accept') {
      this._meldung(t('Auftrag „{titel}" angenommen.').replace('{titel}', titel), titel)
    } else if (aktion === 'confirm') {
      this._meldung(t('Abschluss bestätigt: „{titel}".').replace('{titel}', titel), titel)
    } else if (aktion === 'reject') {
      this._meldung(t('Abschluss zurückgewiesen: „{titel}".').replace('{titel}', titel), titel)
    }
    const karma = Number(res?.karma)
    if (Number.isFinite(karma) && karma > 0) {
      this._toast?.show(`+${karma} Karma`, { title: titel })
    }
    return res
  }


  /**
   * Title bar, mode rail and buttons on the map and in AR. The active mode is
   * always visible there — a half-empty map would otherwise look broken.
   */
  _wireFrames(getPosition) {
    const filters = window.agentFilters || null
    const mapView = document.querySelector('.shell-view[data-view="map"]')
    const arView = document.querySelector('.shell-view[data-view="ar"]')
    if (!mapView || !arView) return

    const map = this._mapFrame = new ViewFrame({ parent: mapView, title: t('Karte'), filters })
    const gps = map.addSegment({ html: gpsText(getPosition()) })
    const showGps = () => {
      const text = gpsText(getPosition())
      if (gps.textContent !== text) gps.textContent = text
    }
    this._unsubs.push(this.positionSource?.onPosition?.(showGps) || (() => {}))
    map.addMenu({ html: icon('layers'), label: t('Kartenansicht'), items: () => {
      const base = window.ajnaMapBase
      const items = (base?.list() || []).map(b => ({ label: b.label, checked: b.key === base.current(), onClick: () => base.set(b.key) }))
      const debug = window.ajnaInterestAreaDebug
      if (isAdvanced() && debug) items.push({ label: t('Interessensbereiche'), checked: !!debug.on, onClick: () => debug.toggle() })
      return items
    } })

    const round = document.createElement('div')
    round.className = 'ui-round'
    const add = (html, label, onClick) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.innerHTML = html
      b.title = label
      b.setAttribute('aria-label', label)
      b.addEventListener('click', onClick)
      round.appendChild(b)
      return b
    }
    add('+', t('Vergrößern'), () => window.map?.zoomIn())
    add('−', t('Verkleinern'), () => window.map?.zoomOut())
    const locate = add(icon('locate'), t('Meine Position'), () => window.ajnaGpsControl?.toggle())
    const onFollow = (ev) => locate.setAttribute('aria-pressed', String(ev.detail === 'following'))
    window.addEventListener('ajna:map-follow', onFollow)
    this._unsubs.push(() => window.removeEventListener('ajna:map-follow', onFollow))
    map.el.appendChild(round)

    this._mapCard = new MapCard({
      parent: mapView, ajna: this.ajna, actions: this._nearbyActions, filters, getPosition,
      onScan: (rec) => { this.switchTo('nearby'); this._scanner?.lock(rec.id) },
      onEdit: (rec) => this.getUI?.()?.editorUI?.fillEditor?.(rec),
      onMore: (rec, button) => {
        const r = button.getBoundingClientRect()
        this.getUI?.()?.objectActions?.showFor(rec, r.left, r.top)
      },
    })
    window.ajnaMapCard = this._mapCard   // the map bundle reports the tapped marker

    // AR: the picture stays free. main.js puts its GPS and compass state into
    // the bar and Editor/Debug into the menu, once it is loaded.
    const ar = this._arFrame = new ViewFrame({ parent: arView, title: t('AR'), filters, folded: true })
    const goggles = arView.querySelector('[data-action="ar-stereo"]')
    if (goggles) { goggles.className = 'ui-seg'; goggles.innerHTML = icon('goggles'); goggles.dataset.last = ''; ar.bar.appendChild(goggles) }
    window.ajnaArFrame = ar
    const tape = document.createElement('canvas')
    tape.className = 'ui-tape'
    ar.el.insertBefore(tape, ar.rail || null)
    this._tape = tape

    const tint = () => document.documentElement.style.setProperty('--ui-tab', `var(--ui-${filters?.getMode?.() || ALL})`)
    tint()
    if (filters?.onChange) this._unsubs.push(filters.onChange(tint))
  }

  /** The compass strip over the camera picture; it runs only while AR is open. */
  _runTape(on) {
    clearInterval(this._tapeTimer)
    if (!on || !this._tape) return
    let drawn
    this._tapeTimer = setInterval(() => {
      if (document.hidden) return
      const cv = this._tape, W = cv.clientWidth, h = window.ajnaCameraView?.()?.heading
      const heading = Number.isFinite(h) ? h : null
      const mode = window.agentFilters?.getMode?.() || ALL
      const sig = `${W}|${heading === null ? '' : heading.toFixed(1)}|${mode}`
      if (!W || sig === drawn) return
      drawn = sig
      const dpr = Math.min(3, window.devicePixelRatio || 1)
      cv.width = W * dpr; cv.height = TAPE_H * dpr
      const ctx = cv.getContext('2d')
      ctx.scale(dpr, dpr)
      // Over a camera picture only light on dark works, whatever the theme.
      const v = THEMES.dark.vars
      drawTape(ctx, { W, heading, accent: scanMode(mode).dark, ink: v.ink, dim: '#c3ccd6', on: v.on, outline: v.bg })
    }, TAPE_MS)
  }

  /** Editor öffnen — mit echtem Inventar, eigenen Gruppen und Sichtbarkeit. */
  async _questBearbeiten(q, opts = {}) {
    if (!this._questEditor) return
    const ed = this._questEditor
    ed.server = this._quests.serverListe()
    ed.gruppen = await this._quests.gruppen()
    const formular = q ? await this._quests.formularFuer(q) : null
    // Belohnungen kommen aus dem Inventar AUF DIESEM SERVER — Treuhand und
    // Tausch sind eine Transaktion eines Servers.
    const aufServer = formular?.server || ed.server.find(s => s.isDefault)?.id || null
    ed.inventar = this._quests.inventar(q?.id || null, aufServer)
    // Wechselt jemand den Server, ist der bisherige Bestand nicht mehr der
    // richtige — sonst stünde dort eine Gattung zur Wahl, die es dort nicht gibt.
    ed.onServerChanged = (serverId) => {
      ed.inventar = this._quests.inventar(null, serverId)
    }
    ed.open(formular, opts)
  }

  async _questSpeichern(formular, veroeffentlichen) {
    await this._quests.speichern(formular, { publish: veroeffentlichen })
    await this._questsLaden()
  }

  /**
   * PocketBase-Objekt in die Form bringen, die der Auftrags-Editor erwartet.
   * Bewusst hier und nicht im Editor: der kennt Ajna-Datensätze nicht.
   *
   * Der Weg über den Bearbeiten-Dialog kennt nur den Datensatz, nicht die
   * Regionsliste — deshalb wird hier ein Anzeige-Auftrag nachgebaut, den
   * `formularFuer()` danach genauso behandelt wie einen aus der Liste.
   *
   * @param {object|null} rec
   */
  _questAus(rec) {
    if (!rec) return null
    const c = callFelder(rec.state?.call)
    const frist = c.deadline ? Date.parse(c.deadline) : NaN
    return {
      id: rec.id,
      meine: true,
      status: c.publishedAt ? (c.status === 'open' ? 'offen' : 'angenommen') : 'entwurf',
      titel: rec.name || '',
      kurz: c.summary || '',
      text: c.task || rec.description || '',
      ort: c.place || '',
      frist: Number.isFinite(frist) ? frist : null,
      belohnung: { anzahl: (c.rewardItems || []).length, was: '', steigt: Number(c.rewardStep) || 0 },
      karma: Number(c.karma) || 0,
      // ALLES aus dem Auftrag durchreichen, dann das Nötige geradeziehen.
      //
      // Vorher stand hier eine Handliste von fünf Feldern. Jedes NEUE Feld
      // fiel damit still durch: „Probelauf", „Wo annehmbar" und „Wie nah beim
      // Melden" kamen im Editor leer an — und beim Speichern schrieb der die
      // Leere zurück. Ein Auftrag verlor auf diesem Weg seine Auflagen, ohne
      // dass jemand etwas angefasst hätte.
      //
      // Dieselbe Falle wie beim alten Objekt-Editor (siehe Kopf von
      // QuestEditor.js) — nur in Leserichtung.
      roh: {
        ...c,
        verify: c.verify || 'items',
        reviewGroup: c.reviewGroup || '',
        votesNeeded: Number(c.crowdCount) || 3,
        proof: Array.isArray(c.proof) ? c.proof : [],
        listAfterHours: Number(c.listAfterHours) || 0,
      },
    }
  }

  /**
   * Abschnitt „Geräte" — Zauberstab und UWB.
   *
   * Ausgelagert, weil er nur im erweiterten Modus erscheint: Wer eine Geo-App
   * installiert hat, soll nicht erst entscheiden müssen, was „UWB-Ortung"
   * bedeutet. Als eigene Methode ist er ausserdem die Form, in der später ein
   * Funktionsmodul seinen Abschnitt beisteuert (docs/arbeitspakete.md, Paket 7).
   */
  _renderGeraeteSektion() {
    // Read HERE, not in _renderSettings: the section was moved out of there
    // and kept using a local of the old place — a ReferenceError whenever the
    // advanced mode was on, which aborted init() and with it everything set
    // up after the settings (the friends button, the chat window).
    const uwbTagName = escapeHtml((() => { try { return localStorage.getItem('ajna.uwb.tag_name') || '' } catch { return '' } })())
    const devicesOn = devicesEnabled()
    return `
      <!-- Geräte: ein Schalter für alles mit Bluetooth, darunter nur Verbinden +
           Status + Tür zu den geräte-spezifischen Einstellungen (alles, was nur
           mit verbundenem Gerät sinnvoll ist, liegt im jeweiligen Modal). -->
      ${this._fold('devices', t('Geräte'), `
        <label class="meta" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" data-field="devices-enabled" ${devicesOn ? 'checked' : ''}>
          ${t('Geräte-Funktionen')}
        </label>
        <div class="meta" style="margin-top:4px">
          ${t('Sucht per Bluetooth nach bekannten Geräten und hält die Verbindung, auch im Hintergrund. Aus: kein Bluetooth.')}
        </div>
        ${devicesOn ? `
        <div class="settings-row" style="margin-top:14px">
          <div class="label">
            <div>Zauberstab</div>
            <div class="meta" data-role="wand-status">${this.wandConnected ? 'verbunden' : 'nicht verbunden'}</div>
          </div>
          <button class="settings-btn-inline" data-action="wand-settings">Einstellungen</button>
        </div>
        <button class="settings-btn secondary" data-action="wand" style="margin-top:8px">
          ${this.wandConnected ? t('Zauberstab trennen') : t('Zauberstab verbinden')}
        </button>

        <div class="settings-row" style="margin-top:14px">
          <div class="label">
            <div>UWB</div>
            <div class="meta" data-role="uwb-status">${this.uwbConnected ? 'verbunden' : 'nicht verbunden'}</div>
          </div>
          <button class="settings-btn-inline" data-action="uwb-settings">Einstellungen</button>
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:8px">
          <span style="white-space:nowrap">UWB-Tag</span>
          <input class="settings-input" data-field="uwb-tag-name" type="text"
            value="${uwbTagName}" placeholder="z. B. DW1924 oder 1924"
            style="width:130px;margin:0;padding:6px 10px">
        </label>
        <div class="meta" style="margin-top:4px">
          Gerätename des EIGENEN Tags (DW + letzte 4 Hex der Node-ID). Leer = erster
          gefundener DW-Knoten — bei mehreren Nutzern/Ankern mit BLE nicht eindeutig!
        </div>
        <button class="settings-btn secondary" data-action="uwb" style="margin-top:8px">
          ${this.uwbConnected ? t('UWB trennen') : t('UWB verbinden')}
        </button>

        <div class="settings-row" style="margin-top:14px">
          <div class="label">
            <div>Zeigen unterwegs</div>
            <div class="meta" data-role="aim-status">${escapeHtml(this._aimStatusText())}</div>
          </div>
          <button class="settings-btn-inline" data-action="aim-settings">Einstellungen</button>
        </div>
        ` : ''}
      `)}
`
  }

  /** Abschnitt „Debug" samt Ereignis-Protokoll — ebenfalls nur erweitert. */
  _renderDebugSektion() {
    return `
      ${this._fold('debug', t('Debug'), `
        <div class="settings-row">
          <div class="label">GPS</div>
          <div class="meta" data-role="debug-gps">—</div>
        </div>
        <div class="settings-row">
          <div class="label">Server</div>
          <div class="meta" data-role="debug-backend">—</div>
        </div>
        <div class="settings-row">
          <div class="label">Objekte</div>
          <div class="meta" data-role="debug-objects">—</div>
        </div>
        <div class="settings-row">
          <div class="label">UWB</div>
          <div class="meta" data-role="debug-uwb">—</div>
        </div>
        <details style="margin-top:10px">
          <summary class="meta">Debug-Log (Events)</summary>
          <div style="display:flex;justify-content:flex-end;margin:6px 0">
            <button class="settings-btn secondary" data-action="debug-log-clear" style="width:auto;padding:2px 10px">Leeren</button>
          </div>
          <pre data-role="debug-log" style="max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px ui-monospace,Menlo,Consolas,monospace;background:var(--ui-field);padding:8px;border-radius:6px;margin:0">${escapeHtml(this._debugLogText())}</pre>
        </details>
      `)}
`
  }

  // ── Pages ─────────────────────────────────────────────────────────────
  // The overview lists all sections with their current state; a tap opens one
  // as a page of its own, its title bar leads back. Which one is open survives
  // the rebuild of the panel that every wand or UWB event triggers.
  _showSection(id) {
    this._openId = id
    const root = document.getElementById('mobileSettings')
    if (!root) return
    root.classList.toggle('has-open', !!id)
    for (const sec of root.querySelectorAll('.settings-fold')) {
      const on = sec.dataset.section === id
      sec.classList.toggle('open', on)
      sec.querySelector(':scope > .settings-fold-body').hidden = !on
      sec.querySelector(':scope > .settings-fold-head').setAttribute('aria-expanded', String(on))
      sec.querySelector('.settings-fold-state').textContent = this._sectionState(sec.dataset.section)
    }
    root.scrollTop = 0
  }

  /** What is set right now, in a few words. */
  _sectionState(id) {
    const get = (key) => { try { return localStorage.getItem(key) } catch { return null } }
    const onOff = (on) => on ? t('An') : t('Aus')
    switch (id) {
      case 'account': {
        const user = this.ajna.isLoggedIn?.() ? this.ajna.currentUser() : null
        return user ? user.username || user.email || '' : t('Nicht angemeldet')
      }
      case 'privacy': return t(privacy.label(privacy.getDefault()))
      case 'display': return [t(THEME_LABELS[themeChoice()]), SPRACHEN.find(s => s.code === sprache())?.label].filter(Boolean).join(' · ')
      case 'range': return `${t('Objekte')} ${formatRange(readRange('objects'))}`
      case 'pocket': return onOff(!!this._pocket?.active)
      case 'ar': return t('Blickfeld, Kompass, Objektkarte')
      case 'tracking': return [
        `SLAM ${onOff((get('ajna.track.slam') || 'off') !== 'off')}`,
        `Marker ${onOff((get('ajna.track.marker') || '0') !== '0')}`].join(' · ')
      case 'devices': return !devicesEnabled() ? t('Aus') : [
        this.wandConnected && t('Zauberstab'), this.uwbConnected && 'UWB'].filter(Boolean).join(' · ') || t('Nichts verbunden')
      case 'system': return `${t('Hintergrund')} ${onOff(MobileShell._bgServiceOn())}`
      case 'debug': return t('Zustand und Protokoll')
      case 'help': return t('Handbuch')
      default: return ''
    }
  }

  /** One settings page. `body` is trusted template HTML. */
  _fold(id, title, body) {
    const open = this._openId === id
    const look = SECTION_LOOK[id]
    return `
      <section class="settings-section settings-fold${open ? ' open' : ''}" data-section="${id}" style="--ui-accent:var(--ui-${look.color})">
        <button type="button" class="settings-fold-head" aria-expanded="${open}">
          <span class="settings-fold-back" aria-hidden="true">‹</span>
          <span class="settings-fold-icon">${icon(look.icon, 24)}</span>
          <span class="settings-fold-text"><h3>${escapeHtml(title)}</h3><span class="settings-fold-state">${escapeHtml(this._sectionState(id))}</span></span>
          <span class="settings-fold-chevron" aria-hidden="true">›</span>
        </button>
        <div class="settings-fold-body"${open ? '' : ' hidden'}>${body}</div>
      </section>`
  }

  /**
   * An explanation below a control moves behind its ⓘ. Lines that carry a
   * state (data-role) or a link stay where they are.
   */
  _tuckExplanations(root) {
    for (const note of root.querySelectorAll('.settings-fold-body > div.meta:not([data-role])')) {
      const row = note.previousElementSibling
      if (note.children.length || row?.tagName !== 'LABEL' || !note.textContent.trim()) continue
      const text = note.textContent.replace(/\s+/g, ' ').trim()
      const hint = infoHint(text)
      hint.style.order = 1   // after the name, before a switch (order 2)
      const name = [...row.childNodes].find(n => n.nodeType === 1 ? n.tagName === 'SPAN' : n.textContent.trim())
      if (name?.nodeType === 3) {
        const span = document.createElement('span')
        name.replaceWith(span); span.append(name)
        span.after(hint)
      } else if (name) name.after(hint)
      else row.append(hint)
      note.remove()
    }
  }

  /** Fill the camera select with the back cameras the browser names right now;
   *  entries without a deviceId (no permission yet) are useless and skipped. */
  async _refreshCameraList() {
    const camSel = document.querySelector('#mobileSettings [data-field="ar-camera"]')
    if (!camSel) return
    let cams = []
    try { cams = (await listCameras()).filter(c => c.id) } catch {}
    let chosen = ''
    try { chosen = localStorage.getItem('ajna.ar.camera_id') || '' } catch {}
    // The value is the label: deviceIds do not survive an app restart in the
    // WebView (ArPassthrough.chosenCameraId). A stale choice matching no camera
    // goes back to automatic instead of silently failing at open time.
    if (chosen && cams.length && !cams.some(c => c.label === chosen)) {
      chosen = ''
      try { localStorage.removeItem('ajna.ar.camera_id') } catch {}
    }
    for (const o of [...camSel.options]) if (o.value) o.remove()
    for (const c of cams) {
      const o = document.createElement('option'); o.value = c.label; o.textContent = c.label
      if (c.label === chosen) o.selected = true
      camSel.appendChild(o)
    }
  }

  _renderSettings() {
    // Zusatzfunktionen nur auf Wunsch — siehe core/advancedMode.js.
    const erweitert = isAdvanced()
    const root = document.getElementById('mobileSettings')
    if (!root) return
    // EINE QUELLE. Vorher stand hier `!!this.ajna.currentUser()` — der
    // Datensatz überlebt den Ablauf des Tokens, also zeigte dieser Abschnitt
    // „eingeloggt", während die Serverliste nichts zeigte und die Anfragen in
    // 401 liefen. Jetzt entscheidet derselbe Zustand wie dort.
    const sitzung = this.ajna.sessionState?.() ?? (this.ajna.isLoggedIn() ? 'valid' : 'none')
    const loggedIn = sitzung === 'valid'
    const user = loggedIn ? this.ajna.currentUser() : null
    // Beim Ablauf noch den Namen nennen können — wer eben angemeldet war, soll
    // lesen, WESSEN Sitzung abgelaufen ist, statt vor einem unerklärten
    // Formular zu sitzen.
    const abgelaufenerName = sitzung === 'expired'
      ? (this.ajna.lastUserRaw?.()?.username || this.ajna.lastUserRaw?.()?.email || '')
      : ''
    const displayName = user?.username || user?.email || user?.id || ''
    // AR-FOV-Kalibrierfaktor (per Gerät): vom AR-Client, sonst aus localStorage.
    const arFovFactor = window.arFovCalibration?.factor
      ?? (parseFloat(localStorage.getItem('ajna.ar.fov_factor')) || 1)
    const arNorth = (() => { try { return parseFloat(localStorage.getItem('ajna.ar.north_offset')) || 0 } catch { return 0 } })()
    const arEyeHeight = (() => { try { const v = parseFloat(localStorage.getItem('ajna.ar.eye_height')); return Number.isFinite(v) && v > 0.5 && v < 2.5 ? v : 1.7 } catch { return 1.7 } })()
    const mapNorth = (() => { try { return parseFloat(localStorage.getItem('ajna.map.north_offset')) || 0 } catch { return 0 } })()
    const arAbsYaw = (() => { try { return localStorage.getItem('ajna.ar.abs_yaw') !== '0' } catch { return true } })()
    const trackSlam = (() => { try { return localStorage.getItem('ajna.track.slam') || 'off' } catch { return 'off' } })()
    const arCameraId = (() => { try { return localStorage.getItem('ajna.ar.camera_id') || '' } catch { return '' } })()
    const trackMarker = (() => { try { const v = localStorage.getItem('ajna.track.marker'); return v === '1' || v === 'aruco' ? v : '0' } catch { return '0' } })()
    const arucoFn = (() => { try { const v = parseFloat(localStorage.getItem('ajna.aruco.fn')); return v > 0.2 && v < 5 ? v : null } catch { return null } })()
    const uwbTagName = (() => { try { return localStorage.getItem('ajna.uwb.tag_name') || '' } catch { return '' } })()
    const arFovSlider = (() => { try { return localStorage.getItem('ajna.ar.fov_slider') === '1' } catch { return false } })()
    const arCompass = (() => { try { return localStorage.getItem('ajna.ar.compass_indicator') !== '0' } catch { return true } })()
    const arAura = (() => { try { return localStorage.getItem('ajna.ar.aura') !== '0' } catch { return true } })()
    const arAuraRange = (() => { try { const v = parseFloat(localStorage.getItem('ajna.ar.aura_range')); return Number.isFinite(v) && v > 0 ? v : 100 } catch { return 100 } })()
    // Sichtweiten der 3D-Ansicht (siehe renderRange.js)
    const reichweite = (name) => {
      const d = RANGE_DEFS[name], v = readRange(name)
      return `<input type="range" data-field="range-${name}" min="${d.min}" max="${d.max}" step="${d.step}"
                value="${sliderFromValue(name, v)}" style="flex:1">
              <span class="meta" data-role="range-${name}-val" style="min-width:52px;text-align:right">${formatRange(v)}</span>`
    }

    root.classList.toggle('has-open', !!this._openId)
    root.innerHTML = `
      <div class="ui-bar settings-title"><div class="ui-bar-title" role="heading" aria-level="1">${t('Einstellungen')}</div></div>
      ${this._fold('account', t('Konto'), `
        ${loggedIn ? `
          <div class="settings-row">
            <div class="label">
              <div>${escapeHtml(displayName)}</div>
              <div class="meta">eingeloggt</div>
            </div>
            <button class="settings-btn-inline" data-action="logout">Logout</button>
          </div>
        ` : `
          ${sitzung === 'expired' ? `
            <div class="settings-row" data-role="session-expired">
              <div class="label">
                <div>${t('Sitzung abgelaufen')}</div>
                <div class="meta">${abgelaufenerName
                  ? `${escapeHtml(abgelaufenerName)} — ${t('bitte neu anmelden')}`
                  : t('bitte neu anmelden')}</div>
              </div>
            </div>
          ` : ''}
          <input class="settings-input" data-field="email"
                 type="email" inputmode="email" autocapitalize="off"
                 autocomplete="email" placeholder="E-Mail"
                 ${abgelaufenerName.includes('@') ? `value="${escapeHtml(abgelaufenerName)}"` : ''}>
          <input class="settings-input" data-field="password"
                 type="password" autocomplete="current-password" placeholder="Passwort">
          <button class="settings-btn" data-action="login">Login</button>
          <div class="meta" data-role="login-status" style="margin-top:6px"></div>
        `}
        <div class="settings-subhead">${t('Verwaltung')}</div>
        <button class="settings-btn secondary" data-action="server">Server</button>
        <button class="settings-btn secondary" data-action="profile" ${loggedIn ? '' : 'disabled'}>Profil</button>
        <button class="settings-btn secondary" data-action="filter" ${loggedIn ? '' : 'disabled'}>Inhaltsfilter</button>
      `)}

      ${this._fold('privacy', t('Privatsphäre'), `
        <div class="meta" style="display:flex;align-items:center;gap:4px">
          <span>Standort-Freigabe für neue Server</span>
          <span data-role="privacy-info"></span>
        </div>
        <select data-field="privacy-default" style="width:100%;margin-top:4px">
          ${privacy.LEVELS.map(l => `<option value="${l}" ${privacy.getDefault() === l ? 'selected' : ''}>${privacy.label(l)}</option>`).join('')}
        </select>
        <div class="meta" data-role="privacy-overrides" style="margin-top:6px"></div>
        <button class="settings-btn secondary" data-action="privacy-apply-all" style="margin-top:6px">Auf alle Server anwenden</button>
      `)}

      ${this._fold('display', t('Darstellung & Sprache'), `
        <div class="settings-subhead">${t('Farben')}</div>
        <div class="settings-choice" role="radiogroup" aria-label="${t('Farben')}">
          ${CHOICES.map(c => `<button type="button" role="radio" data-theme-choice="${c}" aria-checked="${themeChoice() === c}">${t(THEME_LABELS[c])}</button>`).join('')}
        </div>
        <div class="settings-subhead">${t('Sprache')}</div>
        <select data-field="sprache" class="settings-select">
          ${SPRACHEN.map(s => `<option value="${s.code}">${s.label}</option>`).join('')}
        </select>
        <div class="meta" style="margin-top:6px">
          ${t('Die Ansicht lädt dabei neu.')}
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:12px">
          <input type="checkbox" data-field="wand-audio" ${WandAudioFeedback.isEnabled() ? 'checked' : ''}>
          Audio-Hinweise (Name/Aktion vorlesen)
        </label>
      `)}

      ${this._fold('pocket', t('Hosentaschen-Modus'), `
        <label class="settings-row" style="cursor:pointer">
          <div class="label">
            <div>${t('Hosentaschen-Modus')}</div>
            <div class="meta">${t('Meldet Neues in der Nähe, auch bei gesperrtem Bildschirm. Es zählen Modus und Reichweite des Scanners.')}</div>
          </div>
          <input type="checkbox" data-field="pocket-on" ${this._pocket?.active ? 'checked' : ''}>
        </label>
        <label class="settings-row" style="cursor:pointer">
          <div class="label">
            <div>${t('Ansagen sprechen')}</div>
            <div class="meta">${t('Musik pausiert währenddessen. Aus: nur Vibration.')}</div>
          </div>
          <input type="checkbox" data-field="pocket-voice" ${PocketMode.voiceOn() ? 'checked' : ''}>
        </label>
      `)}

      ${this._fold('range', t('Sichtweite'), `
        <div class="meta" style="margin-bottom:10px">
          Begrenzt, was die 3D-/AR-Ansicht zeichnet. Kleinere Werte = flüssigeres Bild.
          Wirkt sofort, pro Gerät gespeichert.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px">
          <span style="white-space:nowrap;min-width:74px">Objekte</span>
          ${reichweite('objects')}
        </label>
        <div class="meta" style="margin-top:6px">
          Horizontale Entfernung zur Kamera. Ganz rechts = unbegrenzt (Vorgabe).
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap;min-width:74px">Kulisse</span>
          ${reichweite('scenery')}
        </label>
        <div class="meta" style="margin-top:6px">
          Gebäude, Straßen, Gewässer und Gleise.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap;min-width:74px">Gelände</span>
          ${reichweite('terrain')}
        </label>
        <div class="meta" style="margin-top:6px">
          Höhenrelief ringsum. Mindestens so groß wie die Kulisse.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap;min-width:74px">Animation</span>
          ${reichweite('anim')}
        </label>
        <div class="meta" style="margin-top:6px">
          Ab hier stehen Figuren still. Große Figuren werden entsprechend weiter
          animiert. Ganz rechts = unbegrenzt.
        </div>
      `)}

      ${this._fold('ar', t('AR-Ansicht'), `
        <label class="meta" style="display:flex;align-items:center;gap:10px">
          <span style="white-space:nowrap">Blickfeld (FOV)</span>
          <input type="range" data-field="ar-fov" min="0.5" max="2.0" step="0.02" value="${arFovFactor}" style="flex:1">
          <span class="meta" data-role="ar-fov-val" style="min-width:40px;text-align:right">${arFovFactor.toFixed(2)}×</span>
        </label>
        <div class="meta" style="margin-top:6px">
          Gleicht das Bodengitter an das Kamerabild an, falls es beim Neigen zu stark kippt.
          Hier justieren, oder unten den Live-Regler in der AR-Ansicht einschalten. Pro Gerät gespeichert.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:10px">
          <input type="checkbox" data-field="ar-fov-slider" ${arFovSlider ? 'checked' : ''}>
          FOV-Regler in der AR-Ansicht einblenden
        </label>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap">Nord-Offset (°)</span>
          <input type="number" data-field="ar-north" value="${arNorth}" step="1" style="width:80px">
          <button type="button" class="settings-btn-inline" data-action="ar-north-flip" style="width:auto;padding:2px 10px">↺ 180°</button>
        </label>
        <div class="meta" style="margin-top:6px">
          Falls Objekte im AR spiegelverkehrt liegen (Süd erscheint als Nord): auf 180 setzen (oder Button). Pro Gerät gespeichert.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:12px">
          <input type="checkbox" data-field="ar-abs-yaw" ${arAbsYaw ? 'checked' : ''}>
          AR-Blickrichtung am absoluten Kompass referenzieren
        </label>
        <div class="meta" style="margin-top:6px">
          Zieht die Blickrichtung langsam auf echtes Nord nach. Der Nord-Offset oben
          bleibt dann über Sitzungen hinweg gültig.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap">Karten-Kompass-Offset (°)</span>
          <input type="number" data-field="map-north" value="${mapNorth}" step="1" style="width:80px">
        </label>
        <div class="meta" style="margin-top:6px">
          Korrigiert den Blickrichtungs-Kegel auf der Karte. Wird getrennt vom
          AR-Offset eingestellt.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap">Augenhöhe (m)</span>
          <input type="number" data-field="ar-eye-height" value="${arEyeHeight}" step="0.05" min="0.5" max="2.5" style="width:80px">
        </label>
        <div class="meta" style="margin-top:6px">
          Reale Höhe der Gerätekamera über dem Boden. Bestimmt, auf welcher Höhe
          exakt platzierte Objekte im Bild erscheinen. Pro Gerät gespeichert.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:12px">
          <input type="checkbox" data-field="ar-compass" ${arCompass ? 'checked' : ''}>
          Kompass-Indikator im AR anzeigen
        </label>
        <div class="meta" style="margin-top:6px">
          Zeigt oben Heading + Kalibrier-Güte (Ampel). Grün+stabil, aber Welt verdreht → Nord-Offset;
          rot/zappelig → Kompass kalibrieren (Gerät in liegender 8 bewegen).
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:12px">
          <input type="checkbox" data-field="ar-aura" ${arAura ? 'checked' : ''}>
          Objekt-Aura anzeigen (Call-Out beim Anvisieren)
        </label>
        <div class="meta" style="margin-top:6px">
          Zielst du mit dem Reticle auf ein Objekt, erscheint eine schwebende Info-Karte
          (Typ, Name, Eigentümer …). Aktionen bleiben im Tap-Menü.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:8px">
          <span style="white-space:nowrap">Reichweite</span>
          <input type="range" data-field="ar-aura-range" min="10" max="500" step="10" value="${arAuraRange}" style="flex:1">
          <span class="meta" data-role="ar-aura-range-val" style="min-width:46px;text-align:right">${arAuraRange} m</span>
        </label>
        <div class="meta" style="margin-top:6px">
          Nur Objekte innerhalb dieser Distanz zeigen einen Call-Out — kleiner = weniger visuelles Rauschen.
        </div>
      `)}

      ${this._fold('tracking', t('Tracking'), `
        <div class="meta" style="margin-bottom:10px">
          ${t('Woran sich die AR-Ansicht ausrichtet: Kamera, Bewegungs-Tracking (SLAM) und Marker.')}
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px">
          <span style="white-space:nowrap">Kamera</span>
          <select data-field="ar-camera" class="settings-input" style="width:auto;margin:0;padding:6px 10px;max-width:60%">
            <option value="" ${arCameraId ? '' : 'selected'}>Automatisch (Hauptkamera)</option>
          </select>
        </label>
        <div class="meta" style="margin-top:6px">
          Welche Rückkamera die AR-Ansicht nutzt. Die Hauptkamera sieht Tags weiter als die Weitwinkel. Die Kalibrierung gilt je Kamera. Die Liste füllt sich, sobald die AR-Ansicht einmal lief.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <span style="white-space:nowrap">Tracking: SLAM</span>
          <select data-field="track-slam" class="settings-input" style="width:auto;margin:0;padding:6px 10px">
            <option value="off" ${trackSlam === 'off' ? 'selected' : ''}>Aus (nur Kompass)</option>
            <option value="rotation" ${trackSlam === 'rotation' ? 'selected' : ''}>Rotation (Anti-Schwimmen)</option>
            <option value="full" ${trackSlam === 'full' ? 'selected' : ''}>Voll (Rotation + Position)</option>
          </select>
        </label>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:8px">
          <span style="white-space:nowrap">Tracking: Marker</span>
          <select data-field="track-marker" class="settings-input" style="width:auto;margin:0;padding:6px 10px">
            <option value="0" ${trackMarker === '0' ? 'selected' : ''}>Aus</option>
            <option value="aruco" ${trackMarker === 'aruco' ? 'selected' : ''}>ArUco-Tags</option>
            <option value="1" ${trackMarker === '1' ? 'selected' : ''}>Bild-Marker + ArUco-Tags</option>
          </select>
        </label>
        <div class="meta" style="margin-top:6px">
          Wirkt sofort, auch in laufender AR-Ansicht. ArUco-Tags brauchen weder
          Tracking-Engine noch Bewegungssensoren; Bild-Marker laufen über die Engine.
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:10px;margin-top:8px">
          <span>Kamera-Kalibrierung</span>
          <span class="meta" data-field="aruco-fn" style="flex:1 1 100%;order:3">${arucoFn ? `Brennweite ${arucoFn.toFixed(3)} × Bildkante` : 'nicht kalibriert (Vorgabe 0,78)'}</span>
          <button type="button" class="settings-btn-inline" data-action="aruco-calibrate" style="width:auto;padding:2px 10px">Kalibrieren…</button>
        </label>
        <div class="meta" style="margin-top:6px">
          Für genaue Abstände zu ArUco-Tags. Das Tag-Blatt
          <a href="/poc/marker/print.html?ids=0-11&amp;mm=30" target="_blank" rel="noopener">IDs 0–11</a>
          drucken und in der AR-Ansicht schräg zeigen.
        </div>
      `)}

      ${erweitert ? this._renderGeraeteSektion() : ''}

      ${this._fold('system', t('System'), `
        <label class="meta" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" data-field="bg-service" ${MobileShell._bgServiceOn() ? 'checked' : ''}>
          App im Hintergrund ausführen (dauerhafte Benachrichtigung)
        </label>
        <div class="meta" style="margin-top:6px">
          Erzwingt den Hintergrunddienst, damit Stab-Verbindung, Sprachausgabe und
          Steuerung bei gesperrtem Bildschirm aktiv bleiben. Die Benachrichtigung
          zeigt den Verbindungszustand — auch ohne verbundenen Stab.
        </div>
        <div style="margin-top:12px"></div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" data-field="real-gps" ${this.gps && !this.gps.isDummyMode() ? 'checked' : ''}>
          Echtes GPS verwenden (sonst Dummy-Position)
        </label>
        <div style="margin-top:12px"></div>
        <label class="settings-row" style="cursor:pointer">
          <div class="label">
            <div>${t('Erweiterte Funktionen')}</div>
            <div class="meta">${t('Zauberstab, UWB-Ortung und Debug-Anzeigen einblenden')}</div>
          </div>
          <input type="checkbox" data-action="advanced-toggle" ${erweitert ? 'checked' : ''}>
        </label>
      `)}

      ${erweitert ? this._renderDebugSektion() : ''}

      ${this._fold('help', t('Hilfe'), `
        <a class="settings-btn secondary" href="/manual/" target="_blank" rel="noopener"
           style="display:block;text-align:center;text-decoration:none">${t('Handbuch öffnen')}</a>
        <div class="meta" style="margin-top:6px">${t('Anleitung für Benutzung, Betrieb und Entwicklung — liegt auf diesem Server.')}</div>
      `)}
    `

    for (const head of root.querySelectorAll('.settings-fold-head')) {
      const id = head.closest('.settings-fold').dataset.section
      head.addEventListener('click', () => this._showSection(this._openId === id ? null : id))
    }
    for (const b of root.querySelectorAll('[data-theme-choice]')) {
      b.addEventListener('click', () => {
        setThemeChoice(b.dataset.themeChoice)
        for (const o of root.querySelectorAll('[data-theme-choice]')) o.setAttribute('aria-checked', String(o === b))
      })
    }

    this._tuckExplanations(root)
    this._wireSettingsEvents(root)
    this._updateDebugInfo()
  }

  // ── Geräte-Einstellungs-Modals (Bottom-Sheet) ─────────────────────────
  // Kapselt die geräte-spezifischen Einstellungen/Aktionen hinter einem Fenster,
  // damit die Einstellungs-Seite schlank bleibt. Verbinden bleibt in den Settings.

  _injectModalStyles() {
    if (document.getElementById('deviceModalStyles')) return
    const s = document.createElement('style')
    s.id = 'deviceModalStyles'
    s.textContent = `
      .device-modal-overlay { position:fixed; inset:0; z-index:2000; --ui-accent:var(--ui-tech);
        background:var(--ui-scrim); display:flex; align-items:flex-end; justify-content:center; }
      .device-modal { width:100%; max-width:560px; max-height:88vh; display:flex; flex-direction:column;
        box-shadow:0 -8px 40px var(--ui-shadow); }
      .device-modal-body { padding:4px 2px; overflow-y:auto; }`
    document.head.appendChild(s)
  }

  _openDeviceModal(title, contentHtml, wireFn) {
    this._injectModalStyles()
    document.getElementById('deviceModal')?.remove()
    const overlay = document.createElement('div')
    overlay.id = 'deviceModal'
    overlay.className = 'device-modal-overlay'
    overlay.innerHTML = `
      <div class="device-modal ui-sheet" role="dialog" aria-modal="true">
        <header class="ui-head">
          <h3>${escapeHtml(title)}</h3>
          <button class="device-modal-close" aria-label="${t('Schließen')}">✕</button>
        </header>
        <div class="device-modal-body">${contentHtml}</div>
      </div>`
    const close = () => { this._deviceModalOpen = null; overlay.remove() }
    overlay.querySelector('.device-modal-close').addEventListener('click', close)
    klickDaneben(overlay, close)
    document.body.appendChild(overlay)
    try { wireFn?.(overlay) } catch (e) { console.warn('[mobile] modal wire', e) }
    return overlay
  }

  _openWandModal() { this._deviceModalOpen = 'wand'; this._openDeviceModal('Zauberstab', this._wandSettingsHtml(), r => this._wireWandModal(r)) }
  _openUwbModal()  { this._deviceModalOpen = 'uwb';  this._openDeviceModal('UWB',        this._uwbSettingsHtml(),  r => this._wireUwbModal(r)) }
  _openAimModal()  { this._deviceModalOpen = 'aim';  this._openDeviceModal('Zeigen unterwegs', this._aimSettingsHtml(), r => this._wireAimModal(r)) }

  // ── Zeigen unterwegs ───────────────────────────────────────────────────
  // Pointing device, input devices, calibration, watches, key mapping, the
  // screen-off measurement. Logic: client/core/aim/, docs/geraete-anbindung.md.

  _aimStatusText() {
    const s = this._aim?.manager?.snapshot?.()
    if (!s?.enabled) return 'aus'
    const dev = (id) => s.devices.find(d => d.id === id)
    const p = dev(s.activePointingId || s.pointingId)
    const inputs = s.inputIds.filter(id => dev(id)).length
    return `an · zeigt: ${p?.label || s.pointingId}${s.fallbackFrom ? ' (Ersatz)' : ''} · ${inputs} Eingabegerät${inputs === 1 ? '' : 'e'}`
  }

  _aimSettingsHtml() {
    const m = this._aim.manager
    const s = m.snapshot()
    const esc = escapeHtml
    const pointing = s.devices.filter(d => d.caps?.pointing)
    const inputs = s.devices.filter(d => d.caps?.input)
    const cal = (id) => {
      const c = s.calibration[id]
      if (!c) return ''
      const min = Math.round((Date.now() - c.at) / 60000)
      return ` · kalibriert vor ${min} min (${c.offsetDeg >= 0 ? '+' : ''}${Math.round(c.offsetDeg)}°)`
    }
    const state = (d) => d.connected ? '' : ' — nicht verbunden'
    const relNote = (d) => d.caps?.pointing === 'relative' ? ' · ohne Kompass, braucht Kalibrierung' : ''
    const here = this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null
    const landmarks = here ? (this.ajna.getObjects?.() || [])
      .filter(o => o?.name && Number.isFinite(o.lat) && ['poi', 'npc'].includes(String(o.type || '').toLowerCase()))
      .map(o => ({ o, d: Math.hypot((o.lat - here.lat) * 111320, (o.lon - here.lon) * 111320 * Math.cos(here.lat * Math.PI / 180)) }))
      .filter(x => x.d >= 30 && x.d <= 3000).sort((a, b) => a.d - b.d).slice(0, 12) : []
    const mapDev = this._aimMapDevice && inputs.some(d => d.id === this._aimMapDevice) ? this._aimMapDevice : inputs[0]?.id
    const mapping = mapDev ? m.mappingFor(mapDev) : {}
    const codesFor = (action) => Object.entries(mapping).filter(([, a]) => a === action).map(([c]) => c.replace(':long', ' (lang)'))
    return `
      <section class="settings-section">
        <label class="meta" style="display:flex;gap:10px;align-items:center">
          <input type="checkbox" data-field="aim-enabled" ${s.enabled ? 'checked' : ''}> Zeigen unterwegs einschalten
        </label>
        <div class="meta" style="margin-top:6px">Peilen, Ziel ansagen, wählen und benutzen — mit Fernbedienung, Uhr oder Zauberstab, auch bei ausgeschaltetem Bildschirm.</div>
      </section>
      <section class="settings-section">
        <h3>Zeigegerät</h3>
        ${pointing.map(d => `<label class="meta" style="display:flex;gap:10px;align-items:center;margin:4px 0">
          <input type="radio" name="aim-pointing" value="${esc(d.id)}" ${s.pointingId === d.id ? 'checked' : ''}>
          <span>${esc(d.label)}${esc(state(d))}${esc(relNote(d))}${esc(cal(d.id))}</span></label>`).join('')}
        ${s.fallbackFrom ? `<div class="meta" style="color:var(--ui-warn)">Gewähltes Gerät nicht erreichbar — das Telefon zeigt solange.</div>` : ''}
        <label class="meta" style="display:flex;gap:10px;align-items:center;margin-top:8px">
          <input type="checkbox" data-field="aim-raise" ${s.raiseToAim ? 'checked' : ''}> Arm heben zum Peilen, senken zum Wählen
        </label>
      </section>
      <section class="settings-section">
        <h3>Kalibrieren</h3>
        <div class="meta">Mit dem Zeigegerät auf das Ziel zeigen, still halten, dann tippen.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
          <button class="settings-btn-inline" data-action="aim-cal" data-kind="shadow">Eigener Schatten</button>
          <button class="settings-btn-inline" data-action="aim-cal" data-kind="sun">Sonne</button>
        </div>
        ${landmarks.length ? `<label class="meta" style="display:block;margin-top:8px">Bekannter Ort
          <select class="settings-input" data-field="aim-landmark" style="margin-top:4px">
            ${landmarks.map(({ o, d }) => `<option value="${esc(o.id)}">${esc(o.name)} (${Math.round(d)} m)</option>`).join('')}
          </select></label>
          <button class="settings-btn-inline" data-action="aim-cal" data-kind="landmark" style="margin-top:6px">Auf diesen Ort kalibrieren</button>` : ''}
      </section>
      <section class="settings-section">
        <h3>Eingabegeräte</h3>
        ${inputs.map(d => `<label class="meta" style="display:flex;gap:10px;align-items:center;margin:4px 0">
          <input type="checkbox" data-field="aim-input" value="${esc(d.id)}" ${s.inputIds.includes(d.id) ? 'checked' : ''}>
          <span>${esc(d.label)}${esc(state(d))}</span></label>`).join('')}
        <div class="meta" style="margin-top:6px">Die Fernbedienung mit „auch bei Bildschirm aus" fängt die Eingaben externer Geräte ab — eine Tastatur tippt dann nicht mehr in Textfelder.</div>
      </section>
      <section class="settings-section">
        <h3>Uhren</h3>
        ${this._aim.watches().map(n => `<div class="settings-row"><div class="label"><div>${esc(n)}</div>
          <div class="meta">${s.devices.find(d => d.id === 'nus:' + n)?.connected ? 'verbunden' : 'verbinde …'}</div></div>
          <button class="settings-btn-inline" data-action="aim-watch-remove" data-name="${esc(n)}">Entfernen</button></div>`).join('') || '<div class="meta">Keine Uhr hinzugefügt.</div>'}
        <div style="display:flex;gap:8px;margin-top:8px">
          <input class="settings-input" data-field="aim-watch-name" placeholder="Name der Uhr, z. B. AjnaWatch-1A2B" style="flex:1;margin:0">
          <button class="settings-btn-inline" data-action="aim-watch-add">Hinzufügen</button>
        </div>
        <div class="meta" style="margin-top:4px">Den Namen zeigt die Ajna-App auf der Uhr an.</div>
      </section>
      ${mapDev ? `<section class="settings-section">
        <h3>Belegung</h3>
        <select class="settings-input" data-field="aim-map-device">
          ${inputs.map(d => `<option value="${esc(d.id)}" ${d.id === mapDev ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}
        </select>
        ${ACTIONS.map(a => `<div class="settings-row" style="margin-top:4px"><div class="label"><div>${esc(t(ACTION_LABELS[a]))}</div>
          <div class="meta">${esc(codesFor(a).join(', ') || '—')}</div></div>
          <button class="settings-btn-inline" data-action="aim-learn" data-act="${a}">Taste zuweisen</button></div>`).join('')}
        <div class="meta" data-role="aim-learn-hint" style="margin-top:6px"></div>
        <button class="settings-btn secondary" data-action="aim-map-reset" style="margin-top:8px">Belegung zurücksetzen</button>
      </section>` : ''}
      <section class="settings-section">
        <h3>Prüfen</h3>
        <div class="meta">Misst eine Minute lang, ob die App mit ausgeschaltetem Bildschirm schnell genug reagiert. Starten, Bildschirm ausschalten, nach einer Minute wieder an.</div>
        <button class="settings-btn secondary" data-action="aim-probe" style="margin-top:8px">Bildschirm-aus-Messung starten</button>
        <div class="meta" data-role="aim-probe-result" style="margin-top:6px">${esc(this._aimProbeResult || '')}</div>
      </section>`
  }

  _wireAimModal(root) {
    const m = this._aim.manager
    const q = (sel) => root.querySelector(sel)
    q('[data-field="aim-enabled"]')?.addEventListener('change', (e) => m.setEnabled(e.target.checked))
    q('[data-field="aim-raise"]')?.addEventListener('change', (e) => m.setRaiseToAim(e.target.checked))
    root.querySelectorAll('input[name="aim-pointing"]').forEach(el => el.addEventListener('change', () => m.setPointing(el.value)))
    root.querySelectorAll('[data-field="aim-input"]').forEach(el => el.addEventListener('change', () => m.setInput(el.value, el.checked)))
    root.querySelectorAll('[data-action="aim-cal"]').forEach(btn => btn.addEventListener('click', async () => {
      const kind = btn.dataset.kind
      let landmark = null
      if (kind === 'landmark') {
        const o = this.ajna.getObjectById?.(q('[data-field="aim-landmark"]')?.value)
        if (o) landmark = { lat: o.lat, lon: o.lon, name: o.name }
      }
      if (!m.config.enabled) m.setEnabled(true)
      btn.disabled = true
      try { await m.calibrate(kind, landmark) } finally { btn.disabled = false }
    }))
    q('[data-action="aim-watch-add"]')?.addEventListener('click', async () => {
      await this._aim.addWatch(q('[data-field="aim-watch-name"]')?.value)
      this._openAimModal()
    })
    root.querySelectorAll('[data-action="aim-watch-remove"]').forEach(btn => btn.addEventListener('click', async () => {
      await this._aim.removeWatch(btn.dataset.name)
      this._openAimModal()
    }))
    q('[data-field="aim-map-device"]')?.addEventListener('change', (e) => { this._aimMapDevice = e.target.value; this._openAimModal() })
    root.querySelectorAll('[data-action="aim-learn"]').forEach(btn => btn.addEventListener('click', async () => {
      const dev = q('[data-field="aim-map-device"]')?.value
      const hint = q('[data-role="aim-learn-hint"]')
      if (!dev) return
      this._aimLearning = true
      if (hint) hint.textContent = `Jetzt die Taste für „${t(ACTION_LABELS[btn.dataset.act])}" drücken (10 s) …`
      try {
        const raw = await m.learn(dev)
        if (raw?.code) m.setMapping(dev, raw.long ? `${raw.code}:long` : raw.code, btn.dataset.act)
      } finally {
        this._aimLearning = false
        this._openAimModal()
      }
    }))
    q('[data-action="aim-map-reset"]')?.addEventListener('click', () => {
      const dev = q('[data-field="aim-map-device"]')?.value
      if (dev) { m.resetMapping(dev); this._openAimModal() }
    })
    q('[data-action="aim-probe"]')?.addEventListener('click', async (e) => {
      const plugin = this._aim.plugin()
      const show = (text) => { const el = document.querySelector('[data-role="aim-probe-result"]'); if (el) el.textContent = text }
      if (!plugin) { show('Nur in der App möglich.'); return }
      e.target.disabled = true
      show('Läuft — jetzt den Bildschirm ausschalten, in einer Minute wieder an.')
      try {
        const res = await runProbe(plugin, { hz: 20, seconds: 60 })
        this._aimProbeResult = describeProbe(res)
        try { messageLog.push(this._aimProbeResult, 'system') } catch {}
        console.log('[aim] probe', JSON.stringify(res))
      } catch (err) {
        this._aimProbeResult = 'Messung fehlgeschlagen: ' + (err?.message || err)
      }
      show(this._aimProbeResult)
      e.target.disabled = false
    })
  }

  // Bei Geräte-Statuswechsel (verbunden/getrennt) das offene Gerätefenster mit
  // frischem Zustand neu aufbauen, damit verbindungsabhängige Steuerungen
  // korrekt aktiviert/deaktiviert sind.
  _refreshDeviceModal() {
    if (!document.getElementById('deviceModal')) return
    if (this._deviceModalOpen === 'wand') this._openWandModal()
    else if (this._deviceModalOpen === 'uwb') this._openUwbModal()
  }

  _wandSettingsHtml() {
    return `
      <section class="settings-section">
        <div class="meta" style="margin-bottom:10px">${this.wandConnected ? 'verbunden' : 'nicht verbunden — verbindungsabhängige Aktionen sind deaktiviert'}</div>
        <label class="meta" style="display:block">Zeige-Modus
          <select class="settings-input" data-field="pointing-mode" style="margin-top:4px" ${this.wandConnected ? '' : 'disabled'}>
            <option value="auto">Automatisch</option>
            <option value="pointer">Zeigestock</option>
            <option value="walkingstick">Wanderstab</option>
            <option value="disabled">Deaktiviert (Stromsparen)</option>
          </select>
        </label>
        <button class="settings-btn secondary" data-action="wand-calibrate" style="margin-top:8px" ${this.wandConnected ? '' : 'disabled'}>
          Stab kalibrieren (senkrecht halten)
        </button>
        <label class="meta" style="display:block;margin-top:10px">Licht-Effekt (läuft bis „Aus")
          <select class="settings-input" data-field="wand-effect" style="margin-top:4px" ${this.wandConnected ? '' : 'disabled'}>
            <option value="0">Aus</option>
            <option value="1">Rune</option>
            <option value="2">Taschenlampe (Stroboskop)</option>
            <option value="3">Strip: Grün</option>
            <option value="4">Strip: Blau</option>
            <option value="5">Strip: Regenbogen</option>
            <option value="6">Strip: Sparkle</option>
            <option value="7">Strip: Comet</option>
            <option value="8">Strip: Pulsieren</option>
            <option value="10">Stroboskop (alle LEDs, grell)</option>
            <option value="11">Scheinwerfer (alle LEDs, konstant)</option>
          </select>
        </label>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:10px">
          <input type="checkbox" data-field="wand-audio-debug" ${WandAudioFeedback.isDebugEnabled() ? 'checked' : ''}>
          Debug-Ansagen (Zustände &amp; Events vorlesen)
        </label>
        <label class="meta" style="display:block;margin-top:8px">Nord-Ausrichtung (°)
          <input class="settings-input" data-field="wand-align" type="number" step="1"
                 value="${parseFloat(localStorage.getItem(ALIGN_KEY) || '0')}" style="margin-top:4px">
          <span class="meta">Feinkorrektur zusätzlich zur Auto-Deklination</span>
        </label>
        <div class="meta" data-role="wand-orientation" style="margin-top:8px">
          ${this.wandConnected ? t('Orientierung: —') : t('Orientierung: (Stab nicht verbunden)')}
        </div>
      </section>`
  }

  _uwbSettingsHtml() {
    const showAnchors = (() => { try { return localStorage.getItem('ajna.debug.show_uwb_anchors') === '1' } catch { return false } })()
    const autoConnect = UwbManager.autoConnectEnabled()
    const devices = this.uwb?.rememberedDevices?.() || []
    const devHtml = devices.length
      ? devices.map(d => `
          <div style="display:flex;align-items:center;gap:8px;margin-top:4px">
            <span class="meta" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              ${escapeHtml(d.name || d.role)} <span style="opacity:.55">· ${escapeHtml(d.address || '?')}</span>
            </span>
            <button class="settings-btn-inline" data-action="uwb-forget" data-role="${escapeHtml(d.role)}" style="width:auto;padding:2px 8px">vergessen</button>
          </div>`).join('')
      : '<div class="meta" style="opacity:.6;margin-top:4px">Noch kein Gerät gemerkt – einmal „UWB verbinden".</div>'
    return `
      <section class="settings-section">
        <div class="meta" style="margin-bottom:10px">${this.uwbConnected ? 'verbunden' : 'nicht verbunden'}</div>
        <label class="meta" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" data-field="uwb-autoconnect" ${autoConnect ? 'checked' : ''}>
          Bekanntes Gerät automatisch verbinden, sobald es in Reichweite ist
        </label>
        <div class="meta" style="margin-top:8px;font-weight:600">Bekannte Geräte</div>
        ${devHtml}
        <hr style="border:none;border-top:1px solid rgba(128,128,128,.25);margin:12px 0">
        <label class="meta" style="display:block">UWB-Modell
          <select class="settings-input" data-field="uwb-model" style="margin-top:4px">
            <option value="onboard">A – Onboard-Engine</option>
            <option value="ranging">B – Eigene Multilateration</option>
          </select>
        </label>
        <label class="meta" style="display:block;margin-top:10px">UWB-Netz
          <select class="settings-input" data-field="uwb-network" style="margin-top:4px">
            <option value="">Alle Anker</option>
          </select>
        </label>
        <div class="meta" data-role="uwb-network-pan" style="margin-top:4px"></div>
        <div style="display:flex;gap:6px;align-items:center;margin-top:6px">
          <input class="settings-input" data-field="uwb-anchor-node" type="text" inputmode="numeric" placeholder="Node-ID" style="width:96px">
          <button class="settings-btn secondary" data-action="uwb-anchor-add" style="flex:1">Anker hier anlegen</button>
        </div>
        <label class="meta" style="display:flex;align-items:center;gap:8px;margin-top:8px">
          <input type="checkbox" data-field="uwb-anchors-show" ${showAnchors ? 'checked' : ''}>
          Anker anzeigen (3D-Marker mit Höhe + Karte, Debug)
        </label>
        <button class="settings-btn secondary" data-action="uwb-net-share" style="width:100%;margin-top:6px">Netz teilen (Rechte)</button>
        <details style="margin-top:8px">
          <summary class="meta">Neues UWB-Netz veröffentlichen</summary>
          <input class="settings-input" data-field="uwb-net-name" placeholder="${t('Name (z. B. Wohnzimmer)')}" style="margin-top:6px">
          <input class="settings-input" data-field="uwb-net-pan" placeholder="${t('PANS-Netz-ID (aus DRTLS, z. B. 0x89AB)')}" style="margin-top:6px">
          <button class="settings-btn secondary" data-action="uwb-net-create" style="margin-top:6px;width:100%">Netz anlegen &amp; teilen</button>
        </details>
        <div class="meta" data-role="uwb-net-status" style="margin-top:6px"></div>
      </section>`
  }

  // Verbindungsabhängige Stab-Aktionen im Modal verdrahten.
  _wireWandModal(root) {
    const modeSel = root.querySelector('[data-field="pointing-mode"]')
    if (modeSel) {
      if (this.wand?.pointingMode) modeSel.value = this.wand.pointingMode
      modeSel.addEventListener('change', () => this.wand?.setPointingMode(modeSel.value))
    }
    const effSel = root.querySelector('[data-field="wand-effect"]')
    effSel?.addEventListener('change', () => {
      const id = parseInt(effSel.value, 10)
      if (Number.isFinite(id)) this.wand?.sendCommand({ cmd: 'light', id })
    })
    root.querySelector('[data-action="wand-calibrate"]')?.addEventListener('click', () => {
      this.wand?.calibrate('staff')
      const el = root.querySelector('[data-role="wand-orientation"]')
      if (el) el.textContent = t('Kalibriere … Stab senkrecht halten')
    })
    const audioDebugToggle = root.querySelector('[data-field="wand-audio-debug"]')
    audioDebugToggle?.addEventListener('change', () => {
      const on = audioDebugToggle.checked
      WandAudioFeedback.setDebugEnabled(on)
      const statusEl = root.querySelector('[data-role="wand-orientation"]')
      if (!on) return
      if (!WandAudioFeedback.ttsAvailable()) {
        console.warn('[mobile] Web Speech TTS not available in this WebView')
        if (statusEl) statusEl.textContent = t('Sprachausgabe steht in dieser Ansicht nicht zur Verfügung.')
        return
      }
      this.wandAudio?.speak(t('Audio-Diagnose eingeschaltet'))
      if (statusEl) statusEl.textContent = 'Audio-Test gesendet — hörst du „Audio-Debugging aktiviert"?'
    })
    const alignInput = root.querySelector('[data-field="wand-align"]')
    alignInput?.addEventListener('change', () => {
      const v = parseFloat(alignInput.value)
      if (!Number.isFinite(v)) return
      this.wand?.setAlignmentDeg(v)
      try { localStorage.setItem(ALIGN_KEY, String(v)) } catch {}
    })
  }

  // UWB-Konfiguration/Aktionen im Modal verdrahten.
  _wireUwbModal(root) {
    // Auto-Reconnect an/aus (Default an) + gemerkte Geräte vergessen.
    const autoToggle = root.querySelector('[data-field="uwb-autoconnect"]')
    autoToggle?.addEventListener('change', () => UwbManager.setAutoConnect(autoToggle.checked))
    root.querySelectorAll('[data-action="uwb-forget"]').forEach(btn =>
      btn.addEventListener('click', () => {
        this.uwb?.forgetDevice(btn.dataset.role || 'viewer')
        this._refreshDeviceModal()
      }))

    const uwbModelSel = root.querySelector('[data-field="uwb-model"]')
    if (uwbModelSel) {
      uwbModelSel.value = this.uwb?.model || (localStorage.getItem('ajna_uwb_model') === 'ranging' ? 'ranging' : 'onboard')
      uwbModelSel.addEventListener('change', () => {
        const m = uwbModelSel.value
        try { localStorage.setItem('ajna_uwb_model', m) } catch {}
        this.uwb?.setMode(m)
      })
    }
    this._wireUwbNetwork(root)
  }

  _wireSettingsEvents(root) {
    const action = sel => root.querySelector(`[data-action="${sel}"]`)

    action('debug-log-clear')?.addEventListener('click', () => messageLog.clear())

    // Erweiterte Funktionen ein- und ausblenden. Neu rendern, nicht nur die
    // Abschnitte zeigen: Beim Einschalten müssen auch deren Ereignis-Draht und
    // Statuszeilen entstehen, und die hängen an diesem Durchlauf.
    action('advanced-toggle')?.addEventListener('change', (e) => {
      setAdvanced(e.target.checked)
      this._renderSettings()
    })

    action('login')?.addEventListener('click', async () => {
      const email = root.querySelector('[data-field="email"]')?.value?.trim() || ''
      const pwd = root.querySelector('[data-field="password"]')?.value || ''
      const status = root.querySelector('[data-role="login-status"]')
      if (!email || !pwd) {
        if (status) status.textContent = t('E-Mail und Passwort erforderlich')
        return
      }
      if (status) status.textContent = t('Anmeldung läuft …')
      try {
        await this.ajna.login(email, pwd)
        // _renderSettings wird ueber onAuthChanged neu gerendert.
      } catch (err) {
        // Der Server schickt bei einer Sperre `auth_locked` — dann steht hier
        // ein Satz statt „Failed to authenticate".
        if (status) status.textContent = serverFehler(err, 'Anmeldung fehlgeschlagen')
      }
    })

    action('logout')?.addEventListener('click', () => {
      try { this.ajna.logout() } catch {}
    })

    const openDialog = (key) => {
      const ui = this.getUI?.() || {}
      const dlg = ui[key]
      if (!dlg?.open) {
        console.warn(`[mobile] Dialog "${key}" nicht verfuegbar`)
        return
      }
      dlg.open()
    }
    action('server') ?.addEventListener('click', () => openDialog('serverDialog'))
    action('profile')?.addEventListener('click', () => openDialog('profileDialog'))
    action('filter') ?.addEventListener('click', () => openDialog('filterDialog'))

    action('wand')?.addEventListener('click', () => this._toggleWand(root))
    action('uwb')?.addEventListener('click', () => this._toggleUwb(root))
    // Geräte-Funktionen: der Hub und die Zeige-Sitzung hören auf das Ereignis.
    root.querySelector('[data-field="devices-enabled"]')?.addEventListener('change', (e) => {
      setDevicesEnabled(e.target.checked)
      this._renderSettings()
    })
    action('wand-settings')?.addEventListener('click', () => this._openWandModal())
    action('uwb-settings')?.addEventListener('click', () => this._openUwbModal())
    action('aim-settings')?.addEventListener('click', () => this._openAimModal())

    const audioToggle = root.querySelector('[data-field="wand-audio"]')
    audioToggle?.addEventListener('change', () => WandAudioFeedback.setEnabled(audioToggle.checked))

    // Sprache der Oberfläche. Neu gezeichnet wird über das Ereignis
    // "ajna:sprache" — die Panels hängen sich selbst daran, statt dass die
    // Shell jedes einzelne kennen muss.
    const sprachWahl = root.querySelector('[data-field="sprache"]')
    if (sprachWahl) {
      sprachWahl.value = sprache()
      sprachWahl.addEventListener('change', async () => {
        await setzeSprache(sprachWahl.value)
        // Neu laden statt neu zeichnen. Die Oberfläche wird an vielen Stellen
        // EINMAL beim Start gebaut — Dialoge, Menüs, Beschriftungen in der
        // 3D-Szene. Sie alle nachträglich einzusammeln wäre eine Liste, die
        // beim nächsten neuen Fenster wieder unvollständig ist. Ein Neuladen
        // ist an dieser Stelle ehrlicher: einmal, sichtbar, vollständig.
        location.reload()
      })
    }

    // AR-FOV-Kalibrierung: live über den AR-Client anwenden (falls initialisiert),
    // sonst nur persistieren, damit es beim nächsten AR-Start greift.
    const fovSlider = root.querySelector('[data-field="ar-fov"]')
    const fovVal = root.querySelector('[data-role="ar-fov-val"]')
    fovSlider?.addEventListener('input', () => {
      const f = parseFloat(fovSlider.value)
      if (!Number.isFinite(f)) return
      if (fovVal) fovVal.textContent = f.toFixed(2) + '×'
      if (window.arFovCalibration?.setFactor) window.arFovCalibration.setFactor(f)
      else { try { localStorage.setItem('ajna.ar.fov_factor', String(f)) } catch {} }
    })

    // Live-FOV-Regler in AR ein-/ausblenden (Default aus → saubere AR-Ansicht).
    const fovSliderToggle = root.querySelector('[data-field="ar-fov-slider"]')
    fovSliderToggle?.addEventListener('change', () => {
      const on = fovSliderToggle.checked
      try { localStorage.setItem('ajna.ar.fov_slider', on ? '1' : '0') } catch {}
      if (window.arFovCalibration?.setSliderVisible) window.arFovCalibration.setSliderVisible(on)
      else window.dispatchEvent(new CustomEvent('ajna:ar-fov-slider', { detail: on }))
    })

    // Kompass-Kalibrier-/Drift-Indikator in AR ein-/ausblenden (Default an).
    const compassToggle = root.querySelector('[data-field="ar-compass"]')
    compassToggle?.addEventListener('change', () => {
      const on = compassToggle.checked
      try { localStorage.setItem('ajna.ar.compass_indicator', on ? '1' : '0') } catch {}
      if (window.arCompass?.setVisible) window.arCompass.setVisible(on)
      else window.dispatchEvent(new CustomEvent('ajna:ar-compass', { detail: on }))
    })

    // Objekt-Aura (Call-Out) in AR ein-/ausblenden (Default an).
    const auraToggle = root.querySelector('[data-field="ar-aura"]')
    auraToggle?.addEventListener('change', () => {
      const on = auraToggle.checked
      try { localStorage.setItem('ajna.ar.aura', on ? '1' : '0') } catch {}
      if (window.arAura?.setVisible) window.arAura.setVisible(on)
      else window.dispatchEvent(new CustomEvent('ajna:ar-aura', { detail: on }))
    })

    // Callout-Reichweite (Meter) — steuert das visuelle Rauschen der Umgebung.
    const auraRange = root.querySelector('[data-field="ar-aura-range"]')
    const auraRangeVal = root.querySelector('[data-role="ar-aura-range-val"]')
    auraRange?.addEventListener('input', () => {
      const v = parseInt(auraRange.value, 10)
      if (!Number.isFinite(v)) return
      if (auraRangeVal) auraRangeVal.textContent = v + ' m'
      try { localStorage.setItem('ajna.ar.aura_range', String(v)) } catch {}
      window.dispatchEvent(new CustomEvent('ajna:ar-aura-range', { detail: v }))
    })

    // Sichtweiten (Objekte / Kulisse / Gelände) — siehe renderRange.js.
    const rangeEls = {}
    for (const name of Object.keys(RANGE_DEFS)) {
      rangeEls[name] = {
        el: root.querySelector(`[data-field="range-${name}"]`),
        val: root.querySelector(`[data-role="range-${name}-val"]`),
      }
    }
    const setRange = (name, value) => {
      const r = rangeEls[name]
      if (!r?.el) return
      r.el.value = sliderFromValue(name, value)
      if (r.val) r.val.textContent = formatRange(value)
      writeRange(name, value)
    }
    // Ein Kulissen-/Relief-Neubau kostet ~¼ s. Beim Ziehen darf das nicht pro
    // Rasterschritt losgetreten werden: Anzeige sofort, Wirkung nach der Pause.
    let rangeTimer = null
    const rangeAnwenden = () => {
      clearTimeout(rangeTimer)
      rangeTimer = setTimeout(() => window.dispatchEvent(new CustomEvent(RANGE_EVENT)), 350)
    }
    for (const name of Object.keys(RANGE_DEFS)) {
      rangeEls[name].el?.addEventListener('input', () => {
        const v = valueFromSlider(name, rangeEls[name].el.value)
        if (Number.isNaN(v)) return
        setRange(name, v)
        // Die Kulisse legt sich auf den Höhen-Cache des Reliefs — reicht sie
        // weiter, lägen die äußeren Gebäude flach. Die Kopplung wird hier
        // SICHTBAR nachgeführt, statt sie still im Hintergrund zu korrigieren.
        if (name === 'scenery' && Number.isFinite(v) && v > readRange('terrain')) setRange('terrain', v)
        if (name === 'terrain' && v < readRange('scenery')) setRange('scenery', v)
        rangeAnwenden()
      })
    }

    // AR-Nord-Offset: korrigiert einen Kompass↔Daten-Heading-Versatz (z. B. 180°).
    const northInput = root.querySelector('[data-field="ar-north"]')
    const applyNorth = (deg) => {
      const d = ((Math.round(Number(deg) || 0) % 360) + 360) % 360
      if (northInput) northInput.value = d
      try { localStorage.setItem('ajna.ar.north_offset', String(d)) } catch {}
      window.dispatchEvent(new CustomEvent('ajna:ar-north', { detail: d }))
    }
    northInput?.addEventListener('change', () => applyNorth(northInput.value))
    root.querySelector('[data-action="ar-north-flip"]')?.addEventListener('click', () => applyNorth((parseFloat(northInput?.value) || 0) + 180))

    // UWB-Tag-Name: gezielt DAS eigene Modul verbinden (mehrere Nutzer/Anker
    // mit BLE im Umfeld → Präfix „DW" allein ist nicht eindeutig). Eingabe wird
    // normalisiert („1924"/„0x1924" → „DW1924"); Änderung verwirft das gemerkte
    // Gerät, sonst reconnectet der Button stur zur alten Adresse.
    const uwbTagInput = root.querySelector('[data-field="uwb-tag-name"]')
    uwbTagInput?.addEventListener('change', () => {
      let v = (uwbTagInput.value || '').trim()
      if (/^0x[0-9a-f]{1,4}$/i.test(v)) v = v.slice(2)
      if (/^[0-9a-f]{4}$/i.test(v)) v = 'DW' + v.toUpperCase()
      if (/^dw/i.test(v)) v = 'DW' + v.slice(2).toUpperCase()
      uwbTagInput.value = v
      try {
        localStorage.setItem('ajna.uwb.tag_name', v)
        // Gemerktes viewer-Gerät verwerfen, wenn es nicht zum neuen Namen passt.
        const devs = JSON.parse(localStorage.getItem('ajna.uwb.devices') || '{}')
        if (devs.viewer && v && !(devs.viewer.name || '').toUpperCase().startsWith(v.toUpperCase())) {
          delete devs.viewer
          localStorage.setItem('ajna.uwb.devices', JSON.stringify(devs))
        }
      } catch {}
    })

    // Kamera-Auswahl: Wahl speichern, laufende AR-Ansicht wechselt sofort. Die
    // Liste füllt _refreshCameraList — hier und bei jedem Öffnen der
    // Einstellungen, denn beim Start kennt der Browser die Kameras noch nicht
    // (ein namenloser Eintrag ohne ID, bis einmal eine Kamera lief). Ein
    // dynamischer import() lief im Mobil-Bündel nie durch (Gerät, 09.12.2026).
    const camSel = root.querySelector('[data-field="ar-camera"]')
    if (camSel) {
      this._refreshCameraList()
      camSel.addEventListener('change', () => {
        try { camSel.value ? localStorage.setItem('ajna.ar.camera_id', camSel.value) : localStorage.removeItem('ajna.ar.camera_id') } catch {}
        window.dispatchEvent(new CustomEvent('ajna:ar-camera', { detail: camSel.value || null }))
      })
    }

    // Tracking-Modi (SLAM/Marker) — persistieren + live an die AR-Ansicht.
    const trackSlamSel = root.querySelector('[data-field="track-slam"]')
    const trackMarkerSel = root.querySelector('[data-field="track-marker"]')
    const emitTracking = () => {
      const slam = trackSlamSel?.value || 'off'
      const marker = trackMarkerSel?.value || '0'   // '0' | 'aruco' | '1'
      try {
        localStorage.setItem('ajna.track.slam', slam)
        localStorage.setItem('ajna.track.marker', marker)
      } catch {}
      window.dispatchEvent(new CustomEvent('ajna:tracking-mode', { detail: { slam, marker } }))
    }
    trackSlamSel?.addEventListener('change', emitTracking)
    trackMarkerSel?.addEventListener('change', emitTracking)
    // Kamera-Kalibrierung: in die AR-Ansicht wechseln, dort öffnet main.js das Panel.
    root.querySelector('[data-action="aruco-calibrate"]')?.addEventListener('click', () => {
      document.querySelector('.shell-tabbar button[data-tab="ar"]')?.click()
      setTimeout(() => window.dispatchEvent(new CustomEvent('ajna:aruco-calibrate')), 700)
    })

    // Absolute AR-Yaw-Referenz an/aus — live an den AR-Kompass-Hook.
    const absYawToggle = root.querySelector('[data-field="ar-abs-yaw"]')
    absYawToggle?.addEventListener('change', () => {
      const on = absYawToggle.checked
      try { localStorage.setItem('ajna.ar.abs_yaw', on ? '1' : '0') } catch {}
      window.dispatchEvent(new CustomEvent('ajna:ar-abs-yaw', { detail: on }))
    })

    // Karten-Kompass-Offset — live an den Blickrichtungs-Kegel der Karte.
    const mapNorthInput = root.querySelector('[data-field="map-north"]')
    mapNorthInput?.addEventListener('change', () => {
      const d = ((Math.round(Number(mapNorthInput.value) || 0) % 360) + 360) % 360
      mapNorthInput.value = d
      try { localStorage.setItem('ajna.map.north_offset', String(d)) } catch {}
      window.dispatchEvent(new CustomEvent('ajna:map-north', { detail: d }))
    })

    // Augenhöhe (reale Gerätekamera-Höhe über Boden) — live an die AR-Kamera.
    const eyeInput = root.querySelector('[data-field="ar-eye-height"]')
    eyeInput?.addEventListener('change', () => {
      const v = parseFloat(eyeInput.value)
      if (!Number.isFinite(v) || v <= 0.5 || v >= 2.5) return
      try { localStorage.setItem('ajna.ar.eye_height', String(v)) } catch {}
      window.dispatchEvent(new CustomEvent('ajna:ar-eye-height', { detail: v }))
    })

    // Privatsphäre: Default für NEUE Server + „auf alle anwenden". Die Anzeige
    // nennt offen, wie viele Server abweichen — sonst wirkt der Default wie eine
    // Zusage, die er nicht ist (bestehende Übersteuerungen bleiben unberührt).
    const privSelect = root.querySelector('[data-field="privacy-default"]')
    const privOverrides = root.querySelector('[data-role="privacy-overrides"]')
    // Alle vier Stufen hinter dem ℹ️ — hier steht die ganze Leiter, nicht nur
    // die gewählte Stufe: man wählt sie ja gerade erst aus.
    root.querySelector('[data-role="privacy-info"]')?.appendChild(infoHint(
      () => privacy.LEVELS.map(l => `${privacy.label(l)} — ${privacy.LEVEL_INFO[l]?.hint || ''}`).join('\n\n')
        + '\n\nGilt für Server, die du neu hinzufügst. Pro Server einstellbar unter „Server".'
        + '\nDie Einstellung liegt nur auf diesem Gerät — kein Server erfährt sie.',
      { title: 'Standort-Freigabe' }
    ))
    const renderPrivacy = () => {
      const ids = (this.ajna?.getServers?.() || []).map(s => s.id)
      const n = ids.filter(id => privacy.hasOverride(id)).length
      if (privOverrides) {
        privOverrides.textContent = n
          ? `${n} Server ${n === 1 ? 'hat eine eigene' : 'haben eigene'} Einstellung — der Standard ändert daran nichts.`
          : t('Alle Server folgen diesem Standard.')
      }
    }
    privSelect?.addEventListener('change', () => {
      privacy.setDefault(privSelect.value)
      renderPrivacy()
    })
    root.querySelector('[data-action="privacy-apply-all"]')?.addEventListener('click', () => {
      const lvl = privSelect?.value || privacy.getDefault()
      const ids = (this.ajna?.getServers?.() || []).map(s => s.id)
      if (!confirm(`„${privacy.label(lvl)}" für ALLE ${ids.length} Server setzen und eigene Einstellungen verwerfen?`)) return
      privacy.applyToAll(lvl, ids)
      renderPrivacy()
    })
    renderPrivacy()

    root.querySelector('[data-field="pocket-on"]')?.addEventListener('change', () => this._togglePocket())
    root.querySelector('[data-field="pocket-voice"]')?.addEventListener('change', (ev) => PocketMode.setVoice(ev.target.checked))

    const bgToggle = root.querySelector('[data-field="bg-service"]')
    bgToggle?.addEventListener('change', () => {
      const on = bgToggle.checked
      try { localStorage.setItem('ajna_bg_service', on ? '1' : '0') } catch {}
      this.wand?.setBackgroundService(on)
      if (on) this._pushBackgroundStatus(true)
    })

    // Echtes GPS ↔ Dummy. An: Dummy aus (echtes GPS). Aus: Dummy an, an der
    // aktuellen Position eingefroren (kein Sprung auf eine Default-Koordinate).
    const realGpsToggle = root.querySelector('[data-field="real-gps"]')
    realGpsToggle?.addEventListener('change', () => {
      if (!this.gps) return
      if (realGpsToggle.checked) {
        this.gps.enableDummyMode(false)
      } else {
        const p = this.positionSource?.getWorldPosition?.() || this.gps.data
        if (p && Number.isFinite(p.lat)) this.gps.setDummyPosition(p.lat, p.lon, p.altitude || 0)
        this.gps.enableDummyMode(true)
      }
    })
  }

  // ── UWB network (shared PANS network published as an Ajna object) ──────

  _wireUwbNetwork(root) {
    const sel = root.querySelector('[data-field="uwb-network"]')
    const statusEl = root.querySelector('[data-role="uwb-net-status"]')
    const setStatus = (text) => { if (statusEl) statusEl.textContent = text || '' }
    if (!sel) return

    this._populateUwbNetworkSelect(root)   // options + active value + PAN display

    // The change listener is on the <select> element, so repopulating its
    // <option>s later (after create) does NOT drop it — no rebind needed.
    sel.addEventListener('change', () => {
      const id = sel.value || null
      this.uwb?.setNetwork(id)
      try { id ? localStorage.setItem(UWB_NET_KEY, id) : localStorage.removeItem(UWB_NET_KEY) } catch {}
      this._populateUwbNetworkSelect(root)
      setStatus('')
    })

    root.querySelector('[data-action="uwb-net-share"]')?.addEventListener('click', () => this._shareUwbNetwork(setStatus))
    root.querySelector('[data-action="uwb-anchor-add"]')?.addEventListener('click', () => this._addUwbAnchor(root, setStatus))
    root.querySelector('[data-action="uwb-net-create"]')?.addEventListener('click', () => this._createUwbNetwork(root, setStatus))

    // Anker-Debug-Anzeige (3D + Karte) umschalten → Overlay & Karte hören auf das Event.
    const anchorsShow = root.querySelector('[data-field="uwb-anchors-show"]')
    anchorsShow?.addEventListener('change', () => {
      const on = anchorsShow.checked
      try { localStorage.setItem('ajna.debug.show_uwb_anchors', on ? '1' : '0') } catch {}
      window.dispatchEvent(new CustomEvent('ajna:uwb-anchors', { detail: on }))
    })
  }

  // Refresh only the network <select> + PAN display in place (keeps the status
  // line and the <select>'s change listener — used after create/select so a
  // full _renderSettings() doesn't wipe the message the user just got).
  _populateUwbNetworkSelect(root) {
    const sel = root.querySelector('[data-field="uwb-network"]')
    const panEl = root.querySelector('[data-role="uwb-network-pan"]')
    if (!sel) return
    const active = this.uwb?.network || ''
    const nets = this.uwb?.getNetworks?.() || []
    sel.innerHTML = '<option value="">Alle Anker</option>' +
      nets.map(n => `<option value="${escapeHtml(n.networkId)}">${escapeHtml(n.name)}</option>`).join('')
    sel.value = active
    const n = nets.find(x => x.networkId === (this.uwb?.network || null))
    if (panEl) panEl.textContent = n ? t('PANS-Netz-ID: {id} — diese ID in DRTLS für weitere Anker verwenden', { id: n.networkId }) : ''
  }

  _activeNetworkObj() {
    const id = this.uwb?.network
    if (!id) return null
    return (this.uwb?.getNetworks?.() || []).find(n => n.networkId === id)?.obj || null
  }

  async _shareUwbNetwork(setStatus) {
    const obj = this._activeNetworkObj()
    if (!obj) { setStatus('Erst ein Netz auswählen (nicht „Alle Anker")'); return }
    // Reuse the standard object permission dialog → grant others view (use) /
    // edit (add nodes) on this network object.
    try {
      this._permDialog = this._permDialog || new PermissionDialog({ ajna: this.ajna })
      await this._permDialog.open(obj)
    } catch (e) { setStatus(e?.message || t('Teilen fehlgeschlagen')) }
  }

  async _createUwbNetwork(root, setStatus) {
    if (!this.ajna?.currentUser?.()) { setStatus(t('Zum Anlegen bitte anmelden')); return }
    const name = root.querySelector('[data-field="uwb-net-name"]')?.value?.trim()
    const pan = root.querySelector('[data-field="uwb-net-pan"]')?.value?.trim()
    if (!pan) { setStatus(t('PANS-Netz-ID erforderlich (aus der DRTLS-App)')); return }
    const pos = this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null
    try {
      setStatus(t('Lege Netz an …'))
      const obj = await this.ajna.createObject({
        name: name || `UWB-Netz ${pan}`,
        type: 'uwb_network',
        lat: pos?.lat ?? 0, lon: pos?.lon ?? 0, altitude: pos?.altitude ?? 0,
        state: { uwb_network: { networkId: pan } }
      })
      // Publish: every logged-in user may SEE it; the owner grants edit via "Netz teilen".
      let shareWarn = ''
      try { await this.ajna.addPermission(obj.id, { subject_type: 'authenticated', rights: ['view'], interact_actions: [] }) }
      catch (e) { console.warn('[mobile] Netz-Freigabe fehlgeschlagen', e?.message || e); shareWarn = ' (Freigabe fehlgeschlagen)' }
      this.uwb?.refreshNetworks()
      this.uwb?.setNetwork(pan)
      try { localStorage.setItem(UWB_NET_KEY, pan) } catch {}
      // Refresh the select in place (NOT a full _renderSettings, which would wipe this status).
      this._populateUwbNetworkSelect(root)
      setStatus(`Netz angelegt${shareWarn}. „Netz teilen" öffnet die Rechte (edit = Anker beitragen).`)
    } catch (e) { setStatus(e?.message || t('Anlegen fehlgeschlagen')) }
  }

  async _addUwbAnchor(root, setStatus) {
    if (!this.ajna?.currentUser?.()) { setStatus(t('Zum Anlegen bitte anmelden')); return }
    const netId = this.uwb?.network
    if (!netId) { setStatus(t('Erst ein Netz auswählen, dann den Anker beitragen')); return }
    const pos = this.positionSource?.getWorldPosition?.() || window.ajnaGeo?.position || null
    if (!pos || !Number.isFinite(pos.lat)) { setStatus(t('Keine Position — Anker braucht seinen genauen Standort')); return }
    // Node-ID may be entered decimal or hex (0x…, as DRTLS shows it). Reject
    // empty/NaN explicitly — Number('') is 0 and would silently create "Anker 0".
    const raw = root.querySelector('[data-field="uwb-anchor-node"]')?.value?.trim()
    if (!raw) { setStatus(t('Node-ID erforderlich (uint16, aus DRTLS)')); return }
    const nodeId = /^0x[0-9a-f]+$/i.test(raw) ? parseInt(raw, 16) : parseInt(raw, 10)
    if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 0xFFFF) { setStatus(t('Ungültige Node-ID (0…65535)')); return }
    try {
      setStatus(t('Lege Anker an …'))
      const obj = await this.ajna.createObject({
        name: `UWB-Anker ${nodeId}`,
        type: 'uwb_anchor',
        lat: pos.lat, lon: pos.lon, altitude: pos.altitude || 0,
        state: { uwb: { nodeId, network: netId } }
      })
      let shareWarn = ''
      try { await this.ajna.addPermission(obj.id, { subject_type: 'authenticated', rights: ['view'], interact_actions: [] }) }
      catch (e) { console.warn('[mobile] Anker-Freigabe fehlgeschlagen', e?.message || e); shareWarn = ' (Freigabe fehlgeschlagen)' }
      this.uwb?.refreshAnchors()
      setStatus(`Anker ${nodeId} an aktueller Position angelegt (Netz ${netId})${shareWarn}.`)
    } catch (e) { setStatus(e?.message || t('Anker anlegen fehlgeschlagen')) }
  }

  async _toggleUwb(root) {
    const statusEl = root.querySelector('[data-role="uwb-status"]')
    const setStatus = (text) => { if (statusEl) statusEl.textContent = text }
    if (!(await UwbManager.isAvailable())) { setStatus(t('Nur in der App (Capacitor) verfügbar')); return }
    if (this.uwbConnected) { await this.uwb.disconnect('viewer'); this.uwbConnected = false; this._renderSettings(); return }
    try {
      setStatus(t('Verbinde …'))
      // Konfigurierter Tag-Name (Einstellungen) gewinnt: nur dieses Gerät. Ein
      // gemerktes Gerät wird NUR genutzt, wenn sein Name dazu passt — sonst
      // würde die App stur zum falschen Modul (z. B. einem Anker) reconnecten.
      const wanted = (() => { try { return localStorage.getItem('ajna.uwb.tag_name') || '' } catch { return '' } })()
      const dev = this.uwb.rememberedDevice?.('viewer')
      const devOk = dev?.address && (!wanted || (dev.name || '').toUpperCase().startsWith(wanted.toUpperCase()))
      await this.uwb.connect(devOk
        ? { role: 'viewer', address: dev.address, name: dev.name || wanted || 'DW' }
        : { role: 'viewer', name: wanted || 'DW' })
    } catch (err) {
      setStatus(err?.message || t('Verbindung fehlgeschlagen'))
    }
  }

  async _toggleWand(root) {
    const statusEl = root.querySelector('[data-role="wand-status"]')
    const setStatus = (text) => { if (statusEl) statusEl.textContent = text }
    if (!(await WandManager.isAvailable())) { setStatus(t('Nur in der App (Capacitor) verfügbar')); return }
    if (this.wandConnected) { await this.wand.stop(); this.wandConnected = false; this._renderSettings(); return }
    try {
      setStatus(t('Verbinde …'))
      await this.wand.start({ name: 'WizardStaff' })
    } catch (err) {
      setStatus(err?.message || t('Verbindung fehlgeschlagen'))
    }
  }

  _updateDebugInfo() {
    const root = document.getElementById('mobileSettings')
    if (!root) return

    const gpsEl = root.querySelector('[data-role="debug-gps"]')
    if (gpsEl) {
      // Shared fused position (UWB-or-GPS); shows the live source.
      const p = this.positionSource?.getWorldPosition?.()
      if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
        const src = this.positionSource?.activeSource ? ` (${this.positionSource.activeSource})` : ''
        gpsEl.textContent = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}${src}`
      } else {
        gpsEl.textContent = '—'
      }
    }

    const beEl = root.querySelector('[data-role="debug-backend"]')
    if (beEl) {
      const servers = this.ajna.getServers?.() ?? []
      const connected = servers.filter(s => s.isConnected).length
      beEl.textContent = `${connected}/${servers.length} verbunden`
    }

    const objEl = root.querySelector('[data-role="debug-objects"]')
    if (objEl) {
      const count = this.ajna.getObjects?.()?.length ?? 0
      objEl.textContent = String(count)
    }

    const uwbEl = root.querySelector('[data-role="debug-uwb"]')
    if (uwbEl) {
      const p = this.uwb?.position
      if (p && Number.isFinite(p.lat)) {
        const q = Number.isFinite(p.quality) ? ` · q${p.quality}` : ''
        uwbEl.textContent = `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${q}`
      } else {
        uwbEl.textContent = this.uwbConnected ? 'verbunden (kein Fix)' : '—'
      }
    }
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// URL-safe base64 of a UTF-8 string (for the handoff fragment).
function b64url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

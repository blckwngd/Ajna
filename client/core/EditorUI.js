import { injectServerBadgeStyles, renderServerBadge } from './ServerBadge.js'
import { LOCAL_MODELS } from './localModels.js'
import { randomHexColor } from './randomColor.js'
import { SPAWN_ARCHETYPES } from './SpawnHere.js'
import { emojiOf } from './Appearance.js'
import { t, serverFehler } from './i18n.js'
import { klickDaneben } from './klickDaneben.js'
import { containerConfig, parentIdOf, takeOut, deleteAsked, ContainerIndex } from './containers.js'
import { anchorOf } from './anchors.js'
import { addInfoHints, closeInfoHint } from './InfoHint.js'

const EXT_MODELS_KEY = 'ajna_allow_ext_models'

// Komma-tolerantes Zahlen-Parsing: mobile Tastaturen liefern „0,95" (Komma). Die
// Felder sind text/inputmode=decimal (keine step/format-Validierung mehr) — hier
// wird jede gültige Zahl akzeptiert, Komma wie Punkt.
const parseNum = v => parseFloat(String(v ?? '').replace(',', '.'))

// Objekt-Typen fürs Editor-Dropdown. Aktionen werden — wo vorhanden — aus den
// SpawnHere-Archetypen abgeleitet, damit „Neuer NPC" dieselben Default-Aktionen
// bekommt wie ein per SpawnHere erzeugter. emoji/portable sind sinnvolle
// Startwerte, die der Nutzer danach überschreiben kann.
const _archActions = (typ) => SPAWN_ARCHETYPES.find(a => a.type === typ)?.actions || null
const EDITOR_TYPES = [
  { key: 'default', label: 'Allgemein',   emoji: '' },
  { key: 'npc',     label: 'NPC',         emoji: '🧑' },
  { key: 'enemy',   label: 'Gegner',      emoji: '👹' },
  { key: 'animal',  label: 'Tier',        emoji: '🦊' },
  { key: 'dragon',  label: 'Drache',      emoji: '🐉' },
  { key: 'item',    label: 'Gegenstand',  emoji: '📦', portable: true },
  { key: 'diamond', label: 'Diamant',     emoji: '💎', portable: true, actions: [{ key: 'collect', label: 'Einsammeln' }] },
  { key: 'hint',    label: 'Hinweis',     emoji: '💡', actions: [{ key: 'examine', label: 'Untersuchen' }] },
  { key: 'call',    label: 'Auftrag',     emoji: '📣', actions: [{ key: 'accept', label: 'Auftrag annehmen' }, { key: 'complete', label: 'Auftrag erledigen' }] },
]

// What each setting does, by the id of its field. A function, because the
// language is chosen after this module has loaded.
const fieldHints = () => ({
  name: t('Steht an der Karte, in Listen und auf der Objektkarte.'),
  type: t('Bestimmt Symbol, Filter und die passenden Aktionen.'),
  lat: t('Breitengrad. Größer ist weiter nördlich.'),
  lon: t('Längengrad. Größer ist weiter östlich.'),
  altitude: t('Höhe in Metern. Wovon aus gemessen wird, steht im Feld darunter.'),
  altitude_ref: t('Über Boden: Das Objekt folgt dem Gelände. Über Normalnull: feste Höhe, etwa für Flugzeuge.'),
  scale: t('Vergrößert oder verkleinert die 3D-Darstellung. 1 ist normal, 2 doppelt so groß.'),
  rotX: t('Dreht das 3D-Modell: Neigung, Drehung um die Hochachse, seitliches Kippen.'),
  emoji: t('Emoji für Karte und Inventar. Leer: das Symbol des Typs.'),
  color: t('Färbt 3D-Modelle ohne eigene Textur. Ohne Haken bleibt die Farbe des Modells.'),
  gltfSelect: t('Aussehen in der 3D- und AR-Ansicht. Auf die Karte wirkt es sich nicht aus.'),
  gltfUrl: t('Adresse einer eigenen Modelldatei (GLB).'),
  portable: t('Spieler, die das Objekt sehen, können es einsammeln. Es gehört dann ihnen.'),
  isContainer: t('Das Objekt kann andere enthalten, zum Beispiel eine Truhe ihre Beute. Der Inhalt wandert mit.'),
  containerBadge: t('Was neben dem Namen über den Inhalt steht.'),
  containerView: t('Wo der Inhalt nach dem Aufklappen erscheint: an seiner eigenen Position oder im Kreis um das Objekt.'),
  containerExpanded: t('Der Inhalt ist gleich zu sehen. Jeder Spieler kann selbst auf- und zuklappen.'),
  containerLoad: t('Erst beim Aufklappen spart Daten, wenn viel enthalten ist. Anzahl und Status fehlen bis dahin.'),
  heading: t('Blickrichtung in Grad, im Uhrzeigersinn ab Nord. Der Inhalt dreht sich mit.'),
  uwbNode: t('Nummer des Ankers im UWB-Netz.'),
  uwbLocalX: t('Lage des Ankers im UWB-Netz: x, y und z in Millimetern.'),
  uwbNetwork: t('Kennung des UWB-Netzes. Nur Anker desselben Netzes werden zusammen gerechnet.'),
  localEast: t('Abstand zum Sammelobjekt in Metern: rechts, vorn, hoch.'),
  localHeading: t('Drehung gegenüber dem Sammelobjekt.'),
  anchorMode: t('Fixiert: Der Marker zeigt dem Spieler, wo er steht. Mobil: Das Objekt folgt dem Marker.'),
  stateJson: t('Alle weiteren Daten des Objekts, auch seine Aktionen. Nur ändern, wenn du weißt, was sie bedeuten.'),
})

export class EditorUI {
  constructor({ ajna, container, mode = 'map', onObjectSelected = null, onObjectsUpdated = null, onFocusPlayer = null, onObjectHover = null, onManageGroups = null, onManageServers = null, onManageProfile = null, onManageFilters = null, onEditorActivate = null, objectFilter = null, onToggleArMode = null, getArMode = null, onSaved = null, onQuestEditor = null }) {
    this.ajna = ajna
    this.container = container
    this.mode = mode
    // Optional: Prädikat (obj) => boolean. Wenn gesetzt, zeigt die Objektliste
    // nur passende Objekte — konsistent mit den Agent-Filtern (Layer-Sicht).
    // Host ruft renderObjectList() bei Filter-Änderung erneut auf.
    this.objectFilter = objectFilter
    this.onObjectSelected = onObjectSelected
    this.onObjectsUpdated = onObjectsUpdated
    // Optional: fired when the editor form is engaged (edit existing or start a
    // new object). The AR host uses it to pop the (possibly minimized) panel.
    this.onEditorActivate = onEditorActivate
    // Optional: Callback aus der jeweiligen Host-Anwendung (z. B. AR-
    // Client), der die aktive Kamera zur Spieler-Position bewegt.
    // Wenn nicht gesetzt, wird die zugehörige Schaltfläche nicht gerendert.
    this.onFocusPlayer = onFocusPlayer
    // Optional (nur AR): Umschalter echtes AR (Kamera-Passthrough) ↔ XR
    // (Skybox). onToggleArMode(on:boolean) führt den Wechsel aus, getArMode()
    // liefert den initialen Zustand für die Toggle-Stellung. Ohne Callback wird
    // der Schalter nicht gerendert (z. B. im Map-Editor).
    this.onToggleArMode = onToggleArMode
    this.getArMode = getArMode
    // Optional: onSaved(obj|null, err?) — Host zeigt eine kurze Bestätigung
    // (Toast) nach dem Speichern.
    this.onSaved = onSaved
    // Optional: onQuestEditor(record|null) — öffnet den Auftrags-Editor. Ohne
    // Verdrahtung bleibt der Knopf im Auftrags-Abschnitt verborgen.
    this.onQuestEditor = onQuestEditor
    // Optional: Hover-Callback (record, hovering: boolean) — wird vom AR-
    // Client zum Hervorheben im 3D-Raum, vom Map-Client zum Markieren
    // auf der Karte genutzt.
    this.onObjectHover = onObjectHover
    // Optional: öffnet den Gruppen-Verwaltungs-Dialog. Nur wenn gesetzt
    // wird der entsprechende Button gerendert.
    this.onManageGroups = onManageGroups
    // Optional: öffnet den Server-Verwaltungs-Dialog (Multi-Server).
    this.onManageServers = onManageServers
    // Optional: öffnet den User-Profil-Dialog (u. a. Default-Permissions).
    this.onManageProfile = onManageProfile
    // Optional: öffnet den Agent-Filter-Dialog (per-Layer-Sichtbarkeit).
    this.onManageFilters = onManageFilters
    this.objectLayer = new Map()
  }

  async init() {
    this.initUI()
    // Wichtig: connect() statt loadObjects() — connect() macht intern
    // refreshObjects(), startet aber zusätzlich den Boot-authRefresh,
    // den 1h-Token-Heartbeat, den PB_CONNECT-Listener und den 30s-
    // Catch-up-Poll. loadObjects() würde nur die Liste laden, die
    // Resilience-Layer (Phase 5) bliebe schlafend.
    this.bindEvents()
    // Eine bereits vorhandene Session (z. B. per URL-Fragment-Handoff oder aus
    // localStorage) sofort im Formular spiegeln — nicht erst auf ein
    // Auth-Change-Event warten, das beim Vorab-Laden nicht feuert.
    this.updateAuthUI()
    // connect()-Fehler (z. B. Realtime/PB_CONNECT) dürfen die Auth-UI nicht in
    // den Logout-Zustand zwingen und auch den restlichen Init nicht abbrechen.
    try {
      await this.ajna.connect()
    } catch (err) {
      console.warn('[editor] connect failed:', err?.message || err)
    }
    this.updateAuthUI()
  }

  initUI() {
    if (!this.container) {
      throw new Error('EditorUI: container is required')
    }

    this.container.classList.add('editor-panel')
    this._injectStyles()
    injectServerBadgeStyles()

    this.container.innerHTML = `
      <header class="ed-header">
        <h3>Editor</h3>
        <code class="ed-objid" data-role="objid" title="${t('Objekt-ID — zum Kopieren anklicken')}" hidden></code>
      </header>

      ${(this.onFocusPlayer || this.onToggleArMode) ? `
        <section class="ed-section" id="editorPlayerSection">
          ${this.onFocusPlayer ? `
            <button id="editorFocusPlayerBtn" type="button" class="ed-btn ed-btn-primary">Kamera auf Spieler</button>
          ` : ''}
          ${this.onToggleArMode ? `
            <label class="ed-toggle" style="display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer;">
              <input type="checkbox" id="editorArModeToggle" style="width:auto;display:inline-block;margin:0;">
              <span>Echtes AR (Kamera-Durchsicht)</span>
            </label>
          ` : ''}
        </section>
      ` : ''}

      <section class="ed-section" id="editorAuth">
        <h4>Login</h4>
        <div id="editorUserDisplay" class="ed-user-display" style="display:none"></div>
        <input id="editorEmail" type="email" placeholder="Email">
        <input id="editorPassword" type="password" placeholder="Passwort">
        <div class="ed-buttons">
          <button id="editorLoginBtn" class="ed-btn ed-btn-primary">Login</button>
          <button id="editorLogoutBtn" class="ed-btn" style="display:none">Logout</button>
        </div>
        <div id="editorStatus" class="ed-status"></div>
      </section>

      ${(this.onManageGroups || this.onManageServers || this.onManageProfile || this.onManageFilters) ? `
        <section class="ed-section" id="editorAdminSection">
          <div class="ed-buttons">
            ${this.onManageServers ? `<button id="editorManageServersBtn" type="button" class="ed-btn">Server</button>` : ''}
            ${this.onManageGroups  ? `<button id="editorManageGroupsBtn"  type="button" class="ed-btn">Gruppen</button>` : ''}
            ${this.onManageProfile ? `<button id="editorManageProfileBtn" type="button" class="ed-btn">Profil</button>` : ''}
            ${this.onManageFilters ? `<button id="editorManageFiltersBtn" type="button" class="ed-btn">Filter</button>` : ''}
          </div>
        </section>
      ` : ''}

      <div id="objectEditorOverlay" class="ed-modal-overlay" hidden>
        <div class="ed-modal ui-sheet">
          <div class="ui-head">
            <h3 id="objectEditorTitle">Objekt-Editor</h3>
            <button type="button" id="editorCloseBtn" class="ed-modal-close" title="Schließen">✕</button>
          </div>
          <form id="sharedEditorForm">
            <input type="hidden" name="objectId">
            <div class="ed-grid">
              <label for="name">Name</label><input id="name" name="name" type="text" required>
              <label for="type">Typ</label>
              <select id="type" name="type"></select>
              <label for="lat">Lat</label><input id="lat" name="lat" type="text" inputmode="decimal" required>
              <label for="lon">Lon</label><input id="lon" name="lon" type="text" inputmode="decimal" required>
              <label for="altitude">Alt</label><input id="altitude" name="altitude" type="text" inputmode="decimal" value="0">
              <label for="altitude_ref">Höhe</label>
              <select id="altitude_ref" name="altitude_ref">
                <option value="ground">über Boden (AGL)</option>
                <option value="msl">über Normalnull (AMSL)</option>
              </select>
              <label for="scale">Größe</label>
              <input id="scale" name="scale" type="text" inputmode="decimal" value="1" style="justify-self:start;width:90px">
              <label for="rotX">Rotation (°)</label>
              <span class="ed-rot-cell">
                <input id="rotX" name="rotX" type="text" inputmode="decimal" value="0" title="X — Neigung">
                <input id="rotY" name="rotY" type="text" inputmode="decimal" value="0" title="Y — Drehung (Kompass)">
                <input id="rotZ" name="rotZ" type="text" inputmode="decimal" value="0" title="Z — Roll">
              </span>
              <label for="emoji">Symbol</label>
              <input id="emoji" name="emoji" type="text" maxlength="8" placeholder="z. B. 💡" style="justify-self:start;width:90px">
              <label for="color">Farbe</label>
              <span class="ed-color-cell">
                <input id="colorOn" name="colorOn" type="checkbox" style="width:auto;margin:0">
                <input id="color" name="color" type="color" value="#888888">
              </span>
              <label for="gltfSelect">3D-Modell</label>
              <select id="gltfSelect" name="gltfSelect"></select>
              <label for="gltfUrl" id="gltfUrlLabel">Modell-URL</label>
              <input id="gltfUrl" name="gltfUrl" type="text" placeholder="https://…/modell.glb">
              <label for="portable">Aufnehmbar</label>
              <input id="portable" name="portable" type="checkbox" style="width:auto;justify-self:start;">
              <label for="isContainer">Sammelobjekt</label>
              <input id="isContainer" name="isContainer" type="checkbox" style="width:auto;justify-self:start">
            </div>
            <!-- Sammelobjekt (docs/sammelobjekte.md): ein Objekt, das andere
                 enthält. Die Darstellung gehört dem Besitzer, das Aufklappen
                 jedem Spieler für sich. Nur sichtbar, wenn eingeschaltet. -->
            <div id="containerFields" class="ed-anchor" hidden>
              <div class="ed-grid">
                <label for="containerBadge">Abzeichen</label>
                <select id="containerBadge" name="containerBadge">
                  <option value="both">Anzahl und Status</option>
                  <option value="count">nur Anzahl</option>
                  <option value="status">nur Status</option>
                  <option value="none">keins</option>
                </select>
                <label for="containerView">Aufgeklappt</label>
                <select id="containerView" name="containerView">
                  <option value="placed">Inhalt an seiner Position</option>
                  <option value="exploded">Inhalt im Kreis darum</option>
                </select>
                <label for="containerExpanded">Anfangs aufgeklappt</label>
                <input id="containerExpanded" name="containerExpanded" type="checkbox" style="width:auto;justify-self:start">
                <label for="containerLoad">Inhalt laden</label>
                <select id="containerLoad" name="containerLoad">
                  <option value="always">sofort</option>
                  <option value="on_expand">erst beim Aufklappen</option>
                </select>
              </div>
            </div>
            <!-- Bezug für Inhalt und Marker, sonst ohne Wirkung. -->
            <div id="headingField" class="ed-grid" hidden>
              <label for="heading">Ausrichtung (°)</label>
              <input id="heading" name="heading" type="text" inputmode="decimal" value="0" style="justify-self:start;width:90px">
            </div>
            <div id="anchorFields" class="ed-anchor" hidden>
              <div class="ed-full-label">UWB-Anker (präzise Position)</div>
              <div class="ed-grid">
                <label for="uwbNode">Node-ID</label>
                <input id="uwbNode" name="uwbNode" type="text" inputmode="numeric" style="justify-self:start;width:90px">
                <label for="uwbLocalX">Lokal (mm)</label>
                <span class="ed-rot-cell">
                  <input id="uwbLocalX" name="uwbLocalX" type="text" inputmode="decimal" value="0" title="x (mm)">
                  <input id="uwbLocalY" name="uwbLocalY" type="text" inputmode="decimal" value="0" title="y (mm)">
                  <input id="uwbLocalZ" name="uwbLocalZ" type="text" inputmode="decimal" value="0" title="z (mm)">
                </span>
                <label for="uwbNetwork">Netz</label>
                <input id="uwbNetwork" name="uwbNetwork" type="text" placeholder="z. B. 0x89AB" style="justify-self:start">
              </div>
            </div>
            <!-- Der Auftrag selbst wird nicht hier bearbeitet, sondern im
                 Auftrags-Fenster: Aufgabe, Abnahme, Nachweis, Frist, Belohnung,
                 Wiederholbarkeit und Sichtbarkeit hängen aneinander und am
                 Lebenslauf des Vorgangs. Hier standen sie ein zweites Mal — mit
                 der unangenehmen Nebenwirkung, dass Speichern im Objekt-Editor
                 alles überschrieb, was das Auftrags-Fenster gesetzt hatte. -->
            <div id="callFields" class="ed-anchor" hidden>
              <div class="ed-full-label">Auftrag</div>
              <button type="button" class="ed-btn" data-action="quest-editor"
                      style="justify-self:start">Auftrag bearbeiten …</button>
              <div class="ed-full-label" data-role="call-reward-info" style="opacity:.75;font-weight:normal"></div>
            </div>
            <div id="parentFields" class="ed-anchor" hidden>
              <div class="ed-full-label">Enthalten in</div>
              <div class="ed-grid">
                <label>Sammelobjekt</label>
                <span data-role="parent-name" style="align-self:center"></span>
                <label for="localEast">Versatz (m)</label>
                <span class="ed-rot-cell">
                  <input id="localEast" name="localEast" type="text" inputmode="decimal" value="0" title="rechts (Ost im Rahmen des Sammelobjekts)">
                  <input id="localNorth" name="localNorth" type="text" inputmode="decimal" value="0" title="vorn (Nord im Rahmen des Sammelobjekts)">
                  <input id="localUp" name="localUp" type="text" inputmode="decimal" value="0" title="hoch">
                </span>
                <label for="localHeading">Drehung (°)</label>
                <input id="localHeading" name="localHeading" type="text" inputmode="decimal" value="0" style="justify-self:start;width:90px">
                <label></label>
                <button type="button" class="ed-btn" data-action="take-out" style="justify-self:start">Herausnehmen</button>
              </div>
            </div>
            <!-- Verankerung an Markern (docs/marker.md): die Liste bearbeitet
                 state.anchor im JSON-Feld darunter; neue Tags kommen per
                 Antippen in der AR-Ansicht oder von Hand ins JSON. -->
            <div id="markerAnchorFields" class="ed-anchor" hidden>
              <div class="ed-full-label">Verankerung (Marker)</div>
              <div class="ed-grid">
                <label for="anchorMode">Modus</label>
                <select id="anchorMode" name="anchorMode">
                  <option value="fixed">Fixiert — der Spieler richtet sich nach dem Tag</option>
                  <option value="mobile">Mobil — das Objekt folgt dem Tag</option>
                </select>
              </div>
              <div data-role="anchor-tags" class="ed-anchor-tags"></div>
            </div>
            <label for="stateJson" class="ed-full-label">State (JSON)</label>
            <textarea id="stateJson" name="stateJson" rows="4" class="ed-json" spellcheck="false"></textarea>
            <div class="ed-buttons">
              <button type="submit" class="ed-btn ed-btn-primary">Speichern</button>
              <button id="editorDeleteBtn" type="button" class="ed-btn">Löschen</button>
            </div>
          </form>
        </div>
      </div>

      <section class="ed-section">
        <div class="ed-row ed-list-header">
          <h4>Objekte</h4>
          <button id="editorRefreshBtn" class="ed-btn ed-btn-icon" title="Aktualisieren">↻</button>
        </div>
        <div id="editorObjectList" class="ed-object-list"></div>
      </section>
    `

    this.loginBtn = this.container.querySelector('#editorLoginBtn')
    this.logoutBtn = this.container.querySelector('#editorLogoutBtn')
    this.emailInput = this.container.querySelector('#editorEmail')
    this.passwordInput = this.container.querySelector('#editorPassword')
    this.userDisplay = this.container.querySelector('#editorUserDisplay')
    this.statusEl = this.container.querySelector('#editorStatus')
    this.editorForm = this.container.querySelector('#sharedEditorForm')
    this.editorDeleteBtn = this.container.querySelector('#editorDeleteBtn')
    this.editorOverlay = this.container.querySelector('#objectEditorOverlay')
    this.editorTitle = this.container.querySelector('#objectEditorTitle')
    // Das Editor-Modal muss aus dem Container heraus: in der mobilen Shell ist
    // dessen Container (#editorSection) `display:none !important`, und ein
    // display:none-Vorfahre versteckt auch position:fixed-Kinder — sonst geht
    // das Modal in der Kartenansicht nie auf. In einen sichtbaren body-Host
    // (Klasse .editor-panel, damit die Modal-Styles greifen) verschieben.
    if (this.editorOverlay) {
      const host = document.createElement('div')
      host.className = 'editor-panel ed-modal-host'
      host.appendChild(this.editorOverlay)
      document.body.appendChild(host)
      this._modalHost = host
    }
    // Explizite Referenz statt form.type (robuster; das Modal liegt jetzt im body-Host).
    this.typeSelect = this.editorOverlay?.querySelector('#type')
    this.anchorFields = this.editorOverlay?.querySelector('#anchorFields')   // UWB-Anker-Sektion
    this.callFields = this.editorOverlay?.querySelector('#callFields')        // Auftrag-/Call-Sektion
    this.containerFields = this.editorOverlay?.querySelector('#containerFields')   // Sammelobjekt
    this.markerAnchorFields = this.editorOverlay?.querySelector('#markerAnchorFields')   // Marker-Verankerung
    this.editorForm?.anchorMode?.addEventListener('change', () => this._editAnchor(a => { a.mode = this.editorForm.anchorMode.value === 'mobile' ? 'mobile' : 'fixed' }))
    this.markerAnchorFields?.querySelector('[data-role="anchor-tags"]')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-remove]'); if (!btn) return
      const i = Number(btn.dataset.remove)
      this._editAnchor(a => { a.tags.splice(i, 1) })
    })
    this.editorForm?.stateJson?.addEventListener('input', () => this._renderMarkerAnchor())
    this.headingField = this.editorOverlay?.querySelector('#headingField')
    if (this.editorForm) addInfoHints(this.editorForm, fieldHints())
    this.parentFields = this.editorOverlay?.querySelector('#parentFields')         // „Enthalten in"
    this._editingLocal = false   // relatives Kind: der Versatz wird mitgespeichert
    this._populateTypeSelect()
    this._populateModelSelect()
    this._wireEditorModal()
    this.refreshBtn = this.container.querySelector('#editorRefreshBtn')
    this.objectListEl = this.container.querySelector('#editorObjectList')
    this.focusPlayerBtn = this.container.querySelector('#editorFocusPlayerBtn')
    this.arModeToggle = this.container.querySelector('#editorArModeToggle')
    this.manageGroupsBtn = this.container.querySelector('#editorManageGroupsBtn')
    this.manageServersBtn = this.container.querySelector('#editorManageServersBtn')
    this.manageProfileBtn = this.container.querySelector('#editorManageProfileBtn')
    this.manageFiltersBtn = this.container.querySelector('#editorManageFiltersBtn')
  }

  _injectStyles() {
    if (document.getElementById('editorPanelStyles')) return

    const style = document.createElement('style')
    style.id = 'editorPanelStyles'
    // Selektoren mit ID + Klasse → Spezifität 0,1,1,0 = 110, schlägt
    // damit das page-eigene "#ui { background:rgba(0,0,0,0.6); ... }"
    // aus index-ar.html (Spezifität 100) ohne !important.
    style.textContent = `
      #ui.editor-panel, #editorSection.editor-panel {
        background: var(--ui-panel);
        color: var(--ui-ink);
        font: 13.5px/1.4 var(--ui-font);
        padding: 10px 12px;
        border-radius: 4px 12px 12px 4px;
        box-shadow: 0 6px 24px var(--ui-shadow);
        max-height: calc(100vh - 20px);
        overflow-y: auto;
      }
      .editor-panel .ed-header h3 {
        margin: 0 0 8px;
        font-size: 14px;
        color: var(--ui-accent);
      }
      /* Objekt-ID: zum Nachschlagen da, nicht zum Lesen — deshalb klein und
         zurückgenommen, aber auswählbar und mit einem Klick kopierbar. */
      .editor-panel .ed-objid {
        display: block;
        margin: -4px 0 8px;
        font: 12.5px/1.4 var(--ui-font);
        color: var(--ui-dim);
        cursor: pointer;
        user-select: all;
        overflow-wrap: anywhere;
      }
      .editor-panel .ed-objid:hover { color: var(--ui-dim); }
      .editor-panel .ed-objid[hidden] { display: none; }
      .editor-panel h4 {
        margin: 0 0 6px;
        font-size: 13px;
        color: var(--ui-dim);
      }
      .editor-panel .ed-section {
        padding: 8px 0;
        border-top: 1px solid var(--ui-line);
      }
      .editor-panel .ed-section:first-of-type { border-top: none; }
      .editor-panel .ed-row {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px;
      }
      .editor-panel .ed-list-header h4 { margin: 0; }
      .editor-panel input[type=email],
      .editor-panel input[type=password],
      .editor-panel input[type=text],
      .editor-panel input[type=number] {
        display: block;
        width: 100%; box-sizing: border-box;
        background: var(--ui-panel); color: var(--ui-ink);
        border: 1px solid var(--ui-line); border-radius: 10px; min-height: 40px;
        padding: 3px 6px; font: inherit;
        margin: 2px 0;
      }
      .editor-panel .ed-grid {
        display: grid; grid-template-columns: 40px 1fr;
        gap: 4px 8px; align-items: center;
        margin-bottom: 6px;
      }
      .editor-panel .ed-grid label { color: var(--ui-dim); }
      .editor-panel .ed-buttons {
        display: flex; gap: 6px; margin-top: 4px;
      }
      .editor-panel .ed-btn {
        flex: 1; padding: 4px 14px; cursor: pointer;
        background: var(--ui-raised); color: var(--ui-ink);
        border: 1px solid var(--ui-line); border-radius: 20px; min-height: 40px;
        font: inherit;
      }
      .editor-panel .ed-btn:hover { background: var(--ui-hover); }
      .editor-panel .ed-btn:disabled { opacity: 0.5; cursor: default; }
      .editor-panel .ed-btn-primary {
        background: var(--ui-accent); color: var(--ui-on); border-color: var(--ui-accent);
      }
      .editor-panel .ed-btn-primary:hover { background: var(--ui-accent); color: var(--ui-on); }
      .editor-panel .ed-btn-icon {
        flex: 0 0 auto; padding: 2px 8px;
      }
      .editor-panel .ed-btn-sm {
        flex: 0 0 auto; padding: 2px 8px; font-size: 13px;
      }
      .editor-panel .ed-status {
        margin-top: 5px; font-size: 13px; color: var(--ui-dim);
        min-height: 1em;
      }
      .editor-panel .ed-user-display {
        background: var(--ui-panel);
        border: 1px solid var(--ui-line); border-radius: 4px 12px 12px 4px;
        padding: 4px 8px; margin: 2px 0;
        color: var(--ui-accent);
      }
      .editor-panel .ed-object-list {
        max-height: 220px; overflow-y: auto;
        margin-top: 4px;
        background: var(--ui-panel); border-radius: 4px 12px 12px 4px;
      }
      .editor-panel .ed-object-row {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px; padding: 4px 6px;
        cursor: pointer;
        border-bottom: 1px solid var(--ui-line);
      }
      .editor-panel .ed-object-row:last-child { border-bottom: none; }
      .editor-panel .ed-object-row:hover { background: var(--ui-raised); }
      .editor-panel .ed-object-info {
        flex: 1; min-width: 0; line-height: 1.2;
      }
      .editor-panel .ed-object-info strong {
        display: block;
        color: var(--ui-accent);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .editor-panel .ed-object-meta {
        font-size: 12.5px; color: var(--ui-dim);
      }
      .editor-panel .ed-object-empty {
        padding: 6px; color: var(--ui-dim); font-style: italic; text-align: center;
      }
      /* ── Objekt-Editor als Modal-Overlay (statt Seitenleiste) ── */
      .editor-panel .ed-modal-overlay {
        position: fixed; inset: 0; z-index: 5200; display: flex;
        align-items: center; justify-content: center;
        background: var(--ui-scrim); --ui-accent: var(--ui-info);
      }
      /* höhere Spezifität als display:flex, sonst wäre das Modal immer offen */
      .editor-panel .ed-modal-overlay[hidden] { display: none; }
      .editor-panel .ed-modal {
        width: min(460px, 96vw); max-height: 86vh; overflow-y: auto;
        background: var(--ui-panel); border: 1px solid var(--ui-line); border-radius: 12px;
        box-shadow: 0 10px 40px var(--ui-shadow); padding: 14px 16px;
        text-align: left;
      }
      .editor-panel .ed-modal .ed-grid { grid-template-columns: 130px 1fr; }
      .editor-panel .ed-modal .ed-grid[hidden] { display: none; }
      .editor-panel .ed-color-cell { display: flex; align-items: center; gap: 8px; justify-self: start; }
      .editor-panel .ed-color-cell input[type=color] { width: 44px; height: 26px; padding: 0; }
      .editor-panel .ed-rot-cell { display: flex; gap: 4px; justify-self: start; }
      .editor-panel .ed-rot-cell input { width: 50px; }
      .editor-panel .ed-full-label { display: block; color: var(--ui-dim); margin: 6px 0 2px; }
      .editor-panel .ed-json {
        width: 100%; box-sizing: border-box; background: var(--ui-panel); color: var(--ui-good);
        border: 1px solid var(--ui-line); border-radius: 4px 12px 12px 4px; padding: 6px;
        font: 13.5px var(--ui-font); resize: vertical; margin-bottom: 6px;
      }
      .editor-panel #gltfUrl[hidden], .editor-panel #gltfUrlLabel[hidden] { display: none; }
    `
    document.head.appendChild(style)
  }

  bindEvents() {
    this.loginBtn.addEventListener('click', async () => {
      try {
        await this.ajna.login(this.emailInput.value, this.passwordInput.value)
        this.setStatus(t('Anmeldung erfolgreich'))
        // Auth-Stand hat sich geändert → neu sichtbare Objekte mit aufnehmen.
        // emitObjectsChanged triggert Listenrefresh und (im AR) syncSceneObjects.
        await this.ajna.loadObjects()
      } catch (err) {
        this.setStatus(serverFehler(err, 'Anmeldung fehlgeschlagen'))
      }
      this.updateAuthUI()
    })

    this.logoutBtn.addEventListener('click', async () => {
      this.ajna.logout()
      this.setStatus('Abgemeldet')
      // Nach Logout: nicht-public Objekte fallen aus der Sichtbarkeit raus.
      await this.ajna.loadObjects()
      this.updateAuthUI()
    })

    this.refreshBtn.addEventListener('click', async () => {
      await this.ajna.loadObjects()
      this.renderObjectList()
      this.setStatus(t('Objekte geladen'))
    })

    this.editorForm.addEventListener('submit', async (ev) => {
      ev.preventDefault()
      // State kommt aus dem JSON-Feld (frei editierbar); Höhe/Aufnehmbar bleiben
      // eigene Felder und überschreiben die entsprechenden Keys.
      let state
      try {
        state = this.editorForm.stateJson.value.trim() ? JSON.parse(this.editorForm.stateJson.value) : {}
      } catch (err) {
        this.setStatus(t('Zustand (JSON) ist ungültig: ') + err.message)
        return
      }
      if (typeof state !== 'object' || Array.isArray(state) || state === null) {
        this.setStatus(t('Der Zustand muss ein JSON-Objekt sein.'))
        return
      }
      state.altitude_ref = this.editorForm.altitude_ref?.value === 'msl' ? 'msl' : 'ground'
      state.portable = !!this.editorForm.portable?.checked
      this._mergeAnchorFields(state)   // UWB-Anker: Node-ID + mm-Lokalkoords + Netz in state.uwb
      this._mergeCallFields(state)     // Auftrag: Aufgabe + Belohnung + Status in state.call

      const d2r = d => (parseNum(d) || 0) * Math.PI / 180
      const lat = parseNum(this.editorForm.lat.value)
      const lon = parseNum(this.editorForm.lon.value)
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        this.setStatus(t('Breite und Länge müssen Zahlen sein.'))
        return
      }
      const data = {
        name: this.editorForm.name.value || `obj-${Date.now()}`,
        type: this.typeSelect?.value || 'default',
        lat, lon,
        altitude: parseNum(this.editorForm.altitude.value) || 0,
        rotation: { x: d2r(this.editorForm.rotX.value), y: d2r(this.editorForm.rotY.value), z: d2r(this.editorForm.rotZ.value) },
        appearance: this._appearanceFromForm(),
        state,
        ...this._containerFromForm(),
      }
      const id = this.editorForm.objectId.value
      let obj
      try {
        obj = !id ? await this.ajna.createObject(data) : await this.ajna.updateObject(id, data)
      } catch (err) {
        this.setStatus(t('Speichern fehlgeschlagen: ') + (err?.response?.error || err?.message || err))
        this.onSaved?.(null, err)
        return
      }
      this.fillEditor(obj)
      this.renderObjectList()
      this.setStatus(t('Objekt gespeichert'))
      this.onSaved?.(obj)   // Host zeigt eine kurze Bestätigung (Toast)
    })

    // Auftrags-Editor: eigener Vorgang, eigenes Fenster. Der Aufrufer verdrahtet
    // ihn über onQuestEditor — ohne Verdrahtung bleibt der Knopf verborgen.
    this.editorOverlay?.querySelector('[data-action="quest-editor"]')
      ?.addEventListener('click', () => {
        const id = this.editorForm?.objectId?.value
        this.onQuestEditor?.(id ? this.ajna.getObjectById?.(id) : null)
      })

    this.editorDeleteBtn.addEventListener('click', async () => {
      const id = this.editorForm.objectId.value
      if (!id) return
      const rec = this.ajna.getObjectById?.(id) || { id }
      try {
        // Ein Sammelobjekt mit Inhalt fragt, was mit dem Inhalt geschieht.
        await deleteAsked(this.ajna, rec, new ContainerIndex(this.ajna.getObjectList?.() || []))
      } catch (err) {
        this.setStatus(t('Löschen fehlgeschlagen: {grund}', { grund: err?.response?.error || err?.message || err }))
        return
      }
      this.editorForm.reset()
      this._closeEditor()
      this.renderObjectList()
      this.setStatus(t('Objekt gelöscht'))
    })

    // Sammelobjekt: die Darstellungsfelder erscheinen nur, wenn es eines ist.
    this.editorForm.isContainer?.addEventListener('change', () => this._updateContainerFieldsVisible())
    // „Herausnehmen": eine Ebene höher, die Weltlage bleibt (der Server macht das).
    this.editorOverlay?.querySelector('[data-action="take-out"]')?.addEventListener('click', async () => {
      const id = this.editorForm.objectId.value
      const rec = id ? this.ajna.getObjectById?.(id) : null
      if (!rec) return
      try {
        const obj = await takeOut(this.ajna, rec)
        this.fillEditor(obj)
        this.setStatus(t('Herausgenommen — das Objekt steht, wo es stand.'))
      } catch (err) {
        this.setStatus(t('Herausnehmen fehlgeschlagen: {grund}', { grund: err?.response?.error || err?.message || err }))
      }
    })

    // Objekt-Liste NUR neu bauen, wenn sich die Liste STRUKTURELL ändert (Objekt
    // dazu/weg/umbenannt) — NICHT bei jedem Positions-Update. renderObjectList
    // macht ein volles innerHTML über ALLE Objekte (mit poi/ais/wigle 100+, ~1 s);
    // der Director tickt alle 500 ms → ungedrosselt hängte das beide Ansichten.
    // Live-Koordinaten in der Liste aktualisieren sich damit bei Struktur-Änderung
    // bzw. über den ↻-Button. Debounce bündelt Reconcile-Schwünge.
    this.ajna.onObjectsChanged(() => {
      const all = this.ajna.getObjectList?.() || []
      const sig = all.map(o => `${o.id}:${o.name || ''}`).join('|')
      if (sig === this._listSig) return
      this._listSig = sig
      clearTimeout(this._listRenderTimer)
      this._listRenderTimer = setTimeout(() => this.renderObjectList(), 300)
    })

    // Auth-State auch dann nachziehen, wenn der Wechsel nicht via diese
    // Buttons passierte (z. B. ServerDialog → loginToServer).
    this.ajna.onAuthChanged(() => this.updateAuthUI())

    // Server-Liste-Änderungen (Add/Remove über ServerDialog) → Badges in
    // der Objekt-Liste auffrischen, damit Mehr-Server-Status sichtbar ist.
    if (typeof this.ajna.onServersChanged === 'function') {
      this.ajna.onServersChanged(() => this.renderObjectList())
    }

    if (this.manageServersBtn && this.onManageServers) {
      this.manageServersBtn.addEventListener('click', () => this.onManageServers())
    }

    if (this.manageGroupsBtn && this.onManageGroups) {
      this.manageGroupsBtn.addEventListener('click', () => this.onManageGroups())
    }

    if (this.manageProfileBtn && this.onManageProfile) {
      this.manageProfileBtn.addEventListener('click', () => this.onManageProfile())
    }

    if (this.manageFiltersBtn && this.onManageFilters) {
      this.manageFiltersBtn.addEventListener('click', () => this.onManageFilters())
    }

    if (this.focusPlayerBtn && this.onFocusPlayer) {
      this.focusPlayerBtn.addEventListener('click', () => this.onFocusPlayer())
    }

    if (this.arModeToggle && this.onToggleArMode) {
      // Initiale Stellung aus dem Host-Zustand (persistierter Wunsch).
      try { this.arModeToggle.checked = !!this.getArMode?.() } catch {}
      this.arModeToggle.addEventListener('change', async () => {
        const want = this.arModeToggle.checked
        try {
          await this.onToggleArMode(want)
        } catch (err) {
          this.arModeToggle.checked = !want   // Wechsel fehlgeschlagen → zurück
          this.setStatus(err?.message || t('AR-Moduswechsel fehlgeschlagen'))
        }
      })
    }
  }

  updateAuthUI() {
    const loggedIn = this.ajna.isLoggedIn()
    const me = loggedIn ? this.ajna.currentUser() : null

    if (loggedIn) {
      this.loginBtn.style.display = 'none'
      this.logoutBtn.style.display = 'inline-block'
      // Email-Eingabe ausblenden, Benutzername anzeigen.
      this.emailInput.style.display = 'none'
      this.passwordInput.style.display = 'none'
      if (this.userDisplay) {
        this.userDisplay.style.display = ''
        this.userDisplay.textContent = me?.name || me?.username || me?.email || '(eingeloggt)'
      }
      // Editor ist jetzt ein Modal (öffnet on demand via fillEditor/startNewObjectAt).
    } else {
      this.loginBtn.style.display = 'inline-block'
      this.logoutBtn.style.display = 'none'
      this.emailInput.style.display = ''
      this.emailInput.disabled = false
      this.passwordInput.style.display = ''
      this.passwordInput.value = ''
      if (this.userDisplay) {
        this.userDisplay.style.display = 'none'
        this.userDisplay.textContent = ''
      }
      this._closeEditor?.()   // beim Logout ein offenes Editor-Modal schließen
    }
  }

  setStatus(text) {
    this.statusEl.innerText = text
  }

  /** Checkbox-Stellung des AR-Modus von außen setzen (Sync mit "Switch Camera"). */
  setArModeToggle(on) {
    if (this.arModeToggle) this.arModeToggle.checked = !!on
  }

  renderObjectList() {
    // Liste nach demselben Agent-Filter einschränken wie die Karten-/Szene-
    // Sicht — sonst zeigt der Editor Objekte, die ausgeblendet sind.
    const all = this.ajna.getObjectList()
    const objects = this.objectFilter ? all.filter(o => this.objectFilter(o)) : all
    this.objectListEl.innerHTML = ''

    if (objects.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'ed-object-empty'
      empty.textContent = 'keine Objekte'
      this.objectListEl.appendChild(empty)
    } else {
      for (const obj of objects) {
        const row = document.createElement('div')
        row.className = 'ed-object-row'
        row.title = obj.id
        // Badge-HTML wird selbst escaped (siehe ServerBadge.renderServerBadge);
        // der Name landet weiterhin via textContent, um Backend-Injection zu
        // vermeiden.
        row.innerHTML = `
          <div class="ed-object-info">
            <strong></strong>${renderServerBadge(this.ajna, obj._origin)}
            <span class="ed-object-meta"></span>
          </div>
          <button type="button" class="ed-btn ed-btn-sm">Laden</button>
        `
        row.querySelector('strong').textContent = obj.name || 'unnamed'
        row.querySelector('.ed-object-meta').textContent =
          `${(obj.lat ?? 0).toFixed(5)}, ${(obj.lon ?? 0).toFixed(5)}`

        // Klick auf die Zeile → Kamera zum Objekt schwenken
        // (im AR-Modus über main.js verdrahtet, im Map-Modus zentriert die Karte).
        row.addEventListener('click', () => {
          if (typeof this.onObjectSelected === 'function') {
            this.onObjectSelected(obj)
          }
        })

        if (typeof this.onObjectHover === 'function') {
          row.addEventListener('mouseenter', () => this.onObjectHover(obj, true))
          row.addEventListener('mouseleave', () => this.onObjectHover(obj, false))
        }

        // "Laden" lädt den Objekt-Editor — bewusst getrennt vom Zeilen-Klick,
        // damit Bearbeiten und Anspringen separate Aktionen sind.
        row.querySelector('button').addEventListener('click', ev => {
          ev.stopPropagation()
          this.fillEditor(obj)
        })

        this.objectListEl.appendChild(row)
      }
    }

    if (typeof this.onObjectsUpdated === 'function') {
      this.onObjectsUpdated(this.ajna.getObjectList())
    }
  }

  // ── Objekt-Editor-Modal: Helfer ──────────────────────────────────────
  _allowExt() { try { return localStorage.getItem(EXT_MODELS_KEY) === '1' } catch { return false } }

  _populateModelSelect() {
    const sel = this.editorForm?.gltfSelect
    if (!sel) return
    sel.innerHTML = ''
    sel.appendChild(new Option('(kein Modell)', ''))
    for (const m of LOCAL_MODELS) sel.appendChild(new Option(m.replace(/\.glb$/i, ''), m))
    sel.appendChild(new Option(t('Externe URL…'), '__url__'))
  }

  _populateTypeSelect() {
    const sel = this.typeSelect
    if (!sel) return
    sel.innerHTML = ''
    for (const typ of EDITOR_TYPES) sel.appendChild(new Option(typ.label, typ.key))
  }

  // Typ-Feld setzen; unbekannte Bestandstypen (z. B. 'poi', 'ship') als eigene
  // Option ergänzen, damit ein Edit sie nicht versehentlich auf 'default' ändert.
  _setTypeField(type) {
    const sel = this.typeSelect
    if (!sel) return
    const val = type || 'default'
    if (![...sel.options].some(o => o.value === val)) sel.appendChild(new Option(val, val))
    sel.value = val
  }

  // Beim Typwechsel eines NEUEN Objekts sinnvolle Startwerte setzen (Symbol,
  // Aufnehmbar, Default-Aktionen im State). Bestehende State-Keys bleiben.
  _applyTypeDefaults(typeKey) {
    const f = this.editorForm
    const typ = EDITOR_TYPES.find(x => x.key === typeKey)
    if (!typ) return
    if (typ.emoji) f.emoji.value = typ.emoji
    if (f.portable) f.portable.checked = !!typ.portable
    let state = {}
    try { state = f.stateJson.value.trim() ? JSON.parse(f.stateJson.value) : {} } catch { state = {} }
    if (typeof state !== 'object' || Array.isArray(state) || state === null) state = {}
    const actions = typ.actions || _archActions(typeKey)
    if (actions) state.actions = actions
    if (typ.portable) state.portable = true
    f.stateJson.value = JSON.stringify(state, null, 2)
  }

  // ── Marker-Verankerung: Liste aus state.anchor, Änderungen gehen ins JSON-Feld ──
  _stateFromJson() {
    try { const v = this.editorForm?.stateJson?.value.trim(); const s = v ? JSON.parse(v) : {}; return (s && typeof s === 'object' && !Array.isArray(s)) ? s : null } catch { return null }
  }
  _renderMarkerAnchor() {
    const box = this.markerAnchorFields, f = this.editorForm
    if (!box || !f) return
    const state = this._stateFromJson()
    const a = state ? anchorOf({ state }) : null
    box.hidden = !a
    this._updateContainerFieldsVisible()
    if (!a) return
    if (f.anchorMode) f.anchorMode.value = a.mode === 'mobile' ? 'mobile' : 'fixed'
    const esc = (v) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    const fmt = (n) => Number.isFinite(n) ? (Math.abs(n) < 1e-9 ? '0' : String(+n.toFixed(3))) : '?'
    const list = box.querySelector('[data-role="anchor-tags"]')
    list.innerHTML = a.tags.map((tag, i) => {
      const what = tag.kind === 'image' ? `${t('Bild')} ${esc((tag.image || tag.url || '').split('/').pop() || '')}` : `ArUco ${esc(tag.dict || '')} · ID ${esc(tag.id)}`
      const p = tag.pose || {}
      const pose = `${fmt(p.x)} / ${fmt(p.y)} / ${fmt(p.z)} m · ${fmt(p.rx)}° ${fmt(p.ry)}° ${fmt(p.rz)}°`
      return `<div class="ed-anchor-tag" style="display:flex;gap:8px;align-items:center;padding:3px 0">
        <span style="flex:1;min-width:0">${what} · ${esc(Math.round((tag.sizeM || 0) * 1000))} mm<br><small style="opacity:.75">${pose}</small></span>
        <button type="button" class="ed-btn" data-remove="${i}" title="${esc(t('Diesen Tag aus der Verankerung nehmen — die übrigen behalten ihre Lage'))}">${esc(t('Entfernen'))}</button>
      </div>`
    }).join('') + (a.legacy ? `<small style="opacity:.75">${esc(t('Alte Schreibweise state.marker — wird beim nächsten Ändern hier in state.anchor überführt.'))}</small>` : '')
  }
  _editAnchor(mutate) {
    const f = this.editorForm
    const state = this._stateFromJson()
    if (!state) { this.setStatus(t('Zustand (JSON) ist ungültig.')); return }
    const a = anchorOf({ state })
    if (!a) return
    const next = { mode: a.mode, tags: a.tags.map(tg => ({ ...tg })) }
    mutate(next)
    delete state.marker
    if (next.tags.length) state.anchor = { mode: next.mode, tags: next.tags }
    else delete state.anchor
    f.stateJson.value = JSON.stringify(state, null, 2)
    this._renderMarkerAnchor()
  }

  // UWB-Anker-Sektion (Node-ID + mm-Lokalkoords + Netz) je nach Typ ein-/ausblenden.
  _updateAnchorSectionVisible() {
    const isAnchor = (this.typeSelect?.value || '').toLowerCase() === 'uwb_anchor'
    if (this.anchorFields) this.anchorFields.hidden = !isAnchor
  }
  _fillAnchorFields(obj) {
    const u = obj?.state?.uwb || {}, l = u.local || {}, f = this.editorForm
    if (f.uwbNode)    f.uwbNode.value    = u.nodeId ?? ''
    if (f.uwbLocalX)  f.uwbLocalX.value  = l.x ?? 0
    if (f.uwbLocalY)  f.uwbLocalY.value  = l.y ?? 0
    if (f.uwbLocalZ)  f.uwbLocalZ.value  = l.z ?? 0
    if (f.uwbNetwork) f.uwbNetwork.value = u.network ?? ''
  }
  // Anker-Felder in state.uwb übernehmen (nur wenn Typ uwb_anchor). Erhält übrige
  // state.uwb-Felder (aus dem State-JSON).
  _mergeAnchorFields(state) {
    if ((this.typeSelect?.value || '').toLowerCase() !== 'uwb_anchor') return
    const f = this.editorForm
    const nodeId = parseInt(String(f.uwbNode?.value ?? '').trim(), 10)
    const uwb = { ...(state.uwb || {}) }
    if (Number.isFinite(nodeId)) uwb.nodeId = nodeId
    uwb.local = {
      x: parseNum(f.uwbLocalX?.value) || 0,
      y: parseNum(f.uwbLocalY?.value) || 0,
      z: parseNum(f.uwbLocalZ?.value) || 0
    }
    const net = String(f.uwbNetwork?.value ?? '').trim()
    if (net) uwb.network = net; else delete uwb.network
    state.uwb = uwb
  }

  // Auftrag-/Call-Sektion (Aufgabe + Belohnung) je nach Typ ein-/ausblenden.
  // ── Sammelobjekt ───────────────────────────────────────────────────────

  _fillContainerFields(obj) {
    const f = this.editorForm
    if (!f.isContainer) return
    const cfg = containerConfig(obj)
    f.isContainer.checked = !!cfg
    f.containerBadge.value = cfg?.badge || 'both'
    f.containerView.value = cfg?.view || 'placed'
    f.containerExpanded.checked = !!cfg?.expanded
    f.containerLoad.value = cfg?.load || 'always'
    f.heading.value = Number.isFinite(Number(obj?.heading)) ? String(Number(obj.heading)) : '0'
    this._updateContainerFieldsVisible()

    // „Enthalten in": nur bei einem Kind. Relativ (mit Versatz) oder mit
    // eigener Lage — im zweiten Fall bleiben die Versatzfelder leer und
    // werden nicht mitgeschickt.
    const pid = parentIdOf(obj)
    const parent = pid ? this.ajna.getObjectById?.(pid) : null
    const local = obj?.local && typeof obj.local === 'object' ? obj.local : null
    this._editingLocal = !!(pid && local)
    if (this.parentFields) {
      this.parentFields.hidden = !pid
      const nameEl = this.parentFields.querySelector('[data-role="parent-name"]')
      if (nameEl) nameEl.textContent = parent ? (parent.name || parent.id) : (pid ? t('(nicht sichtbar)') : '')
      for (const [k, v] of [['localEast', local?.east], ['localNorth', local?.north], ['localUp', local?.up], ['localHeading', local?.heading]]) {
        if (!f[k]) continue
        f[k].value = local ? String(Number(v) || 0) : ''
        f[k].disabled = !local
        f[k].placeholder = local ? '' : t('eigene Lage')
      }
    }
  }

  _updateContainerFieldsVisible() {
    const on = !!this.editorForm.isContainer?.checked
    if (this.containerFields) this.containerFields.hidden = !on
    // The heading also turns objects that are anchored to a marker.
    if (this.headingField) this.headingField.hidden = !on && this.markerAnchorFields?.hidden !== false
  }

  /** Was vom Sammelobjekt-Abschnitt in den Datensatz geht. */
  _containerFromForm() {
    const f = this.editorForm
    const out = {}
    if (!f.isContainer) return out
    out.heading = parseNum(f.heading.value) || 0
    out.container = f.isContainer.checked
      ? { badge: f.containerBadge.value, view: f.containerView.value, expanded: !!f.containerExpanded.checked, load: f.containerLoad.value }
      : null
    if (this._editingLocal) {
      out.local = {
        east: parseNum(f.localEast.value) || 0, north: parseNum(f.localNorth.value) || 0,
        up: parseNum(f.localUp.value) || 0, heading: parseNum(f.localHeading.value) || 0,
      }
    }
    return out
  }

  _updateCallSectionVisible() {
    const isCall = (this.typeSelect?.value || '').toLowerCase() === 'call'
    if (this.callFields) this.callFields.hidden = !isCall
    const knopf = this.editorOverlay?.querySelector('[data-action="quest-editor"]')
    if (knopf) knopf.hidden = !this.onQuestEditor
  }
  // Der Auftrags-Abschnitt zeigt nur noch, WORAN man ist — bearbeitet wird im
  // Auftrags-Fenster. Belohnungen sind keine Zahl, sondern treuhänderisch
  // gebundene Gegenstände; gesetzt werden sie ausschliesslich vom Server.
  _fillCallFields(obj) {
    const c = obj?.state?.call || {}
    const info = this.editorOverlay?.querySelector('[data-role="call-reward-info"]')
    if (!info) return
    const n = Array.isArray(c.rewardItems) ? c.rewardItems.length : 0
    const req = Array.isArray(c.requiresItems) ? c.requiresItems.length : 0
    info.textContent = n
      ? `Hinterlegt: ${n} Gegenstand/Gegenstände${req ? `, gefordert: ${req}` : ''} · Status: ${c.status || 'open'}`
      : t('Noch nicht ausgeschrieben.')
  }

  // `state.call` gehört dem Auftrags-Fenster und dem Server.
  //
  // Hier stand einmal ein Merge, der `state.call` aus den Editor-Feldern NEU
  // AUFBAUTE und dabei alles verwarf, was nicht im Formular stand — Kurztext,
  // Ort, Frist, Nachweis, Karma, Prüfgruppe, Sichtbarkeits-Wartezeit. Ein
  // beiläufiges „Speichern" im Objekt-Editor löschte damit die halbe
  // Ausschreibung. Seit die Felder nur noch im Auftrags-Fenster stehen, ist die
  // richtige Antwort: nichts anfassen.
  _mergeCallFields(state) {
    if ((this.typeSelect?.value || '').toLowerCase() !== 'call') return
    const id = this.editorForm?.objectId?.value
    const owned = (id && this.ajna?.getObjectById?.(id)?.state?.call) || state.call
    if (owned && typeof owned === 'object') state.call = owned
    else if (!state.call) state.call = { status: 'open' }
  }

  // Modell-Feld aus einem gltf-Wert füllen: lokales Modell → Dropdown, sonst
  // (externe URL / nicht-Standard-Pfad) → „Externe URL…" + URL-Feld.
  _setModelField(gltf) {
    const f = this.editorForm
    const file = gltf ? gltf.split(/[?#]/)[0].split('/').pop() : ''
    if (!gltf) { f.gltfSelect.value = ''; f.gltfUrl.value = '' }
    else if (LOCAL_MODELS.includes(file) && gltf === '/models/' + file) { f.gltfSelect.value = file; f.gltfUrl.value = '' }
    else { f.gltfSelect.value = '__url__'; f.gltfUrl.value = gltf }
    this._updateModelUrlVisibility()
  }

  // URL-Feld nur bei „Externe URL…" zeigen; Eingabe nur bei aktivem Toggle.
  _updateModelUrlVisibility() {
    const f = this.editorForm
    const isUrl = f.gltfSelect.value === '__url__'
    const allow = this._allowExt()
    const label = this.editorOverlay?.querySelector('#gltfUrlLabel')
    f.gltfUrl.hidden = !isUrl
    if (label) label.hidden = !isUrl
    f.gltfUrl.disabled = isUrl && !allow
    f.gltfUrl.placeholder = (isUrl && !allow)
      ? t('Externe URLs sind oben ausgeschaltet.')
      : 'https://…/modell.glb'
  }

  _wireEditorModal() {
    this.editorOverlay?.querySelector('#editorCloseBtn')?.addEventListener('click', () => this._closeEditor())
    // Nur ein echter Klick DANEBEN schließt — ein Zug, der im Fenster
    // beginnt (Text markieren), gehört dem Fenster. Siehe core/klickDaneben.js.
    if (this.editorOverlay) klickDaneben(this.editorOverlay, () => this._closeEditor())
    this.editorForm?.gltfSelect?.addEventListener('change', () => this._updateModelUrlVisibility())
    // Typwechsel wendet Default-Symbol/Aktionen nur bei NEUEN Objekten an, damit
    // ein Umtypisieren eines bestehenden Objekts dessen State nicht überschreibt.
    this.typeSelect?.addEventListener('change', () => {
      if (!this.editorForm.objectId.value) this._applyTypeDefaults(this.typeSelect.value)
      this._updateAnchorSectionVisible()
      this._updateCallSectionVisible()
    })
  }

  _openEditor()  { if (this.editorOverlay) this.editorOverlay.hidden = false }
  _closeEditor() { closeInfoHint(); if (this.editorOverlay) this.editorOverlay.hidden = true }

  /**
   * Objekt-ID in der Kopfzeile zeigen. Bei mehreren Servern ist es die
   * zusammengesetzte Form („<server>:<id>") — genau die braucht man, um ein
   * Objekt zwischen Ansichten, Log und Datenbank wiederzufinden. Klick kopiert.
   * @param {string} id  leer = neues Objekt, dann ausblenden
   */
  _zeigeObjektId(id) {
    const el = this.container?.querySelector('[data-role="objid"]')
    if (!el) return
    el.textContent = id || ''
    el.hidden = !id
    if (!id || el._verdrahtet) return
    el._verdrahtet = true
    el.addEventListener('click', () => {
      const text = el.textContent || ''
      if (!text) return
      navigator.clipboard?.writeText(text)
        .then(() => this.setStatus(t('Objekt-ID kopiert')))
        .catch(() => {})
    })
  }

  // Baut das appearance-Objekt aus den Editor-Feldern (Merge mit dem Bestand,
  // damit shape/ar/… erhalten bleiben). Leere Felder entfernen den Schlüssel.
  _appearanceFromForm() {
    const f = this.editorForm
    const ap = { ...(this._editingAppearance || {}) }
    // 3D-Modell
    const sv = f.gltfSelect.value
    let gltf = ''
    if (sv === '__url__') gltf = this._allowExt() ? f.gltfUrl.value.trim() : ''
    else if (sv) gltf = '/models/' + sv
    if (gltf) ap.gltf = gltf; else delete ap.gltf
    // Symbol
    const emoji = (f.emoji.value || '').trim()
    if (emoji) ap.emoji = emoji; else delete ap.emoji
    // Farbe (nur wenn aktiviert)
    if (f.colorOn.checked) ap.color = f.color.value
    else delete ap.color
    // Größe (Skalar; wirkt über GameObject.#normalizeModelSize)
    const scale = parseNum(f.scale.value)
    if (Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 1e-6) ap.scale = scale
    else delete ap.scale
    return ap
  }

  fillEditor(obj) {
    this.onEditorActivate?.()
    const f = this.editorForm
    f.objectId.value = obj.id
    this._zeigeObjektId(obj.id)
    f.name.value = obj.name || ''
    this._setTypeField(obj.type)
    // UWB-Anker brauchen mehr Nachkommastellen (cm-Genauigkeit ≈ 8 Stellen).
    const isAnchor = (obj.type || '').toLowerCase() === 'uwb_anchor'
    f.lat.value = (obj.lat ?? 0).toFixed(isAnchor ? 8 : 6)
    f.lon.value = (obj.lon ?? 0).toFixed(isAnchor ? 8 : 6)
    f.altitude.value = (obj.altitude ?? 0).toFixed(isAnchor ? 3 : 2)
    f.altitude_ref.value = obj.state?.altitude_ref === 'msl' ? 'msl' : 'ground'
    if (f.portable) f.portable.checked = !!obj.state?.portable
    const ap = obj.appearance || {}
    f.emoji.value = typeof ap.emoji === 'string' ? ap.emoji : ''
    const hasColor = typeof ap.color === 'string' && ap.color
    f.colorOn.checked = !!hasColor
    f.color.value = hasColor ? ap.color : '#888888'
    f.scale.value = Number(ap.scale) || 1
    const rad2deg = r => Math.round((Number(r) || 0) * 180 / Math.PI)
    f.rotX.value = rad2deg(obj.rotation?.x)
    f.rotY.value = rad2deg(obj.rotation?.y)
    f.rotZ.value = rad2deg(obj.rotation?.z)
    this._setModelField(typeof ap.gltf === 'string' ? ap.gltf : '')
    f.stateJson.value = JSON.stringify(obj.state || {}, null, 2)   // voller State, editierbar
    this._renderMarkerAnchor()
    this._fillAnchorFields(obj)
    this._updateAnchorSectionVisible()
    this._fillCallFields(obj)
    this._updateCallSectionVisible()
    this._fillContainerFields(obj)
    this._editingAppearance = { ...ap }
    const isCall = (obj.type || '').toLowerCase() === 'call'
    if (this.editorTitle) this.editorTitle.textContent = isAnchor ? t('UWB-Anker bearbeiten') : isCall ? t('Auftrag bearbeiten') : t('Objekt bearbeiten')
    this._openEditor()
  }

  /**
   * Bereitet den Editor für ein NEUES Objekt an gegebenen Koordinaten vor und
   * öffnet das Modal. objectId leer (Submit → createObject). Owner setzt der
   * Server. Neue Objekte bekommen eine Zufallsfarbe (untexturierte Modelle).
   */
  startNewObjectAt(lat, lon, altitude = 0) {
    this.onEditorActivate?.()
    if (!this.ajna.isLoggedIn()) { this.setStatus(t('Zum Anlegen bitte anmelden.')); return }
    const f = this.editorForm
    f.objectId.value = ''
    this._zeigeObjektId('')
    f.name.value = ''
    this._setTypeField('default')
    f.lat.value = lat.toFixed(6)
    f.lon.value = lon.toFixed(6)
    f.altitude.value = (altitude ?? 0).toFixed(2)
    f.altitude_ref.value = 'ground'
    if (f.portable) f.portable.checked = false
    f.emoji.value = ''
    f.colorOn.checked = true
    f.color.value = randomHexColor()
    f.scale.value = 1
    f.rotX.value = 0; f.rotY.value = 0; f.rotZ.value = 0
    this._setModelField('')
    f.stateJson.value = '{}'
    this._renderMarkerAnchor()
    this._fillAnchorFields({})
    this._updateAnchorSectionVisible()
    this._fillCallFields({})
    this._updateCallSectionVisible()
    this._fillContainerFields({})
    this._editingAppearance = {}
    if (this.editorTitle) this.editorTitle.textContent = t('Neues Objekt')
    this._openEditor()
    f.name.focus()
    this.setStatus(`Neues Objekt @ ${lat.toFixed(5)}, ${lon.toFixed(5)}`)
  }
}

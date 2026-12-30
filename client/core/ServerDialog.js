// Modal-Dialog für die Server-Verwaltung.
//
// Zwei Bereiche:
//   - "Bekannte Server": pro Eintrag Login/Logout, Connect/Disconnect,
//     Default-Stern, Umbenennen, Entfernen.
//   - "Server hinzufügen": Formular URL + Label.
//
// Visuell an GroupDialog/PermissionDialog angelehnt — gemeinsamer
// dunkler Stil mit eigenem CSS-Scope (Klassen-Präfix `ajna-sd-`).
//
// Die Dialog-Daten kommen ausschließlich aus AjnaManager.getServers();
// State-Änderungen (Login, Connect, Add, Remove) feuern via
// `onServersChanged` ein Re-Render. Kein eigenes State-Caching.
//
// Ausnahme: die Standort-Freigabe pro Server kommt aus PrivacyPolicy
// (gerätelokal, nicht vom Server) — sie steht hier, weil man sie beim Blick auf
// „welchen Servern bin ich verbunden?" bewertet, nicht in einem Extra-Dialog.

import { privacy } from './PrivacyPolicy.js'
import { t } from './i18n.js'
import { klickDaneben } from './klickDaneben.js'
import { infoHint, closeInfoHint } from './InfoHint.js'

export class ServerDialog {
  /**
   * @param {{ajna: import('./AjnaManager.js').AjnaManager}} opts
   */
  constructor({ ajna, onDetails = null } = {}) {
    this.ajna = ajna
    // „Details …" öffnet das Server-Profil (ServerProfile.js). Ohne
    // Verdrahtung bleibt der Knopf wirkungslos — die Liste funktioniert weiter.
    this.onDetails = onDetails
    this._backdrop = null
    this._status = ''
    this._statusKind = ''
    // serverId → 'pending'|'confirmed'|'unreachable' — Ergebnis der
    // Server-Verifikation (authRefresh), für genaue „eingeloggt"-Badges.
    this._verify = new Map()
    this._injectStyles()
    this._unsubServers = this.ajna.onServersChanged(() => {
      if (!this._backdrop) return
      // Debounce: Auth-/Server-Events kommen in Schüben (z. B. Token-Save nach
      // authRefresh) — pro Schub EIN Re-Render statt Render-Sturm.
      clearTimeout(this._renderT)
      this._renderT = setTimeout(() => { if (this._backdrop) this._render() }, 100)
    })
  }

  open() {
    if (this._backdrop) return
    this._verify.clear()   // pro Öffnen EINMAL frisch verifizieren (siehe _verifySessions)
    this._mount()
    this._render()
  }

  close() {
    // Das Popup hängt an document.body, nicht am Dialog — ohne das bliebe es
    // nach dem Schließen frei schwebend stehen.
    closeInfoHint()
    this._backdrop?.remove()
    this._backdrop = null
  }

  dispose() {
    this._privacyUnsub?.()
    this._privacyUnsub = null
    this.close()
    this._unsubServers?.()
  }

  // ===================================================================
  //  Layout
  // ===================================================================

  _mount() {
    const bd = document.createElement('div')
    bd.className = 'ajna-sd-backdrop'
    klickDaneben(bd, () => this.close())

    const dlg = document.createElement('div')
    dlg.className = 'ajna-sd-dialog ui-sheet'
    dlg.setAttribute('role', 'dialog')
    dlg.innerHTML = `
      <div class="ui-head">
        <h3>${t('Server')}</h3>
        <button type="button" class="sd-close" aria-label="${t('Schließen')}">✕</button>
      </div>

      <div class="sd-status" data-role="status"></div>

      <h4>Bekannte Server</h4>
      <div class="sd-list" data-role="list"></div>

      <h4>Server hinzufügen</h4>
      <form class="sd-add-form" autocomplete="off">
        <input type="url"  name="url"   placeholder="http://server.example:8090" required>
        <input type="text" name="label" placeholder="${t('Label (optional)')}">
        <button type="submit">Hinzufügen</button>
      </form>
    `
    dlg.querySelector('.sd-close').addEventListener('click', () => this.close())
    dlg.querySelector('.sd-add-form').addEventListener('submit', ev => this._handleAdd(ev))

    bd.appendChild(dlg)
    document.body.appendChild(bd)
    this._backdrop = bd
  }

  _setStatus(text, kind = '') {
    this._status = text
    this._statusKind = kind
    const el = this._backdrop?.querySelector('[data-role="status"]')
    if (el) {
      el.textContent = text
      el.className = `sd-status ${kind}`
    }
  }

  _render() {
    if (!this._backdrop) return
    // Ein Re-Render ersetzt die Zeilen samt ℹ️-Buttons — ein offenes Popup
    // gehörte danach zu einem Button, den es nicht mehr gibt.
    closeInfoHint()
    const list = this._backdrop.querySelector('[data-role="list"]')
    list.innerHTML = ''

    const servers = this.ajna.getServers()
    if (servers.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'sd-empty'
      empty.textContent = 'keine Server konfiguriert'
      list.appendChild(empty)
      return
    }

    for (const s of servers) list.appendChild(this._renderServerRow(s))

    // „eingeloggt"-Server gegen den Server verifizieren (authRefresh) und die
    // Badges nachziehen — sonst zeigt ein unerreichbarer Server fälschlich
    // „eingeloggt" (isLoggedIn ist nur ein lokaler Token-Check).
    this._verifySessions(servers)
  }

  // serverId → Badge-Container aktuell halten (ohne die ganze Zeile/Formulare
  // neu zu rendern, damit z. B. ein offenes Login-Feld erhalten bleibt).
  _fillBadges(badges, s) {
    badges.innerHTML = ''
    const add = (cls, text, title) => {
      const b = document.createElement('span')
      b.className = `sd-badge ${cls}`
      b.textContent = text
      if (title) b.title = title
      badges.appendChild(b)
    }
    if (s.isDefault) add('default', 'Standard', t('Standard-Server — neue Objekte landen hier.'))
    if (s.isConnected) add('online', 'verbunden', t('Angemeldet, Live-Verbindung steht.'))
    // ABGELAUFEN IST NICHT „NIE ANGEMELDET". Beides ist nicht eingeloggt, aber
    // nur eines ist eine Auskunft — eine leere Zeile liess den Nutzer rätseln,
    // warum nichts zu sehen ist, obwohl er sich angemeldet hatte.
    if (!s.isLoggedIn && s.sessionState === 'expired') {
      add('warn', t('abgelaufen'), t('Die Anmeldung ist abgelaufen.') + ' '
        + t('Über „Einstellungen → Zugang" neu anmelden.'))
    }
    if (s.isLoggedIn && !s.isConnected) {
      const v = this._verify.get(s.id)
      if (v === 'unreachable') {
        add('warn', t('Token (offline)'), t('Zugang liegt lokal vor, der Server hat ihn nicht bestätigt.') + ' '
          + '(nicht erreichbar oder Timeout). Über „Verbinden" erneut versuchen.')
      } else if (v === 'confirmed') {
        add('idle', 'eingeloggt', t('Angemeldet, aber ohne Live-Verbindung.') + ' '
          + '„Verbinden" baut sie auf.')
      } else {
        // undefined | 'pending' — lokal gültig, Server-Check läuft noch.
        add('idle', v === 'pending' ? 'eingeloggt …' : 'eingeloggt', t('Gültiges Token (lokal).') + ' '
          + t('Wird gegen den Server verifiziert …'))
      }
    }
  }

  _verifySessions(servers) {
    for (const s of servers) {
      if (!(s.isLoggedIn && !s.isConnected)) continue   // nur die „eingeloggt"-Fälle
      // SCHLEIFENSCHUTZ: pro Dialog-Öffnung nur EINMAL je Server verifizieren.
      // Jedes _render() rief sonst erneut authRefresh → Token-Save → servers-
      // Changed → _render → … (Endlosschleife; open() leert _verify wieder).
      const v = this._verify.get(s.id)
      if (v === 'confirmed' || v === 'unreachable' || v === 'pending') continue
      this._verify.set(s.id, 'pending')
      this.ajna.verifyServerSession(s.id).then(status => {
        // 'revoked'/'logged-out' → Token weg; AjnaManager feuert onServersChanged
        // → _render() zieht alles neu (Login-Status hat sich geändert).
        if (status === 'revoked' || status === 'logged-out') { this._verify.delete(s.id); return }
        this._verify.set(s.id, status)        // 'confirmed' | 'unreachable'
        this._updateRowBadges(s)
      }).catch(() => {})
    }
  }

  _updateRowBadges(s) {
    const list = this._backdrop?.querySelector('[data-role="list"]')
    const row = list && Array.from(list.children).find(r => r.dataset?.serverId === s.id)
    if (row) this._fillBadges(row.querySelector('.sd-badges'), s)
  }

  _renderServerRow(s) {
    const row = document.createElement('div')
    row.className = 'sd-server-row'
    if (s.isDefault) row.classList.add('default')

    const userLabel = s.isLoggedIn
      ? (s.currentUser?.email || s.currentUser?.name || '(eingeloggt)')
      : '(ausgeloggt)'

    row.innerHTML = `
      <div class="sd-server-info">
        <div class="sd-server-head">
          <strong class="sd-label"></strong>
          <span class="sd-badges"></span>
        </div>
        <div class="sd-server-url"></div>
        <div class="sd-server-meta"></div>
      </div>
      <div class="sd-server-actions">
        <div class="sd-login-row" style="display:none">
          <input type="email"    class="sd-login-email"    placeholder="E-Mail">
          <input type="password" class="sd-login-password" placeholder="Passwort">
          <button class="sd-login-submit">OK</button>
          <button class="sd-login-cancel">Abbrechen</button>
        </div>
        <div class="sd-action-row">
          <button class="sd-login-toggle">${s.isLoggedIn ? 'Logout' : 'Login'}</button>
          <button class="sd-connect-toggle" ${s.isLoggedIn ? '' : 'disabled'}>${s.isConnected ? 'Trennen' : 'Verbinden'}</button>
          <button class="sd-default" ${s.isDefault || !s.isLoggedIn ? 'hidden' : ''}>Als Standard</button>
          <button class="sd-details">Details …</button>
        </div>
      </div>
    `
    row.querySelector('.sd-label').textContent = s.label
    row.querySelector('.sd-server-url').textContent = s.url
    row.querySelector('.sd-server-meta').textContent = `User: ${userLabel}`

    row.dataset.serverId = s.id
    this._fillBadges(row.querySelector('.sd-badges'), s)

    // Standort-Freigabe, Umbenennen, Standard und Entfernen stehen im
    // Server-Profil (ServerProfile.js). Hier bleibt, was man häufig tut —
    // sonst trug jede Zeile fünf Knöpfe und ein Formular.
    row.querySelector('.sd-details').addEventListener('click', () => this.onDetails?.(s.id))
    // Eine Stufenänderung im Profil betrifft die Abzeichen hier.
    this._privacyUnsub ||= privacy.onChange(() => { if (this._backdrop) this._render() })

    const loginRow = row.querySelector('.sd-login-row')
    const actionRow = row.querySelector('.sd-action-row')
    row.querySelector('.sd-login-toggle').addEventListener('click', () => {
      if (s.isLoggedIn) {
        this.ajna.logoutFromServer(s.id)
        this._setStatus(`Ausgeloggt: ${s.label}`)
      } else {
        loginRow.style.display = 'flex'
        actionRow.style.display = 'none'
        loginRow.querySelector('.sd-login-email').focus()
      }
    })
    row.querySelector('.sd-login-cancel').addEventListener('click', () => {
      loginRow.style.display = 'none'
      actionRow.style.display = 'flex'
    })
    row.querySelector('.sd-login-submit').addEventListener('click', async () => {
      const email = loginRow.querySelector('.sd-login-email').value.trim()
      const pw    = loginRow.querySelector('.sd-login-password').value
      if (!email || !pw) {
        this._setStatus(t('E-Mail und Passwort erforderlich'), 'error')
        return
      }
      try {
        await this.ajna.loginToServer(s.id, email, pw)
        this._setStatus(`Eingeloggt: ${s.label}`)
        // Nach erfolgreichem Login direkt connecten — sonst sieht der
        // User keine Daten von diesem Server.
        try { await this.ajna.connectServer(s.id) }
        catch (err) {
          this._setStatus(`Login ok, Verbinden fehlgeschlagen: ${err?.message || err}`, 'error')
        }
      } catch (err) {
        this._setStatus(`Login fehlgeschlagen: ${err?.message || err}`, 'error')
      }
    })

    // Neue Objekte landen auf dem Standard-Server — der Knopf dazu stand nur im
    // Profil und wurde nicht gefunden (09.12.2026); hier ist er sichtbar.
    row.querySelector('.sd-default').addEventListener('click', () => {
      try { this.ajna.setDefaultServer(s.id); this._setStatus(`Standard: ${s.label}`) }
      catch (err) { this._setStatus(`Fehler: ${err?.message || err}`, 'error') }
    })
    row.querySelector('.sd-connect-toggle').addEventListener('click', async () => {
      try {
        if (s.isConnected) {
          await this.ajna.disconnectServer(s.id)
          this._setStatus(s.isDefault ? `Getrennt: ${s.label} – Standard wechseln, sonst scheitern neue Objekte` : `Getrennt: ${s.label}`)
        } else {
          await this.ajna.connectServer(s.id)
          this._setStatus(`Verbunden: ${s.label}`)
        }
      } catch (err) {
        this._setStatus(`Fehler: ${err?.message || err}`, 'error')
      }
    })

    return row
  }

  async _handleAdd(ev) {
    ev.preventDefault()
    const form = ev.currentTarget
    const url = form.url.value.trim()
    const label = form.label.value.trim() || url
    if (!url) return
    try {
      this.ajna.addServer(url, label)
      form.reset()
      this._setStatus(t('Hinzugefügt: {name}', { name: label }))
    } catch (err) {
      this._setStatus(err?.message || String(err), 'error')
    }
  }

  // ===================================================================
  //  Styles
  // ===================================================================

  _injectStyles() {
    if (document.getElementById('ajnaServerDialogStyles')) return
    const style = document.createElement('style')
    style.id = 'ajnaServerDialogStyles'
    style.textContent = `
      .ajna-sd-backdrop {
        --ui-accent: var(--ui-tech);
        position: fixed; inset: 0;
        background: var(--ui-scrim);
        z-index: 4100;
        display: flex; align-items: center; justify-content: center;
      }
      .ajna-sd-dialog {
        background: var(--ui-panel);
        color: var(--ui-ink);
        border: 1px solid var(--ui-line);
        border-radius: 4px 12px 12px 4px;
        box-shadow: 0 12px 48px var(--ui-shadow);
        font: 13.5px ui-monospace, Menlo, Consolas, monospace;
        width: 680px;
        max-width: 92vw;
        max-height: 88vh;
        overflow: auto;
        padding: 16px 18px;
      }
      .ajna-sd-dialog h4 {
        margin: 14px 0 8px;
        font-size: 13px; color: var(--ui-dim);
      }

      .ajna-sd-dialog .sd-status {
        min-height: 18px;
        font-size: 13px; color: var(--ui-dim); padding: 4px 0;
      }
      .ajna-sd-dialog .sd-status.error { color: var(--ui-bad); }

      .ajna-sd-dialog .sd-empty {
        font-size: 13px; color: var(--ui-dim); font-style: italic;
        padding: 6px 10px;
      }

      .ajna-sd-dialog .sd-server-row {
        background: var(--ui-panel);
        border-radius: 4px 12px 12px 4px;
        padding: 10px 12px;
        margin-bottom: 8px;
        border-left: 5px solid var(--ui-line);
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 10px;
      }
      .ajna-sd-dialog .sd-server-row.default { border-left-color: var(--ui-accent); }

      .ajna-sd-dialog .sd-server-head {
        display: flex; align-items: center; gap: 8px;
        margin-bottom: 4px;
      }
      .ajna-sd-dialog .sd-label { font-size: 14px; color: var(--ui-ink); }
      .ajna-sd-dialog .sd-server-url {
        font-size: 13px; color: var(--ui-info); word-break: break-all;
        margin-bottom: 2px;
      }
      .ajna-sd-dialog .sd-server-meta { font-size: 13px; color: var(--ui-dim); }

      .ajna-sd-dialog .sd-badge {
        display: inline-block;
        font-size: 12.5px;
        padding: 1px 6px;
        border-radius: 4px 12px 12px 4px;
        border: 1px solid var(--ui-line);
        color: var(--ui-dim);
      }
      .ajna-sd-dialog .sd-badge.default { color: var(--ui-accent); border-color: var(--ui-warn); }
      .ajna-sd-dialog .sd-badge.online  { color: var(--ui-info); border-color: var(--ui-info); }
      .ajna-sd-dialog .sd-badge.idle    { color: var(--ui-warn); border-color: var(--ui-warn); }
      .ajna-sd-dialog .sd-badge.warn    { color: var(--ui-warn); border-color: var(--ui-warn); }

      .ajna-sd-dialog .sd-server-actions {
        flex: 1 1 200px;
      }
      .ajna-sd-dialog .sd-action-row,
      .ajna-sd-dialog .sd-login-row {
        display: flex; flex-wrap: wrap; gap: 4px;
        justify-content: flex-end;
      }
      .ajna-sd-dialog .sd-action-row button,
      .ajna-sd-dialog .sd-login-row button {
        background: var(--ui-accent); color: var(--ui-on);
        border: none; border-radius: 20px; min-height: 40px;
        padding: 4px 14px; cursor: pointer;
        font: inherit;
      }
      .ajna-sd-dialog .sd-action-row button:hover,
      .ajna-sd-dialog .sd-login-row button:hover { background: var(--ui-accent); color: var(--ui-on); }
      .ajna-sd-dialog .sd-action-row button:disabled,
      .ajna-sd-dialog .sd-login-row button:disabled {
        background: var(--ui-raised); color: var(--ui-dim); cursor: not-allowed;
      }
      .ajna-sd-dialog .sd-action-row button.danger { background: var(--ui-danger); color: var(--ui-on-danger); }
      .ajna-sd-dialog .sd-action-row button.danger:hover { background: var(--ui-danger); color: var(--ui-on-danger); }

      .ajna-sd-dialog .sd-login-row input {
        flex: 1; min-width: 100px;
        background: var(--ui-field); color: var(--ui-ink);
        border: 1px solid var(--ui-line); border-radius: 10px; min-height: 40px;
        padding: 4px 8px; font: inherit;
      }

      .ajna-sd-dialog .sd-add-form {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
        gap: 6px;
      }
      .ajna-sd-dialog .sd-add-form input {
        background: var(--ui-field); color: var(--ui-ink);
        border: 1px solid var(--ui-line); border-radius: 10px; min-height: 40px;
        padding: 6px 10px; font: inherit;
      }
      .ajna-sd-dialog .sd-add-form button {
        background: var(--ui-accent); color: var(--ui-on);
        border: none; border-radius: 20px; min-height: 40px;
        padding: 4px 14px; cursor: pointer;
        font: inherit;
      }
      .ajna-sd-dialog .sd-add-form button:hover { background: var(--ui-accent); color: var(--ui-on); }
    `
    document.head.appendChild(style)
  }
}

/// <reference path="../pb_data/types.d.ts" />

// =====================================================================
// Ajna — PocketBase JS-Hooks
//
// Enthält:
//   - Owner-Auto-Set beim Anlegen eines Objekts
//   - Default-ACEs aus users.default_permissions beim Anlegen anwenden
//   - Cache-Invalidation für effective_permissions auf:
//       * object_permissions create/update/delete
//       * groups update/delete
//       * objects create (für Owner-Defaults)
//   - POST /api/objects/{id}/interact: ephemerer Aktions-Broadcast über
//     den Subscriptions-Broker (kein DB-Write für den Trigger selbst)
//
// Permission-Logik lebt in permissions.js — wird im Handler via require()
// geladen, weil der Goja-VM-Pool keine Modul-Scope-Variablen zwischen
// Boot und Hook-Aufruf teilt.
// =====================================================================


// ---------------------------------------------------------------------
// Owner setzen, wenn ein neues Objekt angelegt wird (BEFORE)
// ---------------------------------------------------------------------
onRecordCreateRequest((e) => {
  const user = e.auth
  // Superuser sind keine users-Datensätze: Ihre ID als owner wäre eine
  // ungültige Relation, und der Datensatz scheiterte still (gemessen: leere
  // 200-Antwort, weil ein späterer Hook den Fehler schluckte). Die Verwaltung
  // gibt den owner ausdrücklich mit (Migration, Demo-Daten) oder lässt ihn leer.
  const istSuper = !!(user && user.collection && user.collection().name === "_superusers")
  if (user && !istSuper) {
    e.record.set("owner", user.id)
  }
  e.next()
}, "objects")


// ---------------------------------------------------------------------
// state.source DURCHSETZEN (BEFORE, objects create+update).
//
// Bis hierher war `state.source` eine Selbstauskunft, die der Client nur noch
// sichtbar machte. Jetzt weist der Server sie ab: Ein Source-Name gehört dem
// Konto, das ihn per Manifest registriert hat — wer ein Objekt unter fremdem
// Namen anlegen will, bekommt 403.
//
// BEWUSST ERLAUBT bleibt ein Name, den NIEMAND registriert hat. Sonst müssten
// Agents ihr Manifest vor dem ersten Objekt veröffentlichen, und Agents ohne
// Manifest könnten gar nichts mehr schreiben — eine Verhaltensänderung, die
// bestehende Installationen bricht, ohne einen Angriff zu verhindern: einen
// unbeanspruchten Namen zu nutzen ist keine Täuschung. Solche Objekte zeigt
// der Client als „Quelle nicht registriert“.
//
// Verglichen wird gegen den OWNER des Datensatzes, nicht gegen den Aufrufer:
// Wer fremde Objekte bearbeiten darf (`edit`), ändert damit nichts an deren
// Herkunft — sie bleibt die des Eigentümers.
// ---------------------------------------------------------------------
function pruefeQuellenanspruch(e) {
  try {
    // JSON-Felder kommen im JSVM je nach Pfad als Objekt, als STRING oder als
    // Byte-Array an — `parseState` deckt alle drei ab. Meine erste Fassung
    // prüfte nur auf Objekt und ließ dadurch JEDE Behauptung durch: der Hook
    // lief, fand `source` aber nie.
    const { parseState } = require(`${__hooks}/quests.js`)
    const src = parseState(e.record).source
    if (src && typeof src === "string") {
      // EINE UNVERAENDERTE QUELLE IST KEIN ANSPRUCH.
      //
      // Der Hook soll verhindern, dass jemand ein Objekt unter FREMDEM Namen
      // anlegt oder ihm einen fremden Namen verpasst. Stand der Name schon
      // vorher da, behauptet diese Aenderung nichts Neues.
      //
      // OHNE DIESE AUSNAHME FRIERT BEUTE EIN: Aufnehmen uebertraegt den Besitz
      // ("Loot: Eigentum uebergeht auf den Sammler"), der Vergleich unten laeuft
      // aber gegen den Besitzer des Datensatzes. Ein aufgehobenes Agent-Objekt
      // gehoerte danach dem Spieler, trug aber weiter die Quelle des Agenten —
      // und JEDE weitere Aenderung scheiterte mit 403. Gemeldet als „ich kann
      // die Adress-Lupe nicht verschieben"; es betrifft jede Beute mit `source`.
      // Dass es nicht frueher auffiel, liegt daran, dass `/pickup` und `/place`
      // ueber $app.save() gehen und diesen Request-Hook gar nicht ausloesen.
      let vorher = null
      try { vorher = parseState($app.findRecordById("objects", e.record.id)).source }
      catch (err) { vorher = null }   // CREATE: es gibt kein Vorher
      if (vorher === src) { e.next(); return }

      // Auf CREATE setzt der Owner-Hook oben bereits `owner`; als Netz der
      // Aufrufer, falls die Reihenfolge einmal wechselt.
      const owner = e.record.get("owner") || (e.auth ? e.auth.id : "")
      // WER HAELT DEN NAMEN? Der AELTESTE Eintrag, nicht der erstbeste — und
      // seine Delegierten. Die Regel steht in sources.js, weil der Realtime-
      // Wächter (`agent:<source>`) dieselbe Frage stellt; zwei Stellen, die
      // dieselbe Frage verschieden beantworten, sind schlimmer als eine
      // falsche Antwort.
      //
      // DELEGATION GILT AUCH HIER, NICHT NUR IN DER ANZEIGE: Der Client liess
      // ein delegiertes Konto bereits als echt durchgehen und riet in seiner
      // Warnung ausdruecklich dazu ("trage <id> bei delegates ein") — der
      // Server wies dessen Objekte aber weiter ab. Eintragen kann sie nur der
      // Namensinhaber selbst (updateRule), die Vertrauenskette bleibt bei ihm.
      const { mayActForSource } = require(`${__hooks}/sources.js`)
      if (!mayActForSource(src, owner)) {
        throw new ForbiddenError(
          `Die Quelle "${src}" gehört einem anderen Konto. `
          + `Registriere einen eigenen Namen über das Agent-Manifest.`)
      }
    }
  } catch (err) {
    if (err instanceof ForbiddenError) throw err
    console.log("[objects.source] " + (err && err.message ? err.message : err))
  }
  e.next()
}
onRecordCreateRequest(pruefeQuellenanspruch, "objects")
onRecordUpdateRequest(pruefeQuellenanspruch, "objects")


// ---------------------------------------------------------------------
// Anwesenheits-Objekte (`type: "player"`): Identität EINSTEMPELN (BEFORE).
//
// Ein Spieler wird in der Welt durch ein gewöhnliches Objekt vertreten. Das ist
// Absicht — so läuft er durch dieselben Rechte, dieselbe Realtime-Verteilung
// und dieselbe Darstellung wie alles andere, ohne einen zweiten Weg neben den
// Objekten.
//
// WAS DER CLIENT NICHT SELBST SCHREIBEN DARF:
//   • `state.name`  — Anzeigename. Sonst könnte sich jeder als jemand anders
//     ausgeben; das Schild über dem Kopf wäre wertlos.
//   • `state.karma` — Karma ist serverseitig geführt (siehe karma.js) und
//     genau deshalb etwas wert. Ein selbst gesetztes Karma wäre eine Behauptung.
//   • `owner`       — sonst legte jemand eine Anwesenheit FÜR einen anderen an.
//
// Fremde Konten sind nicht lesbar (die users-Regeln geben nur den eigenen
// Datensatz heraus). Ohne dieses Einstempeln müsste der Betrachter den Namen
// also entweder erraten oder dem Angezeigten glauben — beides untauglich.
//
// `state.seenAt` stempelt der Server ebenfalls: Daran erkennt der Betrachter
// eine veraltete Anwesenheit („App vor zwei Stunden geschlossen") und blendet
// sie aus, statt ein Gespenst stehen zu lassen.
// ---------------------------------------------------------------------
function stampeAnwesenheit(e) {
  // Nicht-Spieler: nichts zu stempeln. Das e.next() steht AUSSERHALB des try —
  // sonst fängt das catch unten jeden Fehler der weiteren Kette (etwa eine
  // fehlgeschlagene Validierung beim Speichern), loggt ihn und antwortet dem
  // Aufrufer mit einem leeren 200, als wäre alles gut. Genau das ist passiert.
  if (e.record.get("type") !== "player") { e.next(); return }
  try {
    const { parseState } = require(`${__hooks}/quests.js`)
    const { karmaStufe, karmaPunkte } = require(`${__hooks}/karma.js`)

    const uid = e.auth ? e.auth.id : (e.record.get("owner") || "")
    if (!uid) throw new ForbiddenError("Anwesenheit braucht ein angemeldetes Konto.")

    // Superuser dürfen fremde Anwesenheiten pflegen (Aufräumen, Migration);
    // ein normales Konto vertritt nur sich selbst.
    const istSuper = !!(e.auth && e.auth.collection && e.auth.collection().name === "_superusers")
    if (!istSuper) e.record.set("owner", uid)

    const besitzer = e.record.get("owner") || uid

    // GENAU EINE Anwesenheit je Konto. Die App kann ihre Anwesenheit beim
    // Beenden nicht aufräumen (der Prozess ist einfach weg), und der Client
    // kennt beim Start nur, was er schon geladen hat — jeder Neustart legte
    // deshalb eine weitere an. Hier ist die Stelle, die alle sieht: Beim
    // Anlegen gehen die bisherigen des Kontos auf diesem Server weg.
    if (e.record.isNew()) {
      const alte = $app.findRecordsByFilter("objects",
        "type = 'player' && owner = {:o}", "", 50, 0, { o: besitzer })
      for (let i = 0; i < alte.length; i++) {
        try { $app.delete(alte[i]) } catch (err) { /* dann bleibt sie eben */ }
      }
    }

    let anzeige = ""
    try {
      const u = $app.findRecordById("users", besitzer)
      anzeige = String(u.get("username") || u.get("name") || "")
    } catch (err) { anzeige = "" }

    const st = parseState(e.record)
    st.presence = true
    st.name = anzeige
    st.karma = karmaStufe(karmaPunkte($app, besitzer))
    st.seenAt = new Date().toISOString()
    e.record.set("state", st)
  } catch (err) {
    if (err instanceof ForbiddenError) throw err
    console.log("[objects.presence] " + (err && err.message ? err.message : err))
  }
  e.next()
}
onRecordCreateRequest(stampeAnwesenheit, "objects")
onRecordUpdateRequest(stampeAnwesenheit, "objects")


// ---------------------------------------------------------------------
// `move` erlaubt nur die Lage — Arbeitspaket 2a (22.10.2026).
//
// Bis hierher war `move` ein Wort ohne Wirkung: Es stand im Vokabular,
// liess sich in jeder ACE setzen, und wer NUR `move` hatte, konnte gar
// nichts, weil `objects.updateRule` `edit` verlangte. Seit 1792900000 lässt
// die Regel `move` durch — und dieser Hook zieht die Grenze, die eine Regel
// nicht ziehen kann: Position und Drehung ja, jedes andere Feld nein.
//
// Wozu die Trennung: Ein Schwert ablegen und mitnehmen — ja; ihm höhere
// Trefferpunkte geben — nein. Wegweiser gerade ziehen (DESHALB auch die
// Drehung), Marker einer Geokodierung korrigieren, Möbel im Raumplan
// schieben: alles Fälle, in denen jemand bewegen, aber nicht umschreiben
// darf.
//
// Besitzer und `edit`-Inhaber gehen unverändert durch; der Hook greift nur,
// wenn `move` das EINZIGE Schreibrecht ist. Verglichen wird gegen den
// gespeicherten Stand, Feld für Feld; JSON-Felder über `jsonText`, weil
// sie im JSVM als Objekt, Zeichenkette oder Byte-Array ankommen.
// ---------------------------------------------------------------------
function moveNurPosition(e) {
  try {
    const user = e.auth || null
    if (!user) { e.next(); return }
    if (String(e.record.get("owner")) === String(user.id)) { e.next(); return }
    const istSuper = !!(user.collection && user.collection().name === "_superusers")
    if (istSuper) { e.next(); return }

    const { resolveEffective } = require(`${__hooks}/permissions.js`)
    const rights = (resolveEffective(user, e.record).rights || [])
    if (rights.indexOf("edit") !== -1 || rights.indexOf("owner") !== -1) { e.next(); return }
    if (rights.indexOf("move") === -1) { e.next(); return }   // die Regel lehnt ohnehin ab

    // `local` und `heading` sind die Lage eines Kindes im Sammelobjekt —
    // Bewegen heisst dort, den Versatz zu ändern. `parent` gehört NICHT dazu.
    const ERLAUBT = ["lat", "lon", "altitude", "rotation", "local", "heading"]
    const EGAL = ["id", "created", "updated"]
    const { jsonText } = require(`${__hooks}/utf8.js`)
    const alt = $app.findRecordById("objects", e.record.id)
    const wert = (rec, name) => {
      const v = rec.get(name)
      if (v === null || v === undefined) return ""
      if (typeof v === "object") { try { return JSON.stringify(JSON.parse(jsonText(v) || "null")) } catch (err) { return String(v) } }
      return String(v)
    }
    const felder = e.record.collection().fields
    const geaendert = []
    for (let i = 0; i < felder.length; i++) {
      const f = felder[i]
      const name = typeof f.getName === "function" ? f.getName() : f.name
      if (!name || ERLAUBT.indexOf(name) !== -1 || EGAL.indexOf(name) !== -1) continue
      if (wert(e.record, name) !== wert(alt, name)) geaendert.push(name)
    }
    if (geaendert.length) {
      throw new ForbiddenError(`move erlaubt nur ${ERLAUBT.join("/")} — geändert: ${geaendert.join(", ")}`)
    }
  } catch (err) {
    if (err instanceof ForbiddenError) throw err
    console.log("[objects.move] " + (err && err.message ? err.message : err))
  }
  e.next()
}
onRecordUpdateRequest(moveNurPosition, "objects")


// =====================================================================
// Sammelobjekte — ein Objekt enthält andere (docs/sammelobjekte.md).
//
// Die Logik steht in hierarchy.js; hier hängen nur die vier Stellen, an
// denen sie greift:
//   • vor dem Schreiben: Eltern prüfen (Container? Zyklus? Tiefe? Recht?)
//     und die Weltlage eines relativen Kindes ausrechnen,
//   • nach dem Schreiben: hat sich `parent` oder `acl_break` geändert,
//     den Rechte-Cache des Teilbaums neu aufbauen,
//   • nach JEDEM Speichern (auch intern): relative Kinder nachziehen,
//   • beim Löschen: Kinder nicht stillschweigend mitreissen.
// =====================================================================

function hierarchieBeimSchreiben(e) {
  let vorher = null, alt = null, altBreak = false
  try {
    const H = require(`${__hooks}/hierarchy.js`)
    const neu = !e.record.id || !(alt = H.findObject(e.record.id))
    if (!neu) { vorher = alt.get("parent") || ""; altBreak = !!alt.get("acl_break") }
    const info = e.requestInfo()
    const fehler = H.validateHierarchy(e.record, { old: neu ? null : alt, body: info.body || {}, user: e.auth || null })
    if (fehler) return e.json(fehler.status, { error: fehler.error, code: fehler.code })
  } catch (err) {
    console.log("[objects.hierarchy] " + (err && err.message ? err.message : err))
  }
  e.next()
  // Gespeichert. Eine neue Kette bedeutet neue geerbte Rechte — für das
  // Objekt und alles darunter.
  try {
    const nachher = e.record.get("parent") || ""
    if (alt && (nachher !== vorher || !!e.record.get("acl_break") !== altBreak)) {
      const { recomputeForObject } = require(`${__hooks}/permissions.js`)
      recomputeForObject(e.record.id)
    }
  } catch (err) {
    console.log("[objects.hierarchy.after] " + (err && err.message ? err.message : err))
  }
}
onRecordCreateRequest(hierarchieBeimSchreiben, "objects")
onRecordUpdateRequest(hierarchieBeimSchreiben, "objects")

// Nach jedem Speichern, auch durch Agenten-Endpunkte und Hooks: Hat sich
// das Objekt bewegt oder gedreht, folgen seine relativen Kinder. Deren
// Speichern löst denselben Hook aus — so läuft es den Baum hinunter.
onRecordAfterUpdateSuccess((e) => {
  try {
    const H = require(`${__hooks}/hierarchy.js`)
    H.propagatePosition(e.record)
  } catch (err) {
    console.log("[objects.propagate] " + (err && err.message ? err.message : err))
  }
  e.next()
}, "objects")

// Löschen mit Inhalt: ausdrücklich sagen, was mit den Kindern geschieht.
//   ?children=delete  alle Nachfahren mit — nur, wenn man jeden löschen darf
//   ?children=detach  Kinder rutschen eine Ebene hoch (behalten ihre Lage)
// Ohne Angabe: 409 has_children.
onRecordDeleteRequest((e) => {
  try {
    const H = require(`${__hooks}/hierarchy.js`)
    const rec = e.record
    const kinder = H.childrenOf(rec.id)
    if (!kinder.length) { e.next(); return }
    // Im Lösch-Ereignis gibt es kein e.request — die Abfrage steht in requestInfo().
    const info = e.requestInfo()
    const modus = String((info.query && info.query.children) || "")
    if (modus !== "delete" && modus !== "detach") {
      return e.json(409, { error: "the object contains others — say ?children=delete or ?children=detach", code: "has_children", children: kinder.length })
    }
    const user = e.auth || null
    if (modus === "delete") {
      const alle = H.descendants(rec.id)
      const verboten = alle.filter(d => !H.hasRight(user, d, "owner") && !(user && String(d.get("owner")) === String(user.id)))
      if (verboten.length) {
        return e.json(403, { error: "not allowed to delete every contained object", code: "children_not_owned", children: verboten.map(d => d.id) })
      }
      for (let i = alle.length - 1; i >= 0; i--) $app.delete(alle[i])
    } else {
      // Zum Grosseltern — dort war das Kind schon, es bekommt nichts Neues.
      const oben = rec.get("parent") || ""
      const obenRec = oben ? H.findObject(oben) : null
      const { recomputeForObject } = require(`${__hooks}/permissions.js`)
      for (const k of kinder) {
        let local = null
        try { local = H.readLocal(k) } catch (err) { local = null }
        k.set("parent", oben)
        if (local && !local.from) k.set("local", obenRec ? H.worldToLocal(H.worldOf(obenRec), H.worldOf(k)) : null)
        $app.save(k)
        try { recomputeForObject(k.id) } catch (err) { /* der Cache holt es beim nächsten Anlass nach */ }
      }
    }
  } catch (err) {
    // Ein Schutz, der kaputtgeht, lässt NICHT durch — sonst blieben Waisen.
    console.log("[objects.delete.children] " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err), code: "children_check_failed" })
  }
  e.next()
}, "objects")

// ---------------------------------------------------------------------
// POST /api/objects/tree — einen ganzen Baum in einem Aufruf anlegen.
//
// Für Agenten, die aus NetBox, PRTG oder einem UWB-Netz hunderte Objekte
// mitbringen: Ein Rack mit vierzig Servern ist EIN Aufruf, nicht vierzig
// plus vierzig Umhängungen. Jeder Knoten ist ein gewöhnliches Objekt
// (dieselben Felder wie beim Anlegen), dazu `children: [...]`. Wurzeln
// dürfen `parent` tragen. Der Aufrufer wird Besitzer aller Objekte.
//
// Erst wird alles geprüft (Form, Tiefe, Recht auf den Ziel-Container),
// dann angelegt — ein Fehler in Knoten 300 soll nicht 299 Waisen lassen.
// Keine Transaktion: Scheitert ein Speichern mittendrin, meldet die
// Antwort die bis dahin angelegten IDs, damit der Agent aufräumen kann.
// ---------------------------------------------------------------------
routerAdd("POST", "/api/objects/tree", (e) => {
  const angelegt = []
  try {
    const H = require(`${__hooks}/hierarchy.js`)
    const { mayActForSource } = require(`${__hooks}/sources.js`)
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })
    const body = info.body || {}
    const wurzeln = Array.isArray(body.objects) ? body.objects : (body.object ? [body.object] : null)
    if (!wurzeln || !wurzeln.length) return e.json(400, { error: "objects: [...] missing", code: "bad_body" })

    const FELDER = ["name", "type", "model_url", "lat", "lon", "altitude", "rotation", "scale", "state",
      "animation_state", "actions", "description", "heading", "local", "container", "acl_break"]

    // Durchgang 1: zählen, Form und Tiefe prüfen.
    let anzahl = 0
    const pruefe = (knoten, pfad, tiefe) => {
      if (!knoten || typeof knoten !== "object") throw { status: 400, error: `${pfad}: not an object`, code: "bad_node" }
      if (++anzahl > H.MAX_TREE_NODES) throw { status: 400, error: `more than ${H.MAX_TREE_NODES} objects`, code: "too_many" }
      if (String(knoten.type || "").toLowerCase() === "player") throw { status: 400, error: `${pfad}: a presence cannot be created here`, code: "bad_type" }
      if (knoten.parent && tiefe > 0) throw { status: 400, error: `${pfad}: only roots may carry parent`, code: "bad_parent" }
      try { H.parseLocal(knoten.local); H.parseContainer(knoten.container) }
      catch (err) { throw { status: 400, error: `${pfad}: ${err.message}`, code: "bad_shape" } }
      const kinder = Array.isArray(knoten.children) ? knoten.children : []
      if (kinder.length && H.parseContainer(knoten.container) === null) {
        throw { status: 400, error: `${pfad}: has children but no container section`, code: "not_a_container" }
      }
      const quelle = knoten.state && typeof knoten.state === "object" ? knoten.state.source : null
      if (quelle && !mayActForSource(String(quelle), user.id)) {
        throw { status: 403, error: `${pfad}: source "${quelle}" belongs to another account`, code: "source_forbidden" }
      }
      let hoehe = 0
      kinder.forEach((k, i) => { hoehe = Math.max(hoehe, 1 + pruefe(k, `${pfad}.children[${i}]`, tiefe + 1)) })
      return hoehe
    }
    wurzeln.forEach((w, i) => {
      const hoehe = pruefe(w, `objects[${i}]`, 0)
      const oben = w.parent ? H.ancestorIds(String(w.parent)) : []
      if (w.parent) {
        const p = H.findObject(String(w.parent))
        if (!p) throw { status: 400, error: `objects[${i}]: parent not found`, code: "parent_not_found" }
        if (!H.isContainer(p)) throw { status: 400, error: `objects[${i}]: parent is not a container`, code: "not_a_container" }
        if (!H.hasRight(user, p, "edit")) throw { status: 403, error: `objects[${i}]: no edit right on the container`, code: "parent_forbidden" }
      }
      if (!H.depthAllowed(oben.length, hoehe)) throw { status: 400, error: `objects[${i}]: at most ${H.MAX_DEPTH} levels`, code: "too_deep" }
    })

    // Durchgang 2: anlegen, Eltern vor Kindern.
    const col = $app.findCollectionByNameOrId("objects")
    const lege = (knoten, parentId) => {
      const rec = new Record(col)
      for (const f of FELDER) if (knoten[f] !== undefined) rec.set(f, knoten[f])
      rec.set("owner", user.id)
      if (parentId) rec.set("parent", parentId)
      const fehler = H.validateHierarchy(rec, { old: null, body: knoten, user: null })
      if (fehler) throw { status: fehler.status, error: fehler.error, code: fehler.code }
      $app.save(rec)
      angelegt.push(rec.id)
      const kinder = Array.isArray(knoten.children) ? knoten.children : []
      return { id: rec.id, children: kinder.map(k => lege(k, rec.id)) }
    }
    const ergebnis = wurzeln.map(w => lege(w, w.parent ? String(w.parent) : ""))
    return e.json(200, { ok: true, count: angelegt.length, objects: ergebnis })
  } catch (err) {
    if (err && err.status) return e.json(err.status, { error: err.error, code: err.code, created: angelegt })
    console.log("[objects.tree] " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err), created: angelegt })
  }
})


// =====================================================================
// Freundesliste — `friendships` (1793000000_friendships.js, Paket 0c).
//
// Die Regeln sagen, WER schreiben darf; die Hooks sagen, WAS dabei gilt.
// Antworten mit e.json({error, code}) statt throw: PocketBase formt die
// `data` eines geworfenen ApiError in Validierungsfehler um ("Invalid
// value"), ein Code käme nie an. Gemessen beim ersten Lauf der Suite.
//   • nicht sich selbst einladen
//   • Anzeigenamen stempeln (ein Konto liest fremde Nutzer nicht)
//   • die Gegenrichtung ist keine zweite Zeile: Lädt B den A ein, während
//     A→B offen ist, wird A→B ANGENOMMEN und B erfährt es (409,
//     code reverse_accepted). Besteht A→B schon, ist es already_friends.
//   • beim Ändern nur `status`, nur von invited nach accepted/declined
//
// Dazu GET /api/users/resolve?q=<handle oder E-Mail>: Ein Konto finden,
// ohne fremde Nutzer lesen zu dürfen. Antwortet nur bei GENAUER
// Übereinstimmung mit id und Anzeigename — keine Suche, kein Blättern.
// =====================================================================
function pruefeFreundschaftAnlegen(e) {
  // require() IM Callback — Hook-Callbacks teilen keinen Modul-Scope.
  const { anzeigenameVon } = require(`${__hooks}/freunde.js`)
  const user = e.auth
  if (!user) throw new ForbiddenError("auth required")
  const von = String(e.record.get("from") || "")
  const an = String(e.record.get("to") || "")
  if (!an || von === an) return e.json(400, { error: "you cannot befriend yourself", code: "self" })

  let ziel
  try { ziel = $app.findRecordById("users", an) }
  catch (err) { return e.json(400, { error: "no such account", code: "unknown_user" }) }

  // Gegenrichtung?
  let gegen = null
  try { gegen = $app.findFirstRecordByFilter("friendships", "from = {:a} && to = {:b}", { a: an, b: von }) }
  catch (err) { gegen = null }
  if (gegen) {
    const st = String(gegen.get("status") || "")
    if (st === "accepted") return e.json(409, { error: "you are friends already", code: "already_friends", id: gegen.id })
    if (st === "invited") {
      // Beide wollen dasselbe — das IST die Annahme.
      gegen.set("status", "accepted")
      $app.save(gegen)
      return e.json(409, { error: "the other side had invited you — accepted", code: "reverse_accepted", id: gegen.id })
    }
    // declined: die Gegenseite hat einmal abgelehnt; eine neue Einladung in
    // diese Richtung ist erlaubt (die abgelehnte Zeile weicht).
    try { $app.delete(gegen) } catch (err) { /* dann bleibt sie eben */ }
  }

  e.record.set("status", "invited")
  e.record.set("from_name", anzeigenameVon(user))
  e.record.set("to_name", anzeigenameVon(ziel))
  e.next()
}
onRecordCreateRequest(pruefeFreundschaftAnlegen, "friendships")

function pruefeFreundschaftAendern(e) {
  const user = e.auth
  if (!user) throw new ForbiddenError("auth required")
  let alt
  try { alt = $app.findRecordById("friendships", e.record.id) }
  catch (err) { return e.json(404, { error: "friendship not found" }) }
  for (const f of ["from", "to", "from_name", "to_name"]) {
    if (String(e.record.get(f) || "") !== String(alt.get(f) || "")) {
      return e.json(403, { error: "only the status may change", code: "status_only", field: f })
    }
  }
  const vorher = String(alt.get("status") || ""), nachher = String(e.record.get("status") || "")
  if (vorher !== nachher) {
    if (vorher !== "invited") return e.json(403, { error: "this invitation was answered already", code: "not_pending" })
    if (nachher !== "accepted" && nachher !== "declined") return e.json(400, { error: "status must be accepted or declined", code: "bad_status" })
  }
  e.next()
}
onRecordUpdateRequest(pruefeFreundschaftAendern, "friendships")

routerAdd("GET", "/api/users/resolve", (e) => {
  try {
    const { anzeigenameVon } = require(`${__hooks}/freunde.js`)
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })
    const q = String((info.query && info.query.q) || e.request.url.query().get("q") || "").trim()
    if (!q || q.length > 200) return e.json(400, { error: "field 'q' (handle or email) is required" })
    let treffer = null
    try {
      treffer = q.indexOf("@") !== -1
        ? $app.findFirstRecordByFilter("users", "email = {:q}", { q: q.toLowerCase() })
        : $app.findFirstRecordByFilter("users", "username != '' && username = {:q}", { q: q })
    } catch (err) { treffer = null }
    if (!treffer) return e.json(404, { error: "no account with this handle or email", code: "unknown_user" })
    if (treffer.id === user.id) return e.json(400, { error: "that is you", code: "self" })
    return e.json(200, { id: treffer.id, name: anzeigenameVon(treffer) || null })
  } catch (err) {
    console.log("[users.resolve] " + (err && err.message ? err.message : err))
    return e.json(500, { error: "internal error" })
  }
})


// ---------------------------------------------------------------------
// agent_manifests: Identität des Eigentümers EINSTEMPELN (BEFORE).
//
// `owner_handle` und `owner_sealed` sind abgeleitet — sie kommen aus dem
// Konto, nie aus der Anfrage. Ein Agent kann sich also weder einen fremden
// Handle geben noch sich selbst das Betreiber-Siegel ausstellen. Deshalb
// werden die Werte hier bedingungslos überschrieben, auch wenn der Client
// etwas mitgeschickt hat.
//
// Der Handle darf sich ändern (Umbenennung). Laufende Agents veröffentlichen
// ihr Manifest periodisch neu (Heartbeat), die Kopie heilt sich damit von
// selbst; für dauerhaft gestoppte Agents bleibt der letzte Stand stehen.
// ---------------------------------------------------------------------
function stampeManifestIdentitaet(e) {
  try {
    const ownerId = e.record.get("owner")
    if (ownerId) {
      const u = $app.findRecordById("users", ownerId)
      e.record.set("owner_handle", u ? (u.get("username") || "") : "")
      e.record.set("owner_sealed", u ? !!u.get("agent_seal") : false)
    } else {
      e.record.set("owner_handle", "")
      e.record.set("owner_sealed", false)
    }
  } catch (err) {
    // Kein Grund, das Manifest scheitern zu lassen — ohne Handle zeigt der
    // Client eben „nicht bestätigt", was die sichere Vorgabe ist.
    console.log("[manifest.stamp] " + (err && err.message ? err.message : err))
    e.record.set("owner_handle", "")
    e.record.set("owner_sealed", false)
  }
  e.next()
}
// ---------------------------------------------------------------------
// users.agent_seal ist eine Aussage des BETREIBERS über ein Konto — niemals
// eine Aussage des Kontos über sich selbst.
//
// Die Rechteregel der users-Collection erlaubt jedem, seinen EIGENEN Datensatz
// zu ändern, und PocketBase kennt keine Schreibrechte je Feld. Ohne diesen
// Hook konnte sich also jedes Konto per `updateCurrentUser({agent_seal:true})`
// selbst zum bestätigten Agenten erklären — gemessen, nicht vermutet.
//
// Nur Superuser (Administration) dürfen das Feld setzen. Alle anderen bekommen
// den gespeicherten Wert zurückgeschrieben; das schlägt nicht fehl, sondern
// ignoriert die Aussage stillschweigend.
// ---------------------------------------------------------------------
onRecordCreateRequest((e) => {
  if (!e.hasSuperuserAuth()) e.record.set("agent_seal", false)
  e.next()
}, "users")

onRecordUpdateRequest((e) => {
  if (!e.hasSuperuserAuth()) {
    let alt = false
    try { alt = !!$app.findRecordById("users", e.record.id).get("agent_seal") } catch (err) {}
    e.record.set("agent_seal", alt)
  }
  e.next()
}, "users")

// ---------------------------------------------------------------------
// users.karma_points — dieselbe Falle wie agent_seal, dieselbe Antwort.
//
// Karma ist eine Aussage des SERVERS über ein Konto: Punkte entstehen
// ausschließlich beim Auszahlen eines Auftrags (pb_hooks/karma.js). Weil die
// users-Regel jedem erlaubt, seinen eigenen Datensatz zu ändern, und
// PocketBase keine Schreibrechte je Feld kennt, könnte sich sonst jedes Konto
// per updateCurrentUser({karma_points: 999}) auf Stufe 5 setzen.
//
// Neue Konten starten bei 0; bei Änderungen wird der gespeicherte Wert
// zurückgeschrieben. Kein Fehler, sondern stilles Ignorieren — der Client
// schickt das Feld ohnehin nur versehentlich mit.
// ---------------------------------------------------------------------
onRecordCreateRequest((e) => {
  if (!e.hasSuperuserAuth()) e.record.set("karma_points", 0)
  e.next()
}, "users")

onRecordUpdateRequest((e) => {
  if (!e.hasSuperuserAuth()) {
    let alt = 0
    try {
      const p = Number($app.findRecordById("users", e.record.id).get("karma_points"))
      alt = isFinite(p) && p > 0 ? p : 0
    } catch (err) {}
    e.record.set("karma_points", alt)
  }
  e.next()
}, "users")


// ---------------------------------------------------------------------
// GASTKONTEN — users.guest (Migration 1788100000, Helfer: gastkonten.js).
//
// Ein Gastkonto ist ein Konto, dessen Besitzer:in kein Passwort kennt: Eine
// Anwendung legt es OHNE angemeldeten Aufrufer an, damit jemand sofort ein
// Weltobjekt eintragen kann. Es wird zum echten Konto, sobald `verified` auf
// true geht — der Moment, in dem der Mensch bewiesen hat, dass ihm die Adresse
// gehört (Passwortvergabe per Konten-Mail oder klassische Verifizierung).
//
// DER SERVER SETZT DAS FELD, NICHT DER CLIENT — dieselbe Falle wie bei
// agent_seal: Sonst nennte sich jedes Konto per updateCurrentUser({guest:false})
// selbst „echt". Nur Superuser dürfen es setzen.
//
// E-MAIL: Die Migration macht `users.email` optional — collection-weit,
// PocketBase kennt keine Pflicht je Zustand. Zumachen muss dieser Hook: Ein
// Konto mit guest = false braucht eine Adresse (sonst gäbe es weder
// Passwort-Zurücksetzen noch Verifizierung). Ein Gast ohne Adresse ist
// erlaubt, wenn die Instanz es zulässt (signup.require_email = false) — er
// lebt dann nur auf dem Gerät, auf dem er angemeldet ist.
//
// ABLEHNUNGEN: 403 mit stabilem Code in `data.signup.code`
// (guest_signup_disabled, guest_email_required). Fehlt name oder username
// beim anonymen Anlegen, erzeugt der Server einen Handle `gast-<6 Zeichen>`.
// ---------------------------------------------------------------------
onRecordCreateRequest((e) => {
  const g = require(`${__hooks}/gastkonten.js`)
  const anonym = !e.auth && !e.hasSuperuserAuth()

  if (anonym) {
    if (g.einstellung($app, "signup.guests", true) === false) {
      throw g.abweisen("guest_signup_disabled", "Diese Instanz nimmt keine Gastkonten an.")
    }
    if (!e.record.get("email") && g.einstellung($app, "signup.require_email", true) !== false) {
      throw g.abweisen("guest_email_required", "Ein Gastkonto braucht auf dieser Instanz eine E-Mail-Adresse.")
    }
    e.record.set("guest", true)
    e.record.set("verified", false)
    if (!e.record.get("name")) e.record.set("name", g.handle($app))
    if (!e.record.get("username")) e.record.set("username", g.alsUsername(e.record.get("name")) || g.handle($app))
  } else if (!e.hasSuperuserAuth()) {
    // Angemeldet angelegt (ein Konto legt eines für jemand anderen an): kein
    // Gast — und damit gilt die Adresspflicht unten.
    e.record.set("guest", false)
  }

  if (!e.record.get("guest") && !e.record.get("email")) throw g.adressePflicht()
  e.next()
}, "users")

onRecordUpdateRequest((e) => {
  const g = require(`${__hooks}/gastkonten.js`)
  if (!e.hasSuperuserAuth()) {
    let alt = false
    try { alt = !!$app.findRecordById("users", e.record.id).get("guest") } catch (err) {}
    e.record.set("guest", alt)
  }
  // Bewiesene Adresse → kein Gast mehr. `verified` kann nur die Verwaltung
  // (oder PocketBase selbst) setzen; hier fällt das Feld mit.
  if (e.record.get("verified") === true) e.record.set("guest", false)
  if (!e.record.get("guest") && !e.record.get("email")) throw g.adressePflicht()
  e.next()
}, "users")

// Passwortvergabe per Konten-Mail bestätigt: Wer die Mail bekommen hat, hat
// die Adresse — verifiziert, kein Gast mehr. Das ist ein eigener Endpunkt,
// nicht der Update-Hook oben; deshalb hier noch einmal. Dasselbe für die
// klassische Verifizierung.
onRecordConfirmPasswordResetRequest((e) => {
  e.record.set("verified", true)
  e.record.set("guest", false)
  e.next()
}, "users")

onRecordConfirmVerificationRequest((e) => {
  e.record.set("guest", false)
  e.next()
}, "users")

// Aufräumen: Gäste, die nach `signup.guest_ttl_days` Tagen weder etwas
// eingetragen noch ihre Adresse bestätigt haben. NUR ohne ein einziges
// Objekt — wer etwas eingetragen hat, verliert es nicht, bloß weil er die
// Mail nicht bestätigt hat; das wäre Datenverlust durch Frist.
cronAdd("guest_cleanup", "41 3 * * *", () => {
  const g = require(`${__hooks}/gastkonten.js`)
  const tage = Number(g.einstellung($app, "signup.guest_ttl_days", 30))
  if (!isFinite(tage) || tage <= 0) return   // 0 = nie aufräumen
  const grenze = new Date(Date.now() - tage * 86400000).toISOString().replace("T", " ").slice(0, 19) + "Z"
  let weg = 0, behalten = 0
  try {
    const gaeste = $app.findRecordsByFilter("users",
      "guest = true && verified = false && created < {:t}", "created", 500, 0, { t: grenze })
    for (let i = 0; i < gaeste.length; i++) {
      let besitzt = []
      try { besitzt = $app.findRecordsByFilter("objects", "owner = {:o}", "", 1, 0, { o: gaeste[i].id }) }
      catch (err) { besitzt = [] }
      if (besitzt && besitzt.length) { behalten++; continue }
      try { $app.delete(gaeste[i]); weg++ } catch (err) { /* schon weg */ }
    }
  } catch (err) {
    console.log("[guest_cleanup] " + (err && err.message ? err.message : err))
    return
  }
  if (weg) console.log(`[guest_cleanup] ${weg} Gastkonto/-konten ohne Objekt und ohne Bestätigung entfernt (${behalten} mit Objekten behalten)`)
})


onRecordCreateRequest(stampeManifestIdentitaet, "agent_manifests")
onRecordUpdateRequest(stampeManifestIdentitaet, "agent_manifests")


// ---------------------------------------------------------------------
// Nach erfolgreichem Object-Create: Default-Permissions des Owners
// materialisieren + Cache neu berechnen.
// ---------------------------------------------------------------------
onRecordAfterCreateSuccess((e) => {
  try {
    const owner = e.record.get("owner")
    if (owner || e.record.get("parent")) {
      const { applyOwnerDefaults, recomputeForObject } = require(`${__hooks}/permissions.js`)
      if (owner) applyOwnerDefaults(owner, e.record.id)
      recomputeForObject(e.record.id)   // auch geerbte Rechte eines Kindes
    }
  } catch (err) {
    console.log("[objects.afterCreate] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "objects")


// ---------------------------------------------------------------------
// object_permissions: jede CRUD-Aktion löst Cache-Refresh für das
// betroffene Objekt aus. Die Helper-Funktion wird in jedem Hook neu
// per require() geholt, weil der Goja-VM-Pool keine Modul-Scope-
// Funktionen zwischen Boot und Hook-Aufruf teilt.
// ---------------------------------------------------------------------
onRecordAfterCreateSuccess((e) => {
  try {
    const { recomputeForObject } = require(`${__hooks}/permissions.js`)
    const objId = e.record.get("object")
    if (objId) recomputeForObject(objId)
  } catch (err) {
    console.log("[object_permissions.afterCreate] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "object_permissions")

onRecordAfterUpdateSuccess((e) => {
  try {
    const { recomputeForObject } = require(`${__hooks}/permissions.js`)
    const objId = e.record.get("object")
    if (objId) recomputeForObject(objId)
  } catch (err) {
    console.log("[object_permissions.afterUpdate] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "object_permissions")

onRecordAfterDeleteSuccess((e) => {
  try {
    const { recomputeForObject } = require(`${__hooks}/permissions.js`)
    const objId = e.record.get("object")
    if (objId) recomputeForObject(objId)
  } catch (err) {
    console.log("[object_permissions.afterDelete] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "object_permissions")


// ---------------------------------------------------------------------
// WAL-Checkpoint-Cron: hält das SQLite-Write-Ahead-Log klein. Ohne das
// wächst es unter Dauer-Schreiblast (Agents!) unbegrenzt, und nach einem
// UNSAUBEREN Shutdown (OOM-Kill) muss PB beim Boot das komplette WAL
// wiederherstellen — minutenlang stumm vor "Server started" (VPS-Vorfall
// 2026-08-10: pm2 "online", Port nie gebunden). TRUNCATE checkpointet und
// stutzt die Datei auf 0.
// ---------------------------------------------------------------------
// Checkpointet BEIDE Datenbanken: data.db UND die Auxiliary-/Logs-DB —
// letztere bekommt jeden API-Request der Dauerpoller und wächst am schnellsten.
// Ergebnis wird geloggt, wenn der Checkpoint nicht durchkam (busy=1 heißt:
// ein langlebiger Reader blockiert — dann wächst das WAL trotz Cron weiter).
cronAdd("wal_checkpoint", "*/15 * * * *", () => {
  for (const [label, db] of [["data", () => $app.db()], ["aux", () => $app.auxDB && $app.auxDB()]]) {
    try {
      const conn = db()
      if (!conn) continue
      const res = new DynamicModel({ busy: 0, log: 0, checkpointed: 0 })
      conn.newQuery("PRAGMA wal_checkpoint(TRUNCATE)").one(res)
      if (res.busy || res.log > res.checkpointed) {
        console.log(`[wal_checkpoint] ${label}: busy=${res.busy} log=${res.log} checkpointed=${res.checkpointed} — WAL nicht (voll) eingedampft`)
      }
    } catch (err) {
      console.log(`[wal_checkpoint] ${label} error: ` + (err && err.message ? err.message : err))
    }
  }
})

// ---------------------------------------------------------------------
// groups update/delete: alle Objekte, deren ACEs (direkt oder via
// Vorfahren-Gruppe) diese Gruppe referenzieren, brauchen Cache-Refresh.
// ---------------------------------------------------------------------
onRecordAfterUpdateSuccess((e) => {
  try {
    const { recomputeForGroup } = require(`${__hooks}/permissions.js`)
    recomputeForGroup(e.record.id)
  } catch (err) {
    console.log("[groups.afterUpdate] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "groups")

onRecordAfterDeleteSuccess((e) => {
  try {
    const { recomputeForGroup } = require(`${__hooks}/permissions.js`)
    recomputeForGroup(e.record.id)
  } catch (err) {
    console.log("[groups.afterDelete] error: " + (err && err.message ? err.message : err))
  }
  e.next()
}, "groups")


// =====================================================================
// POST /api/objects/{id}/interact
//
// Body: { "action": "attack", "payload": <optional, beliebige Daten> }
//
// Workflow:
//   1) Objekt laden (404 wenn unbekannt)
//   2) Permission-Check via resolveEffective + canInteract (403 wenn nicht erlaubt)
//   3) Broker-Broadcast — EIN Ereignis, ZWEI Themen:
//        interact:<objectId>:owner  → { action, source, ts, payload }
//        interact:<objectId>        → { action, ts }  (+ source nur an den
//                                      Auslöser selbst, s. u.)
//      → KEIN DB-Write für den Trigger selbst
//
// WARUM ZWEI THEMEN (22.10.2026, Arbeitspaket 0): Das öffentliche Thema
// erreicht jeden, der das Objekt sieht — Umstehende sollen die Reaktion
// sehen, dafür ist es da. Aber es trug auch, WER es war und WAS er
// mitschickte: „Rufen" enthält die Position des Rufenden (`payload.at`).
// Wer ein beliebiges Objekt abonnierte, erfuhr so, wer wo mit wem spricht.
// Die Viewer (AR, Karte) lesen aus dem Ereignis nur `action` und — zum
// Erkennen des eigenen Echos — `source`; `payload` liest nur der Betreiber
// (Director, Persona, Adress-Lupe). Also bekommt er es allein, auf einem
// Thema, das der Realtime-Wächter auf ihn beschränkt (realtime-guard.pb.js).
//
// Das eigene Echo: Der Auslöser sieht im öffentlichen Ereignis seine
// Kennung, sonst zeigte sein Viewer die Reaktion doppelt (einmal aus dem
// Menü, einmal aus dem Broker). Alle anderen sehen keine Kennung.
// =====================================================================
routerAdd("POST", "/api/objects/{id}/interact", (e) => {
  try {
    const { resolveEffective, canInteract } = require(`${__hooks}/permissions.js`)

    const objectId = e.request.pathValue("id")
    const info = e.requestInfo()

    // -- Body validieren --
    const body = info.body || {}
    const action = body.action
    if (!action || typeof action !== "string") {
      return e.json(400, { error: "field 'action' (string) is required" })
    }

    // -- Objekt laden --
    let objectRecord
    try {
      objectRecord = $app.findRecordById("objects", objectId)
    } catch (err) {
      return e.json(404, { error: "object not found" })
    }

    // -- Permission-Check --
    const user = info.auth  // null bei anonymem Request
    const effective = resolveEffective(user, objectRecord)

    if (!canInteract(effective, action)) {
      return e.json(403, {
        error: "not allowed to perform '" + action + "' on this object"
      })
    }

    // -- Broker-Broadcast --
    const topic = "interact:" + objectId
    const ownerTopic = topic + ":owner"
    const ts = new Date().toISOString()
    const actor = user ? String(user.id) : null

    const ownerMessage = new SubscriptionMessage({
      name: ownerTopic,
      data: JSON.stringify({ action: action, source: actor, ts: ts, payload: body.payload || null })
    })
    const publicMessage = new SubscriptionMessage({
      name: topic,
      data: JSON.stringify({ action: action, ts: ts })
    })
    const echoMessage = new SubscriptionMessage({
      name: topic,
      data: JSON.stringify({ action: action, source: actor, ts: ts })
    })

    // Wer das Betreiber-Thema hält, ist Betreiber — der Wächter lässt es
    // sonst niemanden abonnieren. Er bekommt NUR die volle Fassung, nicht
    // zusätzlich die öffentliche: ein Ereignis, eine Zustellung.
    let delivered = 0
    const clients = $app.subscriptionsBroker().clients()
    for (const id in clients) {
      const client = clients[id]
      if (client.hasSubscription(ownerTopic)) {
        client.send(ownerMessage)
        delivered++
      } else if (client.hasSubscription(topic)) {
        // Die Anmeldung des Realtime-Clients liegt in seinem Kontext
        // (Schlüssel "auth", wie in PocketBase selbst).
        let self = false
        if (actor) {
          try { const a = client.get("auth"); self = !!a && String(a.id) === actor } catch (err) { self = false }
        }
        client.send(self ? echoMessage : publicMessage)
        delivered++
      }
    }

    return e.json(200, { ok: true, delivered: delivered })
  } catch (err) {
    console.log("[interact] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// POST /api/objects/{id}/pickup  — Objekt ins Inventar aufnehmen
//
// Setzt carried_by = anfragender User (Objekt verschwindet aus der Welt).
// Erlaubt, wenn der User OWNER ist ODER das Objekt state.portable === true UND
// er es sehen darf (view). Loot (Nicht-Owner + portable) → Eigentum übergeht auf
// den Sammler, Permission-Cache wird neu berechnet.
// =====================================================================
routerAdd("POST", "/api/objects/{id}/pickup", (e) => {
  try {
    const { resolveEffective, recomputeForObject } = require(`${__hooks}/permissions.js`)
    const objectId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let obj
    try { obj = $app.findRecordById("objects", objectId) }
    catch (err) { return e.json(404, { error: "object not found" }) }

    const carried = obj.get("carried_by")
    if (carried && carried !== user.id) {
      return e.json(409, { error: "object already carried by someone else" })
    }

    // Treuhand: gebundene Quest-Belohnung ist unantastbar, bis der Auftrag
    // abgeschlossen oder abgebrochen wird. activeEscrowOf ignoriert Bindungen an
    // gelöschte/beendete Aufträge — sonst blieben Items ewig gesperrt.
    {
      const { parseState, activeEscrowOf } = require(`${__hooks}/quests.js`)
      const bound = activeEscrowOf($app, obj, parseState(obj))
      if (bound) {
        return e.json(409, { error: "object is escrowed as a quest reward (call " + bound + ")" })
      }
    }

    // LEBEWESEN SIND KEINE GEGENSTAENDE. `portable` allein entschied bisher —
    // und ein Objekt vom Typ enemy mit state.portable = true liess sich
    // einstecken (gefunden am 21.10., ein Nebelbeisser im Inventar einer
    // Figur). Der Typ zaehlt vor dem Flag, auch fuer den Besitzer: Wer einen
    // Gegner anlegt, darf ihn trotzdem nicht in die Tasche stecken. Beute
    // eines Gefallenen ist davon nicht betroffen — sie ist `type: item`.
    const typ = String(obj.get("type") || "").toLowerCase()
    if (typ === "npc" || typ === "enemy" || typ === "animal" || typ === "dragon" || typ === "call") {
      return e.json(403, { error: "a " + typ + " is not an item and cannot be picked up" })
    }

    const isOwner = obj.get("owner") === user.id
    let ownerChanged = false
    if (!isOwner) {
      // PB-JSVM liefert JSON-Felder je nach Version als String ODER als
      // Byte-/Zeichen-Array (JsonRaw) — beides robust nach Objekt parsen, sonst
      // ist state.portable undefined und Loot wird fälschlich abgelehnt.
      // Die Byte-Fassung ist UTF-8; siehe utf8.js, warum das wichtig ist.
      const state = require(`${__hooks}/utf8.js`).jsonObject(obj.get("state"), {})
      const portable = !Array.isArray(state) && state.portable === true
      const eff = resolveEffective(user, obj)
      const canSee = (eff.rights || []).indexOf("view") !== -1
      if (!portable || !canSee) {
        return e.json(403, { error: "not allowed to pick up this object" })
      }
      obj.set("owner", user.id)   // Loot: Eigentum übergeht auf den Sammler
      ownerChanged = true
    }

    obj.set("carried_by", user.id)
    // Aus einer Truhe genommen ist aus der Truhe heraus: Ein getragenes
    // Objekt hat kein Sammelobjekt mehr (docs/sammelobjekte.md).
    const ausSammelobjekt = !!obj.get("parent")
    if (ausSammelobjekt) { obj.set("parent", ""); obj.set("local", null) }
    $app.save(obj)
    if (ownerChanged || ausSammelobjekt) { try { recomputeForObject(obj.id) } catch (_) {} }
    return e.json(200, { ok: true, id: obj.id, owner: obj.get("owner") })
  } catch (err) {
    console.log("[pickup] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// POST /api/objects/{id}/place  — getragenes Objekt wieder in die Welt setzen
//
// =====================================================================
// GET /api/objects/{id}/owner[?app=<name>] — wer hat dieses Objekt angelegt?
//
// WARUM ES DIESEN ENDPUNKT GIBT. `users.viewRule` ist `id = @request.auth.id`:
// niemand sieht ein fremdes Konto, und das soll so bleiben — eine Öffnung der
// Regel wurde ausdrücklich abgelehnt (docs/gastkonten-entscheidungen.md, F6a).
// Es gibt aber einen legitimen Bedarf: Wer ein Objekt VERWALTET, muss den
// Menschen dahinter erreichen können. Eine Hofflohmarkt-Organisation, die eine
// Anmeldung prüft, braucht den Namen und eine Rückfragemöglichkeit; bisher kam
// das nur per Mail an eine Sammeladresse beim Agenten vorbei.
//
// DIE BERECHTIGUNG IST AUSDRÜCKLICH, nicht abgeleitet. Nicht `edit` und nicht
// `owner`, sondern eine benannte Interaktion `contact` in der ACE. Begründung:
// `rights` sind vier feste Werte mit festen Bedeutungen — „darf Felder ändern"
// soll NICHT nebenbei „darf Kontaktdaten sehen" heissen. `interact_actions` ist
// die dafür vorgesehene offene Achse, wird von derselben Maschinerie über
// Gruppen aufgelöst, und ein Eintrag dort ist eine lesbare Entscheidung.
//
// UND NUR VON EINEM BENANNTEN SUBJEKT. `everyone`, `authenticated` und
// `anonymous` werden hier NICHT berücksichtigt, obwohl `resolveEffective` sie
// einschliesst: eine ACE `{everyone, interact_actions:["contact"]}` würde sonst
// die Kontaktdaten aller Teilnehmer öffentlich machen — ein Fehlgriff mit
// einem Haken. Erlaubt ist `subject_type` "user" (der Aufrufer) oder "group"
// (eine Gruppe, in der er ist).
//
// `?app=` gibt zusätzlich den NAMENSRAUM dieser Anwendung aus `app_data`
// heraus, nie das ganze Feld: dort stehen die Daten ALLER Anwendungen über
// diesen Menschen.
// =====================================================================
routerAdd("GET", "/api/objects/{id}/owner", (e) => {
  try {
    const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
    const { jsonArray, jsonObject } = require(`${__hooks}/utf8.js`)

    const objectId = e.request.pathValue("id")
    const user = e.requestInfo().auth
    if (!user) return e.json(401, { error: "authentication required" })

    let obj
    try { obj = $app.findRecordById("objects", objectId) }
    catch (err) { return e.json(404, { error: "object not found" }) }

    const ownerId = obj.get("owner")
    if (!ownerId) return e.json(404, { error: "object has no owner" })

    let erlaubt = String(ownerId) === String(user.id)
    if (!erlaubt) {
      const meine = new Set(["user:" + user.id])
      for (const g of transitiveGroupsOf(user.id)) meine.add("group:" + g)
      const aces = $app.findRecordsByFilter("object_permissions",
        "object = {:obj}", "", 500, 0, { obj: obj.id })
      for (let i = 0; i < aces.length; i++) {
        const typ = aces[i].get("subject_type")
        if (typ !== "user" && typ !== "group") continue      // keine Audiences
        if (!meine.has(typ + ":" + (aces[i].get("subject") || ""))) continue
        const aktionen = jsonArray(aces[i].get("interact_actions"))
        if (aktionen.indexOf("contact") !== -1 || aktionen.indexOf("*") !== -1) { erlaubt = true; break }
      }
    }
    if (!erlaubt) return e.json(403, { error: "not allowed to see the owner of this object" })

    let owner
    try { owner = $app.findRecordById("users", ownerId) }
    catch (err) { return e.json(404, { error: "owner account no longer exists" }) }

    const antwort = {
      id: owner.id,
      name: owner.get("name") || "",
      username: owner.get("username") || "",
      email: owner.email() || "",
      telefon: owner.get("telefon") || "",
      guest: owner.get("guest") === true,
    }
    const app = e.request.url.query().get("app")
    if (app && /^[a-z0-9_-]{1,40}$/.test(app)) {
      const alle = jsonObject(owner.get("app_data"), {})
      antwort.app_data = {}
      if (alle && alle[app] !== undefined) antwort.app_data[app] = alle[app]
    }
    return e.json(200, antwort)
  } catch (err) {
    console.log("[owner] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})

// =====================================================================
// Nur der Träger (carried_by) darf platzieren. Setzt lat/lon(/altitude) und
// leert carried_by → Objekt erscheint an der neuen Position wieder in der Welt.
// Mit `parent` statt lat/lon landet es in einem Sammelobjekt (am Sammelobjekt
// selbst, Versatz 0) — „aus dem Rucksack in die Truhe".
// =====================================================================
routerAdd("POST", "/api/objects/{id}/place", (e) => {
  try {
    const objectId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let obj
    try { obj = $app.findRecordById("objects", objectId) }
    catch (err) { return e.json(404, { error: "object not found" }) }

    if (obj.get("carried_by") !== user.id) {
      return e.json(403, { error: "you can only place an object you carry" })
    }

    // Treuhand: an einen Auftrag gebundene Belohnung darf NICHT aus dem
    // Inventar verschwinden — sonst wäre das Belohnungsversprechen ungedeckt.
    {
      const { parseState, activeEscrowOf } = require(`${__hooks}/quests.js`)
      const bound = activeEscrowOf($app, obj, parseState(obj))
      if (bound) {
        return e.json(409, { error: "object is escrowed as a quest reward (call " + bound + ") — cancel the call first" })
      }
    }

    const body = info.body || {}

    // Into a container ("from the backpack into the chest"): the piece is
    // laid on the container, its world position follows from there. The
    // hierarchy rules (container, not carried, depth, edit on the target)
    // are the same as for any hang-in; a new chain means new inherited rights.
    const parentId = body.parent ? String(body.parent) : ""
    if (parentId) {
      const H = require(`${__hooks}/hierarchy.js`)
      const alt = $app.findRecordById("objects", objectId)
      obj.set("parent", parentId)
      obj.set("local", { east: 0, north: 0, up: 0, heading: 0 })
      obj.set("carried_by", "")
      const fehler = H.validateHierarchy(obj, { old: alt, body: { parent: parentId, local: obj.get("local") }, user })
      if (fehler) return e.json(fehler.status, { error: fehler.error, code: fehler.code })
      $app.save(obj)
      try { require(`${__hooks}/permissions.js`).recomputeForObject(obj.id) } catch (_) {}
      return e.json(200, { ok: true, id: obj.id, parent: parentId })
    }

    const lat = Number(body.lat), lon = Number(body.lon)
    if (!isFinite(lat) || !isFinite(lon)) {
      return e.json(400, { error: "fields 'lat' and 'lon' (numbers) are required" })
    }
    obj.set("lat", lat)
    obj.set("lon", lon)
    if (body.altitude !== undefined && isFinite(Number(body.altitude))) {
      obj.set("altitude", Number(body.altitude))
    }
    obj.set("carried_by", "")   // zurück in die Welt
    $app.save(obj)
    return e.json(200, { ok: true, id: obj.id })
  } catch (err) {
    console.log("[place] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// QUESTS / HANDEL — gedeckte Belohnungen
//
// Ein Auftrag (`type: "call"`) zahlt NUR Objekte aus, die der Aussteller
// besitzt und die beim Posten treuhänderisch gebunden wurden. Nichts wird
// erzeugt. Der Abschluss ist ein atomarer Tausch:
//   requiresItems (Spieler → Aussteller)  ↔  rewardItems (Aussteller → Spieler)
// Clientseitig ginge das nicht: nur der Server darf fremden Besitz bewegen.
// =====================================================================

// POST /api/objects/{id}/quest/publish
// Body: { rewardItems: [objectId, …],
//         requiresItems?: [objectId, …],                     // konkrete Instanzen
//         requires?: [{ match: {type?,name?,tag?}, count? }], // Gattung + Anzahl
//         verify?: "items" | "agent" | "crowd",
//         repeatable?: bool, rewardPerRun?: number }          // mehrfach spielbar
// Bindet die Belohnung treuhänderisch. Nur der Aussteller (owner).
//
// verify: "items" (Default) — Server entscheidet deterministisch.
// verify: "crowd"           — andere Spieler nehmen ab (quest/confirm).
// verify: "agent"           — der Aussteller-Agent entscheidet mit eigener
//                             Logik (siehe quest/approve).
// ---------------------------------------------------------------------
// Die Logdatei auch WIRKLICH schrumpfen.
//
// SQLite gibt gelöschten Platz nicht von selbst ans Dateisystem zurück. Nach
// dem Ausmisten von 948.000 Logzeilen standen 1.300 Zeilen in einer 898 MB
// großen Datei — die Aufbewahrungsfrist wirkte, man sah es nur nicht. Jede
// Sicherung packte diese 898 MB weiterhin mit ein.
//
// Sonntags um 4 Uhr, weil VACUUM die Datei exklusiv sperrt. Betroffen ist nur
// die LOG-Datenbank; Objekte, Aufträge und Rechte liegen in data.db und laufen
// ungestört weiter. Schlägt es fehl (jemand liest gerade), passiert nichts —
// nächste Woche wieder.
cronAdd("aux_vacuum", "0 4 * * 0", () => {
  try {
    const db = $app.auxDB && $app.auxDB()
    if (!db) return
    db.newQuery("VACUUM").execute()
    console.log("[aux_vacuum] Logdatenbank verdichtet")
  } catch (err) {
    console.log("[aux_vacuum] " + (err && err.message ? err.message : err))
  }
})

// ---------------------------------------------------------------------
// Beweisbilder aufräumen.
//
// Ein Auftragsfoto hat einen Zweck, und der endet. Nach der Abnahme ist es
// weder Beweis noch Erinnerung, sondern nur noch ein Bild von einem realen Ort,
// womöglich mit Menschen darauf. Löschen ist hier keine Hausordnung, sondern
// Datenschutz.
//
// ZWEI FRISTEN, weil es zwei Fälle gibt:
//   • ABGESCHLOSSEN (done/cancelled/expired) → kurze Schonzeit. Sie gibt es
//     nur, damit eine irrtümliche Ablehnung noch angesehen werden kann.
//   • ALLES ANDERE → harte Obergrenze. Deckt ab, was durch die Ritzen fällt:
//     angefangene und nie gemeldete Einreichungen, verwaiste Uploads.
//
// Beide über die `settings`-Collection zur Laufzeit änderbar (Schlüssel
// `proof.graceHours` und `proof.maxAgeDays`) — genau der Fall, für den es sie
// gibt: eine Betriebsentscheidung, die niemand per Neustart treffen will.
//
// PocketBase löscht die Dateien mit dem Datensatz. Deshalb reicht hier delete().
cronAdd("proof_cleanup", "17 * * * *", () => {
  const einstellung = (schluessel, vorgabe) => {
    try {
      const r = $app.findFirstRecordByFilter("settings", "key = {:k}", { k: schluessel })
      const v = Number(r.get("value"))
      if (isFinite(v) && v > 0) return v
    } catch (err) { /* nicht gesetzt → Vorgabe */ }
    return vorgabe
  }
  const schonzeitH = einstellung("proof.graceHours", 24)
  const maxAlterT  = einstellung("proof.maxAgeDays", 30)

  const isoVor = (ms) => new Date(Date.now() - ms).toISOString().replace("T", " ").slice(0, 19) + "Z"
  let weg = 0

  try {
    // 1) Harte Obergrenze — unabhängig vom Zustand des Auftrags.
    const alt = $app.findRecordsByFilter("quest_proofs",
      "created < {:t}", "created", 500, 0, { t: isoVor(maxAlterT * 86400000) })
    for (let i = 0; i < alt.length; i++) {
      try { $app.delete(alt[i]); weg++ } catch (err) { /* schon weg */ }
    }

    // 2) Zu abgeschlossenen Aufträgen, Schonzeit vorbei. Der Zustand steht im
    //    JSON von `objects.state` — dafür gibt es keinen Filter, also holen wir
    //    die Kandidaten nach Alter und sehen am Auftrag nach.
    const kandidaten = $app.findRecordsByFilter("quest_proofs",
      "created < {:t}", "created", 500, 0, { t: isoVor(schonzeitH * 3600000) })
    const { parseState, callDataOf } = require(`${__hooks}/quests.js`)
    for (let i = 0; i < kandidaten.length; i++) {
      let auftrag
      try { auftrag = $app.findRecordById("objects", kandidaten[i].get("call")) }
      catch (err) {
        // Auftrag weg, Beweis übrig — sollte der Cascade erledigen, kommt aber
        // vor, wenn er anders gelöscht wurde.
        try { $app.delete(kandidaten[i]); weg++ } catch (e2) {}
        continue
      }
      const c = callDataOf(parseState(auftrag))
      const zu = c.status === "done" || c.status === "cancelled" || c.status === "expired"
      if (!zu) continue
      try { $app.delete(kandidaten[i]); weg++ } catch (err) {}
    }
  } catch (err) {
    console.log("[proof_cleanup] " + (err && err.message ? err.message : err))
    return
  }

  if (weg) console.log(`[proof_cleanup] ${weg} Beweis-Datensatz/-Dateien entfernt`)
})

// ---------------------------------------------------------------------
// Lebensdauer für Objekte: `state.expires_at`.
//
// WARUM ES DAS BRAUCHT. In Ajna gab es bis hierher KEINE Lebensdauer. Alles,
// was ein Agent anlegt, bleibt — und jede Idee mit einem Termin sammelt damit
// Müll an: ein Hofflohmarkt-Stand nach dem Markttag, eine Veranstaltung aus der
// Karte von Morgen, ein Fundort nach dem Gewitter. In einem Monat ist das Müll,
// in einem Jahr eine Lüge über etwas, das längst vorbei ist.
//
// EIN OBJEKT VERFÄLLT NUR, WENN ES DAS SELBST SAGT. Es gibt keine Liste von
// Typen, keine Ausnahmen und keine Vorgabe — wer `state.expires_at` nicht
// setzt, ist nicht betroffen. AR-Marker und UWB-Anker bleiben also unangetastet,
// ohne dass sie hier erwähnt werden müssten. Das ist der ganze Grund für diesen
// Entwurf: eine Löschregel, die man versehentlich auf etwas anwendet, ist eine
// schlechte Löschregel.
//
// ABSCHALTBAR UND AUS. Vorgabe ist `objects.expiry` = false: eine Instanz, die
// nichts davon weiss, löscht nichts. Einschalten ist eine Betriebsentscheidung
// (Verwaltung → Collections → settings).
//
//   objects.expiry       false   Hauptschalter
//   objects.expiry_max   200     Obergrenze je Lauf
//
// Die Obergrenze ist kein Komfort. Eine falsch gestellte Uhr oder eine
// Migration, die `expires_at` irgendwo einträgt, würde sonst in einem Tick den
// halben Bestand mitnehmen. Mit 200 je Stunde fällt es auf, bevor es weh tut.
//
// FORMAT: ISO-8601 in UTC, z. B. "2026-05-30T22:00:00Z". Zeichenweise
// vergleichbar, und genau darauf beruht der Filter unten.
cronAdd("object_expiry", "23 * * * *", () => {
  // `einstellung` aus gastkonten.js, NICHT selbst gebaut: ein JSON-Feld kommt
  // in der JSVM als Primitiv, Objekt ODER Byte-Array an, und genau daran ist
  // meine erste Fassung gescheitert — der Schalter stand auf true und der Cron
  // sah ihn nicht. Dort ist das gelöst (Bytes über utf8.jsonText).
  // require() IM Callback: die Hook-Dateien teilen keinen Modul-Scope.
  const { einstellung } = require(`${__hooks}/gastkonten.js`)
  const { jsonObject } = require(`${__hooks}/utf8.js`)

  // Hauptschalter. Alles ausser einem ausdrücklichen `true` heisst aus.
  if (einstellung($app, "objects.expiry", false) !== true) return

  let max = Number(einstellung($app, "objects.expiry_max", 200))
  if (!isFinite(max) || max < 1 || max > 1000) max = 200

  const jetzt = new Date()
  // PocketBase-Datumsformat für Filter: "YYYY-MM-DD HH:MM:SSZ".
  const grenzeIso = jetzt.toISOString()

  let weg = 0, uebersprungen = 0
  try {
    // DER FILTER SCHRÄNKT EIN, ER ENTSCHEIDET NICHT. Gemessen am 20.10.2026:
    // `state.expires_at != ""` traf ALLE 689 Objekte — ein fehlender
    // JSON-Schlüssel gilt dort nicht als leer. Brauchbar ist nur der Vergleich
    // selbst, und auch der ist nicht genug: SQLite sortiert Zahlen vor
    // Zeichenketten, ein numerisches `0` wäre also „kleiner als jetzt" und
    // flöge mit. Deshalb prüft die Schleife jeden Treffer noch einmal.
    const kandidaten = $app.findRecordsByFilter("objects",
      "state.expires_at < {:t}", "created", max, 0, { t: grenzeIso })

    for (let i = 0; i < kandidaten.length; i++) {
      const rec = kandidaten[i]
      // `jsonObject` AUS utf8.js, nicht `typeof === "object"`. Ein JSON-Feld
      // kommt in der JSVM als Objekt, als Zeichenkette ODER als BYTE-ARRAY an —
      // und für ein Array ist `typeof` ebenfalls "object". Meine erste Fassung
      // nahm deshalb das Byte-Array für den gelesenen Zustand und fand nie ein
      // `expires_at`: der Cron meldete „3 übersprungen" und löschte nichts.
      let wert
      try {
        wert = jsonObject(rec.get("state"), {}).expires_at
      } catch (err) { uebersprungen++; continue }

      // Nur eine Zeichenkette, die wie ein Zeitpunkt aussieht, und die auch
      // als einer lesbar ist. Alles andere bleibt liegen — ein Objekt
      // irrtümlich zu behalten ist zu verschmerzen, es irrtümlich zu löschen
      // nicht.
      if (typeof wert !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(wert)) {
        uebersprungen++
        continue
      }
      const zeit = new Date(wert)
      if (isNaN(zeit.getTime()) || zeit.getTime() > jetzt.getTime()) { uebersprungen++; continue }

      try { $app.delete(rec); weg++ }
      catch (err) { console.log("[object_expiry] " + rec.id + ": " + (err && err.message ? err.message : err)) }
    }
  } catch (err) {
    console.log("[object_expiry] " + (err && err.message ? err.message : err))
    return
  }

  if (weg || uebersprungen) {
    console.log(`[object_expiry] ${weg} verfallene Objekte entfernt`
      + (uebersprungen ? `, ${uebersprungen} übersprungen (kein lesbares expires_at)` : "")
      + (weg === max ? ` — Obergrenze erreicht, der Rest folgt im nächsten Lauf` : ""))
  }
})


// =====================================================================
// Postfach aufräumen — `chat_inbox` (siehe 1792700000_chat_inbox.js).
//
// Eine Nachricht liegt dort nur, weil ihr Empfänger nicht da war, und nur,
// bis er sie abholt. Holt er sie nie ab (Konto verwaist, Agent nie wieder
// gestartet), räumt dieser Lauf sie nach `chat.inbox_days` Tagen weg.
// Vorgabe 14; 0 oder weniger heißt: nie löschen (dann bleibt es beim Client,
// der abgeholte Nachrichten sofort entfernt).
// =====================================================================
cronAdd("chat_inbox_expiry", "37 * * * *", () => {
  const { einstellung } = require(`${__hooks}/gastkonten.js`)
  let tage = Number(einstellung($app, "chat.inbox_days", 14))
  if (!isFinite(tage) || tage <= 0) return
  // PocketBase-Datumsformat: "YYYY-MM-DD HH:MM:SS.sssZ"
  const grenze = new Date(Date.now() - tage * 86400000).toISOString().replace("T", " ")
  let weg = 0
  try {
    const alt = $app.findRecordsByFilter("chat_inbox", "created < {:t}", "created", 500, 0, { t: grenze })
    for (let i = 0; i < alt.length; i++) {
      try { $app.delete(alt[i]); weg++ } catch (err) { /* nächster */ }
    }
  } catch (err) {
    console.log("[chat_inbox_expiry] " + (err && err.message ? err.message : err))
  }
  if (weg) console.log(`[chat_inbox_expiry] ${weg} nicht abgeholte Nachricht(en) älter als ${tage} Tage entfernt`)
})


// =====================================================================
// Verwaiste Anwesenheiten — `objects.type = player` ohne Lebenszeichen.
//
// Ein laufender Client schreibt seine Anwesenheit alle paar Sekunden, und
// der Hook `stampeAnwesenheit` setzt dabei `state.seenAt`. Was tagelang
// unberührt bleibt, gehört einem Client, der weg ist. Solche Geister
// sammeln sich (eine vom 31.08. stand neben der lebenden Anwesenheit
// desselben Kontos, ohne Aktionen — eine Persona hat es gemeldet).
// `presence.stale_days`, Vorgabe 7, 0 = nie. Wie bei object_expiry:
// der Filter schränkt ein, die Schleife entscheidet.
// =====================================================================
cronAdd("presence_cleanup", "49 * * * *", () => {
  const { einstellung } = require(`${__hooks}/gastkonten.js`)
  const { jsonObject } = require(`${__hooks}/utf8.js`)
  let tage = Number(einstellung($app, "presence.stale_days", 7))
  if (!isFinite(tage) || tage <= 0) return
  const grenzeIso = new Date(Date.now() - tage * 86400000).toISOString()
  let weg = 0, uebersprungen = 0
  try {
    const kandidaten = $app.findRecordsByFilter("objects",
      "type = 'player' && state.seenAt < {:t}", "created", 200, 0, { t: grenzeIso })
    for (let i = 0; i < kandidaten.length; i++) {
      let seen
      try { seen = jsonObject(kandidaten[i].get("state"), {}).seenAt } catch (err) { uebersprungen++; continue }
      if (typeof seen !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(seen) || seen >= grenzeIso) { uebersprungen++; continue }
      try { $app.delete(kandidaten[i]); weg++ } catch (err) { uebersprungen++ }
    }
  } catch (err) {
    console.log("[presence_cleanup] " + (err && err.message ? err.message : err))
  }
  if (weg || uebersprungen) {
    console.log(`[presence_cleanup] ${weg} verwaiste Anwesenheit(en) älter als ${tage} Tage entfernt`
      + (uebersprungen ? `, ${uebersprungen} übersprungen` : ""))
  }
})


routerAdd("POST", "/api/objects/{id}/quest/publish", (e) => {
  try {
    const { parseState, activeEscrowOf, callDataOf, idList, validateSpecs } = require(`${__hooks}/quests.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })
    if (call.get("owner") !== user.id) return e.json(403, { error: "only the issuer may publish this call" })

    const body = info.body || {}
    const rewardIds = idList(body.rewardItems)
    const requireIds = idList(body.requiresItems)
    const specs = Array.isArray(body.requires) ? body.requires : []
    if (!rewardIds.length) {
      return e.json(400, { error: "rewardItems must list at least one item you own — rewards are never minted" })
    }
    const specCheck = validateSpecs(specs)
    if (!specCheck.ok) return e.json(400, { error: specCheck.error })

    // „Erhöhen darf man immer, kürzen nie." Sobald jemand mitarbeitet, ist die
    // Ausschreibung eine Zusage — der Aussteller darf noch etwas drauflegen,
    // aber nichts zurücknehmen. Ohne diese Prüfung stand die Regel nur als
    // Satz in der Oberfläche und war serverseitig frei umgehbar.
    {
      const cVorher = callDataOf(parseState(call))
      const inArbeit = cVorher.status === "claimed" || cVorher.status === "pending"
      if (inArbeit) {
        const alt = idList(cVorher.rewardItems)
        for (let i = 0; i < alt.length; i++) {
          if (rewardIds.indexOf(alt[i]) < 0) {
            // `code` ist der stabile Teil: Der Client macht daraus einen Satz in
            // der Sprache des Lesers. Der englische Text bleibt als Rückfall
            // stehen — er soll im Log lesbar sein.
            return e.json(409, {
              error: "someone is working on this call — the reward may be raised, not reduced",
              code: "reward_reduced",
            })
          }
        }
      }
    }

    // Wiederholbar: pro Durchlauf wird nur ein Teil des Vorrats ausgezahlt.
    // Der Vorrat begrenzt damit die Wiederholungen — es kann nie mehr
    // herausgegeben werden, als hinterlegt wurde.
    const repeatable = body.repeatable === true
    const perRun = repeatable ? Math.max(1, Number(body.rewardPerRun) || 1) : 0
    if (repeatable && perRun > rewardIds.length) {
      return e.json(400, { error: "rewardPerRun (" + perRun + ") exceeds the escrowed reward pool (" + rewardIds.length + ")" })
    }

    // Jede Belohnung muss im Inventar des Ausstellers liegen und frei sein.
    const rewards = []
    for (let i = 0; i < rewardIds.length; i++) {
      const id = rewardIds[i]
      let item
      try { item = $app.findRecordById("objects", id) }
      catch (err) { return e.json(404, { error: "reward item not found: " + id }) }
      if (item.get("carried_by") !== user.id) {
        return e.json(409, { error: "reward item is not in your inventory: " + id })
      }
      const st = parseState(item)
      const bound = activeEscrowOf($app, item, st)
      if (bound && bound !== callId) {
        return e.json(409, { error: "reward item already escrowed to another call: " + id })
      }
      rewards.push({ rec: item, state: st })
    }

    $app.runInTransaction((txApp) => {
      for (let i = 0; i < rewards.length; i++) {
        rewards[i].state.escrow = { call: callId }
        rewards[i].rec.set("state", rewards[i].state)
        txApp.save(rewards[i].rec)
      }
      const cs = parseState(call)
      const c = callDataOf(cs)
      c.rewardItems = rewardIds
      if (requireIds.length) c.requiresItems = requireIds; else delete c.requiresItems
      // Gattungs-Forderungen („3× Wolfsfell") — normalisiert ablegen.
      if (specs.length) {
        const norm = []
        for (let i = 0; i < specs.length; i++) {
          const m = specs[i].match || {}
          const entry = { match: {}, count: Number(specs[i].count == null ? 1 : specs[i].count) || 1 }
          if (m.type) entry.match.type = String(m.type)
          if (m.name) entry.match.name = String(m.name)
          if (m.tag) entry.match.tag = String(m.tag)
          norm.push(entry)
        }
        c.requires = norm
      } else delete c.requires
      // Wer entscheidet über den Abschluss? Nur "agent" weicht vom Default ab.
      // Zulässige Abnahmewege — siehe „Wer nimmt ab?" in quests.js.
      // Alles Unbekannte fällt auf "items" zurück: ein Auftrag mit
      // unverstandenem Verfahren wäre sonst nie abschließbar.
      const v = String(body.verify || "")
      c.verify = (v === "agent" || v === "issuer" || v === "crowd" || v === "group") ? v : "items"
      // Prüfgruppe nur bei verify:"group" — sonst stünde eine Gruppe im
      // Datensatz, die niemand auswertet.
      // Übergangszeit: Eine ältere App schickt noch `pruefgruppe`.
      const pruefgruppe = body.reviewGroup || body.pruefgruppe
      if (c.verify === "group" && pruefgruppe) c.reviewGroup = String(pruefgruppe)
      else if (c.verify !== "group") delete c.reviewGroup
      if (repeatable) { c.repeatable = true; c.rewardPerRun = perRun }
      else { delete c.repeatable; delete c.rewardPerRun }
      // Veröffentlichen heißt: der Aussteller bietet den Auftrag (neu) an →
      // Lebenszyklus zurücksetzen. Sonst bliebe ein bereits erledigter Auftrag
      // für immer "done" und ließe sich mit frischer Belohnung nicht wiederbeleben.
      c.status = "open"
      // Zeitpunkt der Ausschreibung. Daran hängt die Wartezeit, nach der ein
      // zunächst nur bei der Figur angebotener Auftrag zusätzlich gelistet wird
      // (siehe GET /api/quests/near). Ohne eigenen Stempel zählte das
      // Anlegedatum des Objekts — bei einem wiederbelebten Auftrag also ein
      // Datum von vor Wochen.
      c.publishedAt = new Date().toISOString()
      delete c.offered
      delete c.claimedBy
      delete c.completedBy
      delete c.pendingBy
      cs.call = c
      call.set("state", cs)
      txApp.save(call)
    })

    // Den GESPEICHERTEN Stand zurückgeben: der Client soll seine Ansicht daraus
    // auffrischen und nicht aus dem Cache, der per Realtime noch nachhinkt.
    const saved = callDataOf(parseState($app.findRecordById("objects", callId)))
    return e.json(200, { ok: true, id: callId, call: saved, rewardItems: rewardIds, requiresItems: requireIds })
  } catch (err) {
    console.log("[quest.publish] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/objects/{id}/quest/accept — Auftrag annehmen (jeder mit view-Recht).
routerAdd("POST", "/api/objects/{id}/quest/accept", (e) => {
  try {
    const { resolveEffective } = require(`${__hooks}/permissions.js`)
    const { parseState, callDataOf, istAbgelaufen, markiereAbgelaufen, annahmeOrtPruefen } = require(`${__hooks}/quests.js`)
    const { karmaReicht } = require(`${__hooks}/karma.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const eff = resolveEffective(user, call)
    if ((eff.rights || []).indexOf("view") === -1) {
      return e.json(403, { error: "not allowed to see this call" })
    }

    const st = parseState(call)
    const c = callDataOf(st)
    if (c.status === "done") return e.json(409, { error: "call already completed" })
    if (c.status === "cancelled") return e.json(409, { error: "call was cancelled" })

    // Frist zuerst: ein abgelaufener Auftrag lässt sich nicht mehr annehmen,
    // und der Stand wird gleich mitgeschrieben (lazy expiry).
    if (istAbgelaufen(c)) {
      if (markiereAbgelaufen(c)) {
        st.call = c
        call.set("state", st)
        try { $app.save(call) } catch (err) {}
      }
      return e.json(409, { error: "call expired", status: "expired", deadline: c.deadline })
    }

    if (c.claimedBy && c.claimedBy !== user.id) {
      return e.json(409, { error: "call already claimed by someone else" })
    }

    // Den EIGENEN Auftrag zu erledigen ist der Sonderfall, nicht der Normalfall.
    //
    // Erlaubt ist er in zwei Lagen: als PROBELAUF (dann fliesst nichts und
    // niemand sonst sieht ihn) oder mit Superuser-Recht. Sonst 403 — hier
    // beim Annehmen, damit niemand erst hinlaeuft und beim Melden scheitert.
    const eigenerAuftrag = String(call.get("owner") || "") === user.id
    if (eigenerAuftrag && c.dryRun !== true) {
      const { istSuperuser } = require(`${__hooks}/superuser.js`)
      const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
      const su = istSuperuser($app, user.id, transitiveGroupsOf)
      if (!su.ok) {
        return e.json(403, {
          error: "you cannot take on your own call — publish it as a trial run to test it",
          code: "own_call_not_allowed",
        })
      }
    }

    // Karma-Bedingung: `state.call.karma` ist die geforderte STUFE (0–5).
    // Geprüft wird gegen den serverseitig geführten Punktestand — der Client
    // kann ihn nicht setzen (siehe Hook „karma_points" oben).
    const noetig = Number(c.karma) || 0
    if (noetig > 0) {
      const k = karmaReicht($app, user.id, noetig)
      if (!k.ok) {
        return e.json(403, {
          error: "karma level " + k.noetig + " required, you have " + k.stufe,
          karma: k.stufe, karmaRequired: k.noetig
        })
      }
    }

    // „Nur vor Ort annehmen" — ZULETZT geprüft, weil es die einzige Bedingung
    // ist, die sich durch Hingehen erfüllen lässt. Karma und Frist zuerst zu
    // melden erspart einen Weg, der ohnehin nichts gebracht hätte.
    //
    // Der Standort kommt je nach Freigabe-Stufe als Koordinate oder nur als
    // „ich bin im Umkreis"; beides beantwortet die Frage, nur das eine ohne
    // einen Ort preiszugeben. Fehlt beides, wird nicht geraten — der Client
    // bekommt gesagt, was ihm fehlt.
    const ort = annahmeOrtPruefen(call, c, info.body || {})
    if (!ort.ok) {
      const fehltPosition = ort.grund === "keine-position"
      return e.json(403, {
        error: fehltPosition
          ? "this call can only be accepted on site, but no position was provided"
          : "too far away to accept this call",
        code: fehltPosition ? "accept_needs_position" : "accept_too_far",
        maxDistanceM: ort.grenzeM,
        distanceM: ort.entfernungM === null ? null : Math.round(ort.entfernungM),
      })
    }

    c.status = "claimed"
    c.claimedBy = user.id
    st.call = c
    call.set("state", st)
    $app.save(call)
    return e.json(200, { ok: true, id: callId, status: c.status })
  } catch (err) {
    console.log("[quest.accept] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/objects/{id}/quest/complete — Abschluss anfordern.
//
// verify: "items" (Default) → Server prüft deterministisch (geforderte Items +
//   gedeckte Treuhand) und tauscht sofort atomar.
// verify: "agent" → Server zahlt NICHT aus. Er prüft nur die harten
//   Voraussetzungen, setzt den Auftrag auf "pending" und überlässt die
//   inhaltliche Entscheidung dem Aussteller-Agent (Monster erlegt? Ort
//   erreicht? …). Der ruft danach quest/approve bzw. quest/reject.
routerAdd("POST", "/api/objects/{id}/quest/complete", (e) => {
  try {
    const { resolveEffective, recomputeForObject } = require(`${__hooks}/permissions.js`)
    const { parseState, callDataOf, resolveSwap, executeSwap,
            istAbgelaufen, markiereAbgelaufen,
            noetigeStimmen, neueEinreichung, pruefeNachweis,
            brauchtAbnahme } = require(`${__hooks}/quests.js`)
    const { karmaFuerAbschluss } = require(`${__hooks}/karma.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const eff = resolveEffective(user, call)
    if ((eff.rights || []).indexOf("view") === -1) {
      return e.json(403, { error: "not allowed to see this call" })
    }

    const st = parseState(call)
    const c = callDataOf(st)
    if (c.status === "done") return e.json(409, { error: "call already completed" })
    if (c.status === "cancelled") return e.json(409, { error: "call was cancelled" })

    // Frist gilt auch beim Abschluss: Wer die Zeit überzieht, bekommt nicht
    // ausgezahlt. Sonst wäre die Frist eine Bitte, keine Bedingung.
    if (istAbgelaufen(c)) {
      if (markiereAbgelaufen(c)) {
        st.call = c
        call.set("state", st)
        try { $app.save(call) } catch (err) {}
      }
      return e.json(409, { error: "call expired", status: "expired", deadline: c.deadline })
    }

    // DIE EIGENTLICHE GRENZE. Beim Annehmen steht dieselbe Regel, aber nur als
    // freundliche fruehe Absage — wer die Route direkt aufruft, kaeme daran
    // vorbei. Hier nicht.
    if (String(call.get("owner") || "") === user.id && c.dryRun !== true) {
      const { istSuperuser } = require(`${__hooks}/superuser.js`)
      const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
      if (!istSuperuser($app, user.id, transitiveGroupsOf).ok) {
        return e.json(403, {
          error: "you cannot complete your own call — publish it as a trial run to test it",
          code: "own_call_not_allowed",
        })
      }
    }

    if (c.claimedBy && c.claimedBy !== user.id) {
      return e.json(403, { error: "call is claimed by someone else" })
    }

    // Nachweis zuerst: Fehlt er, ist der Auftrag nicht gemeldet, sondern
    // unvollständig. Das soll der Bearbeiter erfahren, bevor irgendetwas
    // anderes passiert — und der Prüfer soll ihn später vorliegen haben.
    // Beweisbilder: Der Client legt sie VOR dem Melden in `quest_proofs` ab
    // (dort greifen Dateifeld, Größen- und Typprüfung) und schickt hier nur die
    // Kennung. Ohne diese Prüfung könnte jemand die Kennung einer FREMDEN
    // Einreichung mitschicken und sich deren Bilder als eigenen Nachweis
    // anrechnen lassen.
    const eingang = (info.body || {}).proof || {}
    if (eingang.proofId) {
      let beleg
      try { beleg = $app.findRecordById("quest_proofs", String(eingang.proofId)) }
      catch (err) { return e.json(400, { error: "proof record not found", code: "proof_not_found" }) }
      if (beleg.get("user") !== user.id) {
        return e.json(403, { error: "that proof belongs to someone else", code: "proof_foreign" })
      }
      if (beleg.get("call") !== callId) {
        return e.json(400, { error: "that proof belongs to another call", code: "proof_other_call" })
      }
      const dateien = beleg.get("images")
      if (!dateien || !dateien.length) {
        return e.json(400, { error: "proof record has no images", code: "proof_empty" })
      }
    }

    const nw = pruefeNachweis(call, c, eingang)
    if (!nw.ok) {
      return e.json(400, { error: "proof incomplete", missing: nw.fehlend })
    }

    // Harte Voraussetzungen gelten in BEIDEN Modi — ein Agent soll nicht über
    // eine ungedeckte Belohnung entscheiden müssen.
    const swap = resolveSwap($app, call, c, user.id)
    if (!swap.ok) return e.json(swap.code, { error: swap.error })

    if (brauchtAbnahme(c.verify)) {
      c.status = "pending"
      c.pendingBy = user.id
      // Jede Einreichung bekommt eine eigene Kennung. Beim zweiten Anlauf
      // zählen die Stimmen des ersten damit NICHT mehr mit.
      c.submission = neueEinreichung()
      if (c.verify === "crowd") c.votesNeeded = noetigeStimmen(c)
      // Der Nachweis wandert mit in den Datensatz — ohne ihn säße der Prüfer
      // vor einer Behauptung ohne Anhaltspunkt.
      c.submissionProof = nw.gespeichert
      c.submittedAt = new Date().toISOString()
      st.call = c
      call.set("state", st)
      $app.save(call)   // Realtime-Update → Aussteller-Agent bzw. Schwarm sehen "pending"
      return e.json(202, {
        ok: true, id: callId, status: "pending", submission: c.submission,
        votesNeeded: c.verify === "crowd" ? c.votesNeeded : undefined,
        message: c.verify === "crowd" ? "awaiting crowd confirmation"
          : (c.verify === "group" ? "awaiting review group" : "awaiting issuer verification")
      })
    }

    const moved = executeSwap($app, call, st, c, swap, user.id)
    for (let i = 0; i < moved.length; i++) {
      try { recomputeForObject(moved[i]) } catch (_) {}   // Eigentum gewechselt
    }
    // Karma NACH dem Tausch: Es ist die Nebenwirkung eines tatsächlich
    // ausgezahlten Auftrags, nicht einer erfolgreichen Prüfung.
    // Hier hat der SERVER entschieden — kein Abnahme-Bonus.
    const karmaNeu = karmaFuerAbschluss($app, user.id, callId, c.verify)
    // Status NICHT hart "done": ein wiederholbarer Auftrag steht danach wieder
    // auf "open", solange der Vorrat reicht — executeSwap hat c.status gesetzt.
    return e.json(200, {
      ok: true, id: callId, status: c.status,
      rewardsLeft: (c.rewardItems || []).length, completions: c.completions || 1,
      repeatable: c.repeatable === true,
      karma: karmaNeu
    })
  } catch (err) {
    console.log("[quest.complete] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/objects/{id}/quest/approve — NUR der Aussteller (Agent).
// Body: { user?: "<completerId>",           (sonst pendingBy, sonst claimedBy)
//         requiresItems?: [objectId, …] }   zusätzlich einzuziehende Instanzen
//
// Der Agent hat seine EIGENE Bedingung geprüft (Monster erlegt, Ort erreicht,
// beliebige Logik) und gibt hier frei. Über `requiresItems` kann er dabei selbst
// bestimmen, WELCHE Gegenstände eingezogen werden — so lassen sich Mengen-/
// Gattungs-/Sonderregeln komplett agent-seitig abbilden. Der Server prüft
// weiterhin, dass diese Items dem Spieler gehören und dass die Belohnung gedeckt
// ist, und führt den Tausch atomar aus: ein Agent kann also nur die von IHM
// hinterlegte Treuhand freigeben, niemals etwas erzeugen.
routerAdd("POST", "/api/objects/{id}/quest/approve", (e) => {
  try {
    const { recomputeForObject } = require(`${__hooks}/permissions.js`)
    const { parseState, callDataOf, idList, resolveSwap, executeSwap } = require(`${__hooks}/quests.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const st = parseState(call)
    const c = callDataOf(st)
    // Wer entscheiden darf, hängt am Abnahmeweg: der Aussteller immer, bei
    // verify:"group" zusätzlich die benannte Prüfgruppe (transitiv, wie überall).
    const { darfAbnehmen } = require(`${__hooks}/quests.js`)
    const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
    const erlaubt = darfAbnehmen($app, call, c, user.id, transitiveGroupsOf)
    if (!erlaubt.ok) return e.json(403, { error: erlaubt.grund })
    if (c.status === "done") return e.json(409, { error: "call already completed" })
    if (c.status === "cancelled") return e.json(409, { error: "call was cancelled" })

    const body = info.body || {}
    const completerId = String(body.user || c.pendingBy || c.claimedBy || "").trim()
    if (!completerId) {
      return e.json(409, { error: "no completer to approve — pass 'user' or wait for a claim/completion request" })
    }

    // Der Agent darf zusätzlich konkrete Instanzen benennen (eigene Logik).
    const swap = resolveSwap($app, call, c, completerId, idList(body.requiresItems))
    if (!swap.ok) return e.json(swap.code, { error: swap.error })

    const moved = executeSwap($app, call, st, c, swap, completerId)
    for (let i = 0; i < moved.length; i++) {
      try { recomputeForObject(moved[i]) } catch (_) {}
    }
    // Hier hat ein MENSCH abgenommen (Aussteller oder Prüfgruppe) — dafür
    // gibt es zusätzlich zum Abschluss den Abnahme-Bonus.
    const { karmaFuerAbschluss, karmaFuerPruefer } = require(`${__hooks}/karma.js`)
    const karmaNeu = karmaFuerAbschluss($app, completerId, callId, c.verify)
    // Wer abgenommen hat, bekommt ebenfalls etwas — aber nur, wenn es nicht
    // der Aussteller selbst war: Der prüft seinen eigenen Auftrag und würde
    // sich sonst fürs Ausschreiben bezahlen.
    if (user.id !== completerId && String(call.get("owner") || "") !== user.id) {
      karmaFuerPruefer($app, user.id, callId)
    }
    return e.json(200, {
      ok: true, id: callId, status: c.status, completedBy: completerId,
      collected: swap.required.length, rewardsLeft: (c.rewardItems || []).length,
      repeatable: c.repeatable === true, karma: karmaNeu
    })
  } catch (err) {
    console.log("[quest.approve] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/objects/{id}/quest/reject — NUR der Aussteller (Agent).
// Body: { reason?: "…" }  → Auftrag geht zurück in den Umlauf, Treuhand bleibt.
routerAdd("POST", "/api/objects/{id}/quest/reject", (e) => {
  try {
    const { parseState, callDataOf } = require(`${__hooks}/quests.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const st = parseState(call)
    const c = callDataOf(st)
    // Wer entscheiden darf, hängt am Abnahmeweg: der Aussteller immer, bei
    // verify:"group" zusätzlich die benannte Prüfgruppe (transitiv, wie überall).
    const { darfAbnehmen } = require(`${__hooks}/quests.js`)
    const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
    const erlaubt = darfAbnehmen($app, call, c, user.id, transitiveGroupsOf)
    if (!erlaubt.ok) return e.json(403, { error: erlaubt.grund })
    if (c.status === "done") return e.json(409, { error: "call already completed" })

    const body = info.body || {}
    const reason = body.reason ? String(body.reason).slice(0, 500) : null
    // Zurück in den Umlauf: bleibt beim Beanspruchenden, wenn es einen gibt.
    c.status = c.claimedBy ? "claimed" : "open"
    delete c.pendingBy
    if (reason) c.rejectReason = reason; else delete c.rejectReason
    st.call = c
    call.set("state", st)
    $app.save(call)
    return e.json(200, { ok: true, id: callId, status: c.status, reason: reason })
  } catch (err) {
    console.log("[quest.reject] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// ---------------------------------------------------------------------
// GET /api/quests/near?lat=&lon=&radius=&mine=1 — Aufträge einer Gegend.
//
// Warum eine eigene Route und nicht ein Filter auf `objects`: Drei Dinge lassen
// sich nicht als Filterausdruck schreiben.
//
//   1. „Angeboten" ist eine ZEITFRAGE. Ein Auftrag, den eine Figur vergibt, ist
//      zunächst nur im Gespräch mit ihr zu haben (`listed: false`). Nimmt ihn
//      dort niemand an, gehört er nach `anbietenNachH` Stunden zusätzlich in
//      die Liste. Das wird hier LAZY ausgewertet und zurückgeschrieben — aus
//      demselben Grund wie bei der Frist: Was nur tickt, solange ein Agent
//      läuft, ist keine Regel.
//   2. „Kann ich das annehmen?" hängt am Karma des Fragenden.
//   3. Abgelaufenes soll gar nicht erst als verfügbar erscheinen.
//
// Der Client bekommt damit genau die Liste, die er anzeigen kann — statt selbst
// Regeln nachzubauen, die serverseitig ohnehin noch einmal geprüft werden.
// ---------------------------------------------------------------------
routerAdd("GET", "/api/quests/near", (e) => {
  try {
    const { resolveEffective, transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
    const { parseState, callDataOf, istAbgelaufen, markiereAbgelaufen,
            abstandM, noetigeStimmen, zaehleStimmen, darfAbnehmen,
            brauchtAbnahme } = require(`${__hooks}/quests.js`)
    const { karmaStufe, karmaPunkte } = require(`${__hooks}/karma.js`)
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    const q = info.query || {}
    const lat = Number(q.lat), lon = Number(q.lon)
    const radius = Math.min(50000, Math.max(50, Number(q.radius) || 2000))
    const nurMeine = String(q.mine || "") === "1"
    const hatOrt = isFinite(lat) && isFinite(lon)

    let alle = []
    try {
      alle = $app.findRecordsByFilter("objects", 'type = "call"', "-updated", 500, 0) || []
    } catch (err) { alle = [] }

    const meineStufe = karmaStufe(karmaPunkte($app, user.id))
    const jetzt = Date.now()
    const raus = []

    // EINMAL fuer die ganze Anfrage, nicht je Auftrag: Die Superuser-Pruefung
    // liest eine Einstellung und loest Gruppen auf. In einer Schleife ueber
    // hunderte Auftraege waere das die teuerste Zeile der Route.
    let superuser = false
    try {
      const { istSuperuser } = require(`${__hooks}/superuser.js`)
      const { transitiveGroupsOf } = require(`${__hooks}/permissions.js`)
      superuser = istSuperuser($app, user.id, transitiveGroupsOf).ok
    } catch (err) { /* im Zweifel kein Sonderrecht */ }

    // Gruppen EINMAL auflösen, nicht je Auftrag: die Auflösung läuft transitiv
    // über Untergruppen und ist der teuerste Teil der Rechteprüfung.
    let meineGruppen = null
    const gruppenVon = (uid) => {
      if (String(uid) !== user.id) return transitiveGroupsOf($app, uid) || []
      if (meineGruppen === null) meineGruppen = transitiveGroupsOf($app, uid) || []
      return meineGruppen
    }

    // Namen der Belohnungs-Gegenstände. Ohne sie stünde in der Liste nur
    // „3× Belohnung". Ein Auftrag zahlt selten mehr als eine Handvoll Dinge und
    // Aufträge derselben Ausschreibung greifen auf dieselben Gattungen zurück —
    // deshalb ein Cache und eine Obergrenze, statt die Liste zu einer
    // unbegrenzten Zahl von Einzelabfragen ausarten zu lassen.
    const namenCache = {}
    let lookups = 0

    // Anzeigename des Ausstellers. In der Liste steht „von …" — eine Konto-ID
    // wäre dort so unbrauchbar wie im Gespräch. Bevorzugt der selbstgewählte
    // `username`; ein Konto ohne beides bleibt namenlos statt als ID zu enden.
    const nameCache = {}
    const kontoName = (uid) => {
      const id = String(uid || "")
      if (!id) return ""
      if (!(id in nameCache)) {
        try {
          const u = $app.findRecordById("users", id)
          nameCache[id] = String(u.get("username") || u.get("name") || "")
        } catch (err) { nameCache[id] = "" }
      }
      return nameCache[id]
    }
    const belohnungText = (ids) => {
      const zaehler = {}
      for (let i = 0; i < ids.length; i++) {
        const id = String(ids[i])
        if (!(id in namenCache)) {
          if (lookups >= 200) { namenCache[id] = "" }
          else {
            lookups++
            try { namenCache[id] = String($app.findRecordById("objects", id).get("name") || "") }
            catch (err) { namenCache[id] = "" }
          }
        }
        const n = namenCache[id] || "Belohnung"
        zaehler[n] = (zaehler[n] || 0) + 1
      }
      const teile = []
      for (const n in zaehler) teile.push({ was: n, anzahl: zaehler[n] })
      return teile
    }

    for (let i = 0; i < alle.length; i++) {
      const call = alle[i]
      const meins = String(call.get("owner") || "") === user.id
      if (nurMeine && !meins) continue

      // Sichtbarkeit wie überall über die Rechte — kein Sonderweg.
      if (!meins) {
        const eff = resolveEffective(user, call)
        if ((eff.rights || []).indexOf("view") === -1) continue
        // Ein Probelauf gehört seinem Autor allein. Er ist zum Ausprobieren da,
        // nicht zum Mitspielen — und weil er nichts auszahlt, wäre er für
        // andere ohnehin nur eine Enttäuschung. Geprüft wird NACH den Rechten:
        // Wer den Auftrag gar nicht sehen darf, soll auch nicht erfahren, dass
        // es ihn gibt.
        if (callDataOf(parseState(call)).dryRun === true) continue
      }

      const cLat = Number(call.get("lat")), cLon = Number(call.get("lon"))
      let entfernung = null
      if (hatOrt) {
        if (!isFinite(cLat) || !isFinite(cLon)) continue
        entfernung = abstandM(lat, lon, cLat, cLon)
        if (entfernung > radius) continue
      }

      const st = parseState(call)
      const c = callDataOf(st)
      let geaendert = false

      // Abgelaufenes stilllegen, sobald es jemand sieht.
      if (istAbgelaufen(c) && markiereAbgelaufen(c)) geaendert = true

      // Wartezeit vorbei → zusätzlich listen, Zustand „angeboten".
      const wartetStd = Number(c.listAfterHours) || 0
      let angeboten = false
      if (c.listed === false && wartetStd > 0 && c.status === "open") {
        const seit = Date.parse(c.publishedAt || call.get("created"))
        if (isFinite(seit) && (jetzt - seit) >= wartetStd * 3600000) {
          c.listed = true
          c.offered = true
          geaendert = true
        }
      }
      angeboten = c.offered === true

      if (geaendert) {
        st.call = c
        call.set("state", st)
        try { $app.save(call) } catch (err) {}
      }

      // Nicht gelistete Aufträge gehören nicht in die Regionsliste — beim
      // eigenen Bestand („Meine") schon, sonst sähe man seine eigenen
      // Entwürfe nicht.
      if (!meins && c.listed === false) continue

      const noetigesKarma = Number(c.karma) || 0
      const frei = c.status === "open" || (!c.claimedBy && c.status !== "done" && c.status !== "cancelled" && c.status !== "expired")
      const verify = c.verify || "items"
      const bearbeiter = c.claimedBy || null
      const wartet = c.status === "pending"

      // Darf ich über DIESE Einreichung entscheiden?
      //
      // Der Bearbeiter nie — sonst nähme er sich selbst ab. Beim Schwarm
      // entscheidet nicht der Aussteller (er hat approve/reject), sondern jeder
      // andere, der noch nicht gestimmt hat; bei Aussteller- und Gruppenabnahme
      // dieselbe Prüfung wie in quest/approve, damit die Liste nicht mehr
      // anbietet, als die Route hergibt.
      let darfPruefen = false
      let stimmen = null
      if (wartet && bearbeiter !== user.id) {
        if (verify === "crowd") {
          const s = zaehleStimmen($app, call.id, c.submission || "")
          const schonGestimmt = (s.waehler || []).indexOf(user.id) !== -1
          stimmen = { ja: s.ja, nein: s.nein, noetig: noetigeStimmen(c), meine: schonGestimmt }
          darfPruefen = !meins && !schonGestimmt
        } else if (brauchtAbnahme(verify)) {
          darfPruefen = darfAbnehmen($app, call, c, user.id, gruppenVon).ok
        }
      }

      // Der Nachweis ist für die Abnahme da — und für den, der ihn eingereicht
      // hat. Sonst hätte jeder Vorbeikommende Fotos und Notizen fremder Leute.
      const darfNachweisSehen = darfPruefen || meins || bearbeiter === user.id

      raus.push({
        id: call.id,
        name: call.get("name"),
        summary: c.summary || "",
        kurz: c.summary || "",                          // Übergang: alte App
        task: c.task || "",
        place: c.place || "",
        ort: c.place || "",                             // Übergang: alte App
        lat: cLat, lon: cLon,
        distanceM: entfernung === null ? null : Math.round(entfernung),
        owner: call.get("owner"),
        ownerName: kontoName(call.get("owner")),
        mine: meins,
        status: c.status || "open",
        // Ein Auftrag, der nie veröffentlicht wurde, ist ein Entwurf. Ohne
        // diesen Stempel sähe er wie ein offener Auftrag aus, für den nur
        // niemand die Treuhand gebunden hat.
        published: !!c.publishedAt,
        offered: angeboten,
        angeboten: angeboten,                           // Übergang: alte App
        listed: c.listed !== false,
        listAfterHours: Number(c.listAfterHours) || 0,
        anbietenNachH: Number(c.listAfterHours) || 0,   // Übergang: alte App
        deadline: c.deadline || null,
        karmaRequired: noetigesKarma,
        karmaOk: meineStufe >= noetigesKarma,
        verify: verify,
        reviewGroup: c.reviewGroup || null,
        pruefgruppe: c.reviewGroup || null,             // Übergang: alte App
        votesNeeded: verify === "crowd" ? noetigeStimmen(c) : null,
        votes: stimmen,
        proof: Array.isArray(c.proof) ? c.proof : [],
        nachweis: Array.isArray(c.proof) ? c.proof : [],    // Übergang: alte App
        // Probelauf: nur fuer den Autor sichtbar, zahlt nichts aus.
        dryRun: c.dryRun === true,
        probelauf: c.dryRun === true,                   // Übergang: alte App
        // 0 = überall annehmbar. Der Client entscheidet damit, ob er den Knopf
        // anbietet, und was er beim Annehmen über den Standort mitschickt.
        acceptRadiusM: Number(c.acceptRadiusM) || 0,
        annahmeRadiusM: Number(c.acceptRadiusM) || 0,   // Übergang: alte App
        // 0 = der Auftrag sagt nichts; dann gilt beim Melden VOR_ORT_RADIUS_M.
        onSiteRadiusM: Number(c.onSiteRadiusM) || 0,
        vorOrtRadiusM: Number(c.onSiteRadiusM) || 0,    // Übergang: alte App
        rewards: (c.rewardItems || []).length,
        rewardParts: belohnungText(c.rewardItems || []),
        repeatable: c.repeatable === true,
        rewardPerRun: Number(c.rewardPerRun) || 0,
        rewardStep: Number(c.rewardStep) || 0,
        steigt: Number(c.rewardStep) || 0,              // Übergang: alte App
        requires: Array.isArray(c.requires) ? c.requires.length : 0,
        // Die Gattungen selbst, damit der Auftrags-Editor sie beim Ändern
        // wieder anzeigen kann — mit der blossen Anzahl liesse sich ein Auftrag
        // nur bearbeiten, indem man seine Forderungen neu eintippt.
        requiresSpecs: Array.isArray(c.requires) ? c.requires : [],
        claimedBy: bearbeiter,
        pendingBy: c.pendingBy || null,
        pendingByName: c.pendingBy ? kontoName(c.pendingBy) : null,
        submittedAt: c.submittedAt || null,
        submissionProof: darfNachweisSehen ? (c.submissionProof || null) : null,
        // ZWEI VERSCHIEDENE FRAGEN, und sie auseinanderzuhalten ist der Punkt:
        //
        //   canAccept — kann ich ihn GERADE JETZT annehmen? Wird falsch, sobald
        //               ihn jemand hat.
        //   canPlay   — darf ich diesen Auftrag ueberhaupt selbst spielen?
        //               Bleibt wahr, auch nachdem ich ihn angenommen habe.
        //
        // Der Client hatte anfangs nur `canAccept` und leitete daraus beides ab.
        // Folge: Kaum angenommen, verschwanden ALLE Knoepfe — auch „Erledigt
        // melden". Der eigene Probelauf liess sich annehmen und danach nicht
        // mehr abschliessen.
        canPlay: !meins || c.dryRun === true || superuser,
        canAccept: (!meins || c.dryRun === true || superuser)
          && frei && meineStufe >= noetigesKarma && !istAbgelaufen(c),
        canVerify: darfPruefen,
      })
    }

    if (hatOrt) raus.sort(function (a, b) { return (a.distanceM || 0) - (b.distanceM || 0) })
    return e.json(200, { quests: raus, karma: meineStufe })
  } catch (err) {
    console.log("[quests.near] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// ---------------------------------------------------------------------
// POST /api/objects/{id}/quest/confirm — Schwarm-Abnahme.
// Body: { verdict: "ok" | "nein", note?: "…" }
//
// Für Aufträge mit verify:"crowd". Andere Spieler bestätigen (oder widersprechen)
// einer Einreichung; ab `votesNeeded` Ja-Stimmen zahlt der SERVER aus — nicht
// der Schwarm. Der Schwarm entscheidet nur, ob die Bedingung erfüllt ist; ob die
// Belohnung gedeckt ist, prüft weiterhin resolveSwap.
//
// Bewusste Einschränkungen:
//   • Der Einreicher stimmt nicht über sich selbst ab.
//   • Der Aussteller auch nicht — er hat eigene Wege (approve/reject) und wäre
//     als Partei zugleich Schiedsrichter.
//   • Eine Stimme je Person und Einreichungs-Durchgang (Unique-Index).
//   • Genug Nein-Stimmen schicken die Einreichung zurück in „claimed": der
//     Bearbeiter behält den Auftrag und kann nachbessern. Ihn zu verlieren,
//     weil drei Leute den falschen Ort angeschaut haben, wäre unverhältnismäßig.
// ---------------------------------------------------------------------
routerAdd("POST", "/api/objects/{id}/quest/confirm", (e) => {
  try {
    const { resolveEffective, recomputeForObject } = require(`${__hooks}/permissions.js`)
    const { parseState, callDataOf, resolveSwap, executeSwap,
            istAbgelaufen, markiereAbgelaufen,
            noetigeStimmen, zaehleStimmen } = require(`${__hooks}/quests.js`)
    const { karmaFuerAbschluss, karmaFuerPruefer } = require(`${__hooks}/karma.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    const body = info.body || {}
    const verdict = String(body.verdict || "").toLowerCase() === "nein" ? "nein" : "ok"
    const note = body.note ? String(body.note).slice(0, 500) : ""

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const eff = resolveEffective(user, call)
    if ((eff.rights || []).indexOf("view") === -1) {
      return e.json(403, { error: "not allowed to see this call" })
    }

    const st = parseState(call)
    const c = callDataOf(st)
    if (c.verify !== "crowd") return e.json(400, { error: "call is not verified by the crowd" })
    if (c.status !== "pending") return e.json(409, { error: "no submission awaiting confirmation" })
    if (!c.submission) return e.json(409, { error: "submission has no id — resubmit required" })

    if (istAbgelaufen(c)) {
      if (markiereAbgelaufen(c)) {
        st.call = c
        call.set("state", st)
        try { $app.save(call) } catch (err) {}
      }
      return e.json(409, { error: "call expired", status: "expired" })
    }

    const einreicher = String(c.pendingBy || c.claimedBy || "")
    if (user.id === einreicher) return e.json(403, { error: "you cannot confirm your own submission" })
    if (user.id === String(call.get("owner") || "")) {
      return e.json(403, { error: "the issuer decides via approve/reject, not as part of the crowd" })
    }

    // Stimme ablegen. Der Unique-Index (call, submission, voter) ist die harte
    // Grenze; der Vorab-Blick liefert nur die verständlichere Meldung.
    const vorher = zaehleStimmen($app, callId, c.submission)
    if (vorher.waehler.indexOf(user.id) !== -1) {
      return e.json(409, { error: "you already voted on this submission" })
    }
    try {
      const coll = $app.findCollectionByNameOrId("quest_confirmations")
      const stimme = new Record(coll)
      stimme.set("call", callId)
      stimme.set("submission", c.submission)
      stimme.set("voter", user.id)
      stimme.set("verdict", verdict)
      if (note) stimme.set("note", note)
      $app.save(stimme)
    } catch (err) {
      return e.json(409, { error: "vote not recorded: " + (err && err.message ? err.message : err) })
    }

    const stimmen = zaehleStimmen($app, callId, c.submission)
    const noetig = Number(c.votesNeeded) || noetigeStimmen(c)

    // Noch nicht entschieden — Zwischenstand melden.
    if (stimmen.ja < noetig && stimmen.nein < noetig) {
      return e.json(200, {
        ok: true, id: callId, status: c.status, decided: false,
        yes: stimmen.ja, no: stimmen.nein, votesNeeded: noetig
      })
    }

    // Abgelehnt: zurück zum Bearbeiter, er darf nachbessern.
    if (stimmen.nein >= noetig) {
      c.status = c.claimedBy ? "claimed" : "open"
      delete c.pendingBy
      delete c.submission
      c.rejectReason = "vom Schwarm abgelehnt (" + stimmen.nein + " von " + noetig + ")"
      st.call = c
      call.set("state", st)
      $app.save(call)
      return e.json(200, {
        ok: true, id: callId, status: c.status, decided: true, approved: false,
        yes: stimmen.ja, no: stimmen.nein, votesNeeded: noetig
      })
    }

    // Angenommen: der Server zahlt aus — mit derselben Deckungsprüfung wie
    // überall. Reicht die Treuhand nicht, bleibt der Auftrag „pending"; die
    // Stimmen bleiben gültig, der Aussteller kann nachlegen.
    const swap = resolveSwap($app, call, c, einreicher)
    if (!swap.ok) {
      return e.json(swap.code, {
        error: swap.error, decided: true, approved: true, payout: false,
        yes: stimmen.ja, no: stimmen.nein
      })
    }
    delete c.submission
    const moved = executeSwap($app, call, st, c, swap, einreicher)
    for (let i = 0; i < moved.length; i++) {
      try { recomputeForObject(moved[i]) } catch (_) {}
    }
    // Der Schwarm ist eine menschliche Abnahme — mit Bonus.
    const karmaNeu = karmaFuerAbschluss($app, einreicher, callId, c.verify)
    // Wer abgestimmt hat, bekommt ebenfalls etwas gutgeschrieben — sonst
    // erledigt die undankbare Arbeit niemand. Bewusst klein.
    for (let i = 0; i < stimmen.waehler.length; i++) {
      karmaFuerPruefer($app, stimmen.waehler[i], callId)
    }
    return e.json(200, {
      ok: true, id: callId, status: c.status, decided: true, approved: true, payout: true,
      yes: stimmen.ja, no: stimmen.nein, votesNeeded: noetig,
      completedBy: einreicher, karma: karmaNeu,
      rewardsLeft: (c.rewardItems || []).length
    })
  } catch (err) {
    console.log("[quest.confirm] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/objects/{id}/quest/cancel — Aussteller bricht ab, Treuhand wird frei.
// POST /api/objects/{id}/quest/abandon — Bearbeiter gibt den Auftrag zurück.
//
// Nicht dasselbe wie `cancel`: Dort zieht der AUSSTELLER die Ausschreibung
// zurück und bekommt seine Treuhand frei. Hier legt der BEARBEITER nur seinen
// Anspruch nieder — der Auftrag bleibt ausgeschrieben und ist sofort wieder zu
// haben. Ohne diesen Weg bliebe ein angenommener Auftrag für immer belegt,
// sobald jemand es sich anders überlegt; die Frist griffe erst Tage später,
// und ein Auftrag ohne Frist gar nicht.
//
// Eine eingereichte Arbeit lässt sich nicht zurückziehen: Über eine laufende
// Abnahme entscheidet der Prüfer, nicht der Eingereichte. Wer nachbessern will,
// wartet die Ablehnung ab — die schickt den Auftrag ohnehin zurück auf
// "claimed".
//
// Karma bleibt unberührt. Einen Auftrag zurückzugeben ist keine Verfehlung,
// sondern besser als ihn liegen zu lassen — Abzug gibt es nur für nachgewiesene
// Verstösse.
routerAdd("POST", "/api/objects/{id}/quest/abandon", (e) => {
  try {
    const { parseState, callDataOf, istAbgelaufen, markiereAbgelaufen } = require(`${__hooks}/quests.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })

    const st = parseState(call)
    const c = callDataOf(st)

    if (String(c.claimedBy || "") !== user.id) {
      return e.json(403, { error: "only the player who claimed this call may abandon it" })
    }
    if (c.status === "pending") {
      return e.json(409, { error: "submission is under review — wait for the verdict" })
    }
    if (c.status === "done") return e.json(409, { error: "call already completed" })

    // Abgelaufenes wird nicht wieder freigegeben, sondern stillgelegt — sonst
    // stünde ein Auftrag nach dem Zurückgeben wieder als annehmbar in der
    // Liste, obwohl seine Frist längst um ist.
    if (istAbgelaufen(c)) {
      markiereAbgelaufen(c)
      st.call = c
      call.set("state", st)
      try { $app.save(call) } catch (err) {}
      return e.json(409, { error: "call expired", status: "expired" })
    }

    delete c.claimedBy
    delete c.pendingBy
    c.status = "open"
    st.call = c
    call.set("state", st)
    $app.save(call)
    return e.json(200, { ok: true, id: callId, status: "open" })
  } catch (err) {
    console.log("[quest.abandon] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


routerAdd("POST", "/api/objects/{id}/quest/cancel", (e) => {
  try {
    const { parseState, escrowCallOf, callDataOf, idList } = require(`${__hooks}/quests.js`)
    const callId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "authentication required" })

    let call
    try { call = $app.findRecordById("objects", callId) }
    catch (err) { return e.json(404, { error: "call not found" }) }
    if (call.get("type") !== "call") return e.json(400, { error: "object is not a call" })
    if (call.get("owner") !== user.id) return e.json(403, { error: "only the issuer may cancel this call" })

    const st = parseState(call)
    const c = callDataOf(st)
    if (c.status === "done") return e.json(409, { error: "call already completed" })

    const rewardIds = idList(c.rewardItems)
    const rewards = []
    for (let i = 0; i < rewardIds.length; i++) {
      let item
      try { item = $app.findRecordById("objects", rewardIds[i]) } catch (err) { continue }
      const ist = parseState(item)
      if (escrowCallOf(ist) === callId) rewards.push({ rec: item, state: ist })
    }

    $app.runInTransaction((txApp) => {
      for (let i = 0; i < rewards.length; i++) {
        delete rewards[i].state.escrow
        rewards[i].rec.set("state", rewards[i].state)
        txApp.save(rewards[i].rec)
      }
      c.status = "cancelled"
      st.call = c
      call.set("state", st)
      txApp.save(call)
    })

    const saved = callDataOf(parseState($app.findRecordById("objects", callId)))
    return e.json(200, { ok: true, id: callId, status: "cancelled", released: rewards.length, call: saved })
  } catch (err) {
    console.log("[quest.cancel] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// Debug-Endpoint: View-Rule Klausel-für-Klausel auswerten
//
// Spiegelt die in objects.viewRule kodierte Logik in JS nach und sagt
// pro Klausel, ob sie für den ANFRAGENDEN User matchen würde. Plus
// listet alle ACEs des Objekts auf, damit man sieht, wie die Daten
// wirklich gespeichert sind (Case/Whitespace-Issues bei subject_type
// fallen so direkt auf).
//
//   GET /api/objects/{id}/debug-view
// =====================================================================
routerAdd("GET", "/api/objects/{id}/debug-view", (e) => {
  try {
    const objectId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth

    let object
    try { object = $app.findRecordById("objects", objectId) }
    catch { return e.json(404, { error: "object not found" }) }

    const result = {
      objectId,
      objectOwner: object.get("owner"),
      requestAuth: user ? { id: user.id, email: user.get("email") } : null,
    }

    // --- 1) Owner-Check
    result.ownerMatch = !!user && object.get("owner") === user.id

    // --- 2) effective_permissions-Cache
    let cacheRows = []
    if (user) {
      try {
        cacheRows = $app.findRecordsByFilter(
          "effective_permissions",
          "object = {:oid} && user = {:uid}",
          "", 100, 0,
          { oid: objectId, uid: user.id }
        )
      } catch {}
    }
    result.cache = {
      rows: cacheRows.map(r => ({
        id: r.id, user: r.get("user"), rights: r.get("rights")
      })),
      hasViewRight: cacheRows.some(r => {
        const rights = r.get("rights") || []
        return Array.isArray(rights) ? rights.indexOf("view") >= 0 : false
      })
    }

    // --- 3-5) Implicit-Audience-Checks auf object_permissions
    let aceRows = []
    try {
      aceRows = $app.findRecordsByFilter(
        "object_permissions",
        "object = {:oid}",
        "", 200, 0,
        { oid: objectId }
      )
    } catch (err) {
      result.aceQueryError = err && err.message
    }

    // ACEs raw aufzeigen — Whitespace/Case-Probleme werden hier sichtbar,
    // weil JSON.stringify die Werte verbatim druckt.
    result.objectAces = aceRows.map(r => {
      const rights = r.get("rights")
      return {
        id: r.id,
        subject_type: r.get("subject_type"),
        subject_type_len: (r.get("subject_type") || "").length,
        subject: r.get("subject"),
        rights: rights,
        rights_isArray: Array.isArray(rights),
        rights_contains_view: Array.isArray(rights)
          ? rights.indexOf("view") >= 0
          : (typeof rights === "string" ? rights.indexOf("view") >= 0 : false)
      }
    })

    const hasView = a => {
      const r = a.get("rights") || []
      if (Array.isArray(r)) return r.indexOf("view") >= 0
      if (typeof r === "string") return r.indexOf("view") >= 0
      return false
    }

    const everyoneAce       = aceRows.find(a => a.get("subject_type") === "everyone"        && hasView(a))
    const authenticatedAce  = aceRows.find(a => a.get("subject_type") === "authenticated"   && hasView(a))
    const anonymousAce      = aceRows.find(a => a.get("subject_type") === "anonymous"       && hasView(a))

    result.implicit = {
      everyoneMatch:      !!everyoneAce,
      authenticatedMatch: !!authenticatedAce && !!user,
      anonymousMatch:     !!anonymousAce     && !user
    }

    result.shouldSee = result.ownerMatch
      || result.cache.hasViewRight
      || result.implicit.everyoneMatch
      || result.implicit.authenticatedMatch
      || result.implicit.anonymousMatch

    return e.json(200, result)
  } catch (err) {
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// Invitations — Friend-/Group-Einladungen
//
// Privacy-Modell: die users-Collection ist strikt (jeder sieht nur sich
// selbst). Damit Einladungen UI-tauglich angezeigt werden können (z. B.
// "Anna hat dich eingeladen"), schreibt der Server beim Anlegen ein
// Email-Snapshot ins Invitation-Record. Empfänger sehen damit den
// Inviter, ohne dass dessen User-Record direkt lesbar wäre.
// =====================================================================

// POST /api/groups/{id}/invite — Body: { email } ODER { name }
//
// Privacy: in vielen Szenarien wollen Spieler ihre Mailadresse NICHT
// preisgeben (Spielrunden-Bekanntschaften etc.). Daher zweite Lookup-
// Methode per `users.name`. Bei Mehrdeutigkeit (mehrere User mit
// gleichem Anzeigenamen) gibt der Hook 409 zurück und verlangt eine
// eindeutigere Angabe oder die E-Mail.
routerAdd("POST", "/api/groups/{id}/invite", (e) => {
  try {
    const groupId = e.request.pathValue("id")
    const info = e.requestInfo()
    const body = info.body || {}
    const email = (body.email || "").trim().toLowerCase()
    const name  = (body.name  || "").trim()

    if (!email && !name) {
      return e.json(400, { error: "either 'email' or 'name' is required" })
    }

    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })

    let group
    try { group = $app.findRecordById("groups", groupId) }
    catch { return e.json(404, { error: "group not found" }) }

    if (group.get("owner") !== user.id) {
      return e.json(403, { error: "only the group owner may invite" })
    }

    // Invitee per E-Mail oder Name finden ($app läuft mit App-Privilege
    // und umgeht die strenge users.viewRule).
    let invitee
    if (email) {
      try {
        invitee = $app.findFirstRecordByFilter(
          "users",
          "email = {:email}",
          { email }
        )
      } catch {
        return e.json(404, { error: "no user with this email" })
      }
    } else {
      // Name ist nicht unique — Mehrdeutigkeit explizit melden, statt
      // willkürlich einen User zu nehmen.
      const matches = $app.findRecordsByFilter(
        "users",
        "name = {:name}",
        "", 5, 0,
        { name }
      )
      if (matches.length === 0) {
        return e.json(404, { error: "no user with this name" })
      }
      if (matches.length > 1) {
        return e.json(409, {
          error: "multiple users share this name — please invite by email instead"
        })
      }
      invitee = matches[0]
    }

    if (invitee.id === user.id) {
      return e.json(400, { error: "cannot invite yourself" })
    }

    if ((group.get("members") || []).indexOf(invitee.id) !== -1) {
      return e.json(409, { error: "user is already a member" })
    }

    // Duplikate verhindern
    let existing = null
    try {
      existing = $app.findFirstRecordByFilter(
        "invitations",
        "group = {:g} && invitee = {:u} && status = 'pending'",
        { g: groupId, u: invitee.id }
      )
    } catch { /* none */ }
    if (existing) {
      return e.json(409, { error: "invitation already pending" })
    }

    const col = $app.findCollectionByNameOrId("invitations")
    const rec = new Record(col, {
      group: groupId,
      group_name: group.get("name"),
      inviter: user.id,
      inviter_email: user.get("email") || "",
      invitee: invitee.id,
      invitee_email: invitee.get("email") || email,
      status: "pending"
    })
    $app.save(rec)

    return e.json(200, { ok: true, invitationId: rec.id })
  } catch (err) {
    console.log("[invite] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/invitations/{id}/accept
routerAdd("POST", "/api/invitations/{id}/accept", (e) => {
  try {
    const invId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })

    let inv
    try { inv = $app.findRecordById("invitations", invId) }
    catch { return e.json(404, { error: "invitation not found" }) }

    if (inv.get("invitee") !== user.id) {
      return e.json(403, { error: "only the invitee may accept" })
    }
    if (inv.get("status") !== "pending") {
      return e.json(400, { error: "invitation is no longer pending" })
    }

    let group
    try { group = $app.findRecordById("groups", inv.get("group")) }
    catch {
      // Gruppe wurde zwischenzeitlich gelöscht — Invitation auf declined setzen.
      inv.set("status", "declined")
      $app.save(inv)
      return e.json(410, { error: "group no longer exists" })
    }

    const members = (group.get("members") || []).slice()
    if (members.indexOf(user.id) === -1) {
      members.push(user.id)
      group.set("members", members)
      $app.save(group)
    }

    inv.set("status", "accepted")
    $app.save(inv)

    return e.json(200, { ok: true })
  } catch (err) {
    console.log("[invitations.accept] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// POST /api/invitations/{id}/decline
routerAdd("POST", "/api/invitations/{id}/decline", (e) => {
  try {
    const invId = e.request.pathValue("id")
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })

    let inv
    try { inv = $app.findRecordById("invitations", invId) }
    catch { return e.json(404, { error: "invitation not found" }) }

    if (inv.get("invitee") !== user.id) {
      return e.json(403, { error: "only the invitee may decline" })
    }
    if (inv.get("status") !== "pending") {
      return e.json(400, { error: "invitation is no longer pending" })
    }

    inv.set("status", "declined")
    $app.save(inv)

    return e.json(200, { ok: true })
  } catch (err) {
    console.log("[invitations.decline] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// POST /api/objects/{id}/recompute-permissions
//
// Debug-Endpoint: trigger einen Cache-Refresh für ein Objekt von Hand.
// Hilft, wenn die Hooks nach Schema-Änderungen mal nicht greifen sollten.
// Nur der Object-Owner darf das (oder Superuser).
// =====================================================================
routerAdd("POST", "/api/objects/{id}/recompute-permissions", (e) => {
  try {
    const { recomputeForObject } = require(`${__hooks}/permissions.js`)
    const objectId = e.request.pathValue("id")

    let obj
    try { obj = $app.findRecordById("objects", objectId) }
    catch { return e.json(404, { error: "object not found" }) }

    const info = e.requestInfo()
    const user = info.auth
    if (!user || obj.get("owner") !== user.id) {
      return e.json(403, { error: "only the object owner may recompute" })
    }

    const result = recomputeForObject(objectId)
    return e.json(200, { ok: true, result })
  } catch (err) {
    console.log("[recompute-permissions] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// GET /api/objects/{id}/effective-rights
//
// Liefert die effektiven Rechte des aktuell eingeloggten Users (oder
// anonymer Aufrufer) auf das Objekt — inkl. impliziter Audiences.
// Client-UI nutzt das, um Buttons zu enablen/disablen.
// =====================================================================
routerAdd("GET", "/api/objects/{id}/effective-rights", (e) => {
  try {
    const { resolveEffective } = require(`${__hooks}/permissions.js`)

    const objectId = e.request.pathValue("id")
    let objectRecord
    try {
      objectRecord = $app.findRecordById("objects", objectId)
    } catch (err) {
      return e.json(404, { error: "object not found" })
    }

    const info = e.requestInfo()
    const eff = resolveEffective(info.auth || null, objectRecord)
    return e.json(200, eff)
  } catch (err) {
    console.log("[effective-rights] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// POST /api/proximity  — "ich bin in der Naehe dieser Objekte"
//
// Privatsphaere-Stufe "Naehe": der Client meldet OBJEKT-IDs, nie Koordinaten.
// Er kennt seine exakte Position, rechnet den Umkreis lokal aus und schickt nur
// die Uebergaenge (betreten/verlassen). Damit erfaehrt ein Agent, dass jemand
// bei seinem Objekt steht, ohne dass die Position den Client verlaesst.
//
// Body: { enter: [objectId, ...], leave: [objectId, ...] }
// Broadcast: Topic `proximity:<objectId>`, { state:'enter'|'leave', source, ts }
//
// Bewusst EIGENES Topic (nicht `interact:`): bestehende Agents, die auf
// Interaktionen hoeren, sollen nicht ploetzlich Praesenz-Events verarbeiten,
// die sie nie abonniert haben.
//
// Erlaubt fuer jedes Objekt, das der User SEHEN darf — Naehe ist keine Aktion
// am Objekt, sondern eine Aussage ueber den Spieler. Ein Objekt, das er nicht
// sieht, darf ihn aber auch nicht spueren.
//
// GRENZE, bewusst: der Client ist die einzige Positionsquelle, also kann er
// Naehe auch behaupten. Proximity-Trigger sind damit *advisory* — sie eignen
// sich fuer Belebung (Agent reagiert, wenn jemand kommt), NICHT als Nachweis
// ("Spieler war an Ort X" als Quest-Bedingung). Wer das braucht, braucht einen
// zweiten Faktor (UWB-Anker, signierter Sensor-Report).
// =====================================================================
routerAdd("POST", "/api/proximity", (e) => {
  try {
    const { resolveEffective } = require(`${__hooks}/permissions.js`)

    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })

    const body = info.body || {}
    const list = (v) => (Array.isArray(v) ? v.filter(x => typeof x === "string" && x).slice(0, 64) : [])
    const enter = list(body.enter)
    const leave = list(body.leave)
    if (!enter.length && !leave.length) return e.json(200, { ok: true, delivered: 0 })

    const clients = $app.subscriptionsBroker().clients()
    const ts = new Date().toISOString()
    let delivered = 0
    const skipped = []

    const emit = (objectId, state) => {
      let rec
      try { rec = $app.findRecordById("objects", objectId) } catch (err) { skipped.push(objectId); return }

      // Sehen-Recht ist die Grenze: unsichtbare Objekte spueren dich nicht.
      const eff = resolveEffective(user, rec)
      if ((eff.rights || []).indexOf("view") === -1) { skipped.push(objectId); return }

      const topic = "proximity:" + objectId
      const message = new SubscriptionMessage({
        name: topic,
        data: JSON.stringify({ state: state, source: user.id, ts: ts })
      })
      for (const id in clients) {
        const client = clients[id]
        if (client.hasSubscription(topic)) { client.send(message); delivered++ }
      }
    }

    for (const id of enter) emit(id, "enter")
    for (const id of leave) emit(id, "leave")

    return e.json(200, { ok: true, delivered: delivered, skipped: skipped.length })
  } catch (err) {
    console.log("[proximity] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})


// =====================================================================
// POST /api/agents/{source}/command  — Kommando an einen Agent
//
// Objektloser Befehlskanal. Es gibt Aktionen, die sich an KEIN Objekt haengen
// lassen — "erzeuge hier ein Monster" hat noch kein Objekt, an dem man
// interagieren koennte. Ein unsichtbares Traeger-Objekt waere die Alternative,
// muesste aber aus Rendering, Editor-Listen und Agent-Filtern herausgefiltert
// und vom Client erst gefunden werden.
//
// Body: { command: "<string>", payload: <beliebig> }
// Broadcast: Topic `agent:<source>`, { command, payload, source: <userId>, ts }
//
// BEWUSST NUR TRANSPORT: die Route prueft Authentifizierung und leitet weiter,
// sie vergibt KEINE Rechte. Was ein Kommando bewirkt, entscheidet allein der
// Agent — er MUSS validieren und begrenzen (Cooldown, Obergrenze), denn jeder
// angemeldete Nutzer kann hier senden. `source` im Broadcast ist die vom Server
// gesetzte User-ID (nicht faelschbar), damit Agents pro Nutzer drosseln koennen.
// =====================================================================
// ---------------------------------------------------------------------
// POST /api/chat/send — Nachricht an EINEN Empfänger.
//
// Bewusst NUTZER-zu-NUTZER statt objektgebunden. Der naheliegende Weg wäre
// gewesen, Antworten über `interact:<objekt>` zurückzuschicken — aber das
// verteilt an ALLE Abonnenten dieses Objekts, und derselbe Transport soll
// später Direktnachrichten zwischen Spielern und einen Weltchat tragen. Beides
// hätte sich an einer Objekt-ID nicht festmachen lassen.
//
// `object` ist optionaler Kontext: Spricht ein Spieler eine Figur an, geht die
// Nachricht an deren KONTO (`objects.owner`) — der Agent erfährt über `object`,
// welche seiner Figuren gemeint war. Für eine Direktnachricht bleibt das Feld leer.
//
// Ephemer wie `interact`, SOLANGE JEMAND ZUHÖRT: kein Datenbankschreibvorgang.
// Erreicht die Nachricht niemanden (`delivered === 0`), wandert sie ins
// Postfach `chat_inbox` (seit 22.10.2026) — nur sie, und nur bis der Empfänger
// sie abholt (AjnaClient.onChat holt beim Abonnieren ab und löscht). Ein
// vollständiger Gesprächsmitschnitt entsteht so nicht: Was zugestellt wurde,
// steht nirgends. Flüchtige Nachrichten (`ephemeral: true`) werden nie
// abgelegt, auch nicht für einen abwesenden Empfänger.
//
// `ephemeral: true` — DIE BITTE, NICHTS AUFZUHEBEN. Der Absender kennzeichnet
// damit Inhalte, die der Empfänger anzeigen, aber nicht speichern soll: von
// einem Agenten im Auftrag des Spielers abgerufene Auskünfte, die niemand liegen
// lassen will. Ajnas eigener Client hält sich daran (MessageLog schreibt solche
// Zeilen nicht nach localStorage).
//
// EHRLICH DAZU: Das ist eine KENNZEICHNUNG, keine Durchsetzung. Der Server kann
// keinen Client zwingen, etwas zu vergessen — wie `Cache-Control: no-store` ist
// es eine Zusage zwischen Beteiligten, die sich daran halten wollen. Der Schutz
// entsteht dadurch, dass diese Bahn ohnehin nichts ablegt und an genau EIN Konto
// geht; das Kennzeichen schliesst die letzte Lücke beim Empfänger.
//
// OFFEN und bewusst nicht jetzt gelöst: Missbrauchsschutz (jeder Angemeldete
// darf jedem schreiben) und die Frage, ob Umstehende mithören können sollen.
// ---------------------------------------------------------------------
routerAdd("POST", "/api/chat/send", (e) => {
  try {
    const info = e.requestInfo()
    const user = info.auth
    if (!user) return e.json(401, { error: "auth required" })

    const body = info.body || {}
    const to = body.to
    if (!to || typeof to !== "string") {
      return e.json(400, { error: "field 'to' (user id) is required" })
    }
    const text = body.text
    if (typeof text !== "string" || !text.trim()) {
      return e.json(400, { error: "field 'text' (string) is required" })
    }
    if (text.length > 2000) {
      return e.json(400, { error: "text too long (max 2000)" })
    }

    const topic = "chat:" + to
    const ephemeral = body.ephemeral === true
    const objectId = typeof body.object === "string" ? body.object : null
    const ts = new Date().toISOString()
    const message = new SubscriptionMessage({
      name: topic,
      data: JSON.stringify({
        from: user.id,               // serverseitig — nicht fälschbar
        to: to,
        object: objectId,
        text: text,
        meta: body.meta || null,     // z. B. Auswahlantworten
        // Immer gesetzt, nie undefined: Ein Empfänger soll `ephemeral === true`
        // prüfen können, ohne zwischen "nicht flüchtig" und "altes Feld fehlt"
        // raten zu müssen.
        ephemeral: ephemeral,
        ts: ts
      })
    })

    let delivered = 0
    const clients = $app.subscriptionsBroker().clients()
    for (const id in clients) {
      const c = clients[id]
      if (c.hasSubscription(topic)) { c.send(message); delivered++ }
    }

    // Niemand da → ins Postfach, sofern der Absender nichts dagegen hat und
    // der Empfänger ein Konto ist. (`to` darf eine beliebige Kennung sein; ein
    // Postfach gibt es nur für Konten — die Relation würde sonst scheitern.)
    let stored = false
    if (delivered === 0 && !ephemeral) {
      try {
        $app.findRecordById("users", to)
        const col = $app.findCollectionByNameOrId("chat_inbox")
        const rec = new Record(col)
        rec.set("from", user.id)
        rec.set("to", to)
        rec.set("object", objectId || "")
        rec.set("text", text)
        rec.set("meta", body.meta || null)
        rec.set("ts", ts)
        $app.save(rec)
        stored = true
      } catch (err) {
        // Kein Konto oder Ablage gescheitert: die Nachricht ist dann wirklich
        // weg — das sagt `stored: false`, und der Client meldet es.
        console.log("[chat.send] inbox: " + (err && err.message ? err.message : err))
      }
    }
    // delivered === 0 heisst: Empfänger gerade nicht verbunden; `stored` sagt,
    // ob die Nachricht auf ihn wartet.
    return e.json(200, { ok: true, delivered: delivered, stored: stored })
  } catch (err) {
    console.log("[chat.send] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "internal error" })
  }
})


routerAdd("POST", "/api/agents/{source}/command", (e) => {
  try {
    const info = e.requestInfo()
    // Ohne Anmeldung ist der Aufruf ERLAUBT — landet aber auf einem eigenen
    // Topic (`agent:<source>:public`). Ein Agent bekommt anonyme Kommandos
    // nur, wenn er dieses Topic ausdrücklich abonniert
    // (onAgentCommand(…, { public: true })); alle anderen Agents merken
    // davon nichts. Wozu: Links in E-Mails (etwa die Freigabe eines
    // Eintrags) haben keinen angemeldeten Absender. Ob so ein Aufruf legitim
    // ist, prüft der Agent selbst — z. B. an einem Token, das er beim
    // Erzeugen des Links signiert hat. Der Server kennt dafür kein Geheimnis
    // und braucht keine anwendungsspezifische Route.
    const user = info.auth || null

    const source = e.request.pathValue("source")
    if (!source || !/^[A-Za-z0-9_-]{1,64}$/.test(source)) {
      return e.json(400, { error: "invalid agent source" })
    }

    const body = info.body || {}
    const command = body.command
    if (!command || typeof command !== "string" || command.length > 64) {
      return e.json(400, { error: "field 'command' (string) is required" })
    }

    // NUTZLAST BEGRENZEN. `command` war gedeckelt, `payload` nicht — ein
    // anonymer Aufrufer konnte hunderte Kilobyte durch den Broker an jeden
    // Abonnenten schicken (gemessen: 200 KB gingen durch). Die Grenze ist
    // grosszügig für alles, was ein Kommando braucht (Token, IDs, ein paar
    // Felder), und schliesst die Verstärkung aus.
    const nutzlast = body.payload == null ? "" : JSON.stringify(body.payload)
    if (nutzlast.length > 8192) {
      return e.json(400, { error: "payload too large (max 8 KB)", code: "payload_too_large" })
    }

    const topic = "agent:" + source + (user ? "" : ":public")
    const message = new SubscriptionMessage({
      name: topic,
      data: JSON.stringify({
        command: command,
        payload: body.payload || null,
        source: user ? user.id : null,   // null = anonymer Aufrufer
        anonymous: !user,
        ts: new Date().toISOString()
      })
    })

    let delivered = 0
    const clients = $app.subscriptionsBroker().clients()
    for (const id in clients) {
      const client = clients[id]
      if (client.hasSubscription(topic)) { client.send(message); delivered++ }
    }

    // delivered === 0 heisst: der Agent laeuft gerade nicht. Kein Fehler, aber
    // der Client kann es dem Nutzer sagen ("niemand hoert zu").
    return e.json(200, { ok: true, delivered: delivered })
  } catch (err) {
    console.log("[agent-command] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})

// ═══════════════════════════════════════════════════════════════════════════
//  Zugang zum Web-Client — GET /api/client-access
// ═══════════════════════════════════════════════════════════════════════════
// Ziel von Caddys `forward_auth` (Caddyfile, Snippet ajna_zugang): Vor jeder
// Auslieferung des statischen Clients fragt Caddy hier, ob der Aufrufer darf.
// Regel = settings `client.access` (everyone | authenticated | superusers |
// group:<Name>), Identität = Cookie `ajna_zugang` mit einem PocketBase-Token,
// gesetzt von /zugang.html. Alles Weitere: pb_hooks/clientzugang.js.
routerAdd("GET", "/api/client-access", (e) => {
  try {
    const z = require(`${__hooks}/clientzugang.js`)
    return z.route(e)
  } catch (err) {
    console.log("[client-access] error: " + (err && err.message ? err.message : err))
    return e.json(500, { error: "" + (err && err.message ? err.message : err) })
  }
})

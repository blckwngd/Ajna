# Marker — Objekte an die reale Welt heften

Ein **Marker** ist etwas, das die Kamera wiedererkennt und dessen Lage in der
Welt Ajna kennt: ein gedrucktes **ArUco-Tag** (schwarz-weißes Quadrat) oder ein
**Bild-Marker** (Wandbild, Plakat). Sieht die Kamera den Marker, weiß die App
auf Zentimeter, wo sie steht und wohin sie blickt — genauer als GPS und
Kompass. Umgekehrt kann ein Objekt an einem Marker hängen und genau dort
erscheinen, wo der Marker klebt.

> **Stand 18.11.2026.** Der feste Weltanker (Fall 1) funktioniert. Die drei
> anderen Fälle sind entschieden und zum Teil vorbereitet; wo etwas noch fehlt,
> steht es in einem Kasten wie diesem. Entwickler-Entscheidungen:
> [docs/marker.md](../docs/marker.md).

## Einmal vorbereiten

1. **Tags drucken.** `https://<dein-server>/poc/marker/print.html?ids=17&mm=60`
   druckt Tag 17 mit 6 cm Kante; `?ids=0-11&mm=30` ein Blatt mit zwölf Tags
   für die Kalibrierung. Drucken mit 100 %, matt (Glanz spiegelt), flach
   aufkleben. Der weiße Rand gehört zum Tag — nicht abschneiden. Unter jedem
   Tag steht ID und Größe, die Größe braucht man später.
2. **Einstellungen → AR-Ansicht → Kamera:** die Hauptkamera wählen, falls
   mehrere Rückkameras gelistet sind. Die Weitwinkel sieht Tags nur halb so
   weit. Nach einem Kamerawechsel neu kalibrieren.
3. **Einstellungen → AR-Ansicht → Tracking: Marker** auf *ArUco-Tags* (ohne
   Tracking-Engine, läuft in jedem Browser) oder *Bild-Marker + ArUco-Tags*
   (Bild-Marker brauchen die Engine und Bewegungssensoren).
4. **Kamera kalibrieren**, einmal pro Gerät und Kamera: *Kalibrieren…* neben
   „Kamera-Kalibrierung", das Zwölf-Tag-Blatt aus 30–60 cm **schräg** aus
   mehreren Richtungen zeigen, *Übernehmen*, wenn der Knopf grün wird. Ohne
   Kalibrierung rechnet die App mit einem Schätzwert, Abstände sind dann einige
   Prozent daneben.

Welche Tag-Größe für welchen Abstand (Faustregel: der Tag braucht etwa 22
Bildpunkte Kantenlänge):

| Tag-Kante | erkannt bis etwa |
|---|---|
| 3 cm | 0,7 m |
| 6 cm | 1,3–1,5 m |
| 10 cm | 2,3 m |
| 15 cm | 3,5 m |

Schräge Sicht bis etwa 60° ist in Ordnung, darüber nicht. Gleichmäßiges Licht
hilft, Gegenlicht und Spiegelungen stören.

## Fall 1 · Fester Weltanker

![Weltanker](img/marker-weltanker.svg)

Ein Tag an der Wand sagt dem Spieler, wo er ist. Alles andere in der Umgebung
steht dann relativ dazu richtig.

1. Ein Objekt anlegen oder öffnen — es darf etwas Schlichtes sein, zum Beispiel
   ein Hinweis namens „Anker Flur".
2. Auf der Karte **genau dorthin setzen, wo der Tag klebt**. Die **Ausrichtung
   (°)** ist die Richtung, in die der Tag „schaut" (die Wandnormale), nicht die
   Blickrichtung des Spielers. Feiner geht es in der freien 3D-Ansicht mit dem
   Gizmo (Objekt antippen → Pfeile verschieben, Ring dreht): die Tafel wandert
   live mit, und beim Loslassen werden Koordinaten, Höhe und Ausrichtung
   gespeichert. Höhe über dem Boden ist das Feld **Höhe** des Objekts.
3. Entweder in der AR-Ansicht den Tag **antippen** (er erscheint grau mit
   „antippen", sobald die Kamera ihn sieht), die Kantenlänge bestätigen und
   *Neues Objekt an diesem Tag* wählen — Lage, Höhe und Ausrichtung kommen
   dann aus der Messung. Oder von Hand im Feld **State (JSON)** die
   Verankerung eintragen; `sizeM` ist die Kante des schwarzen Quadrats in
   Metern:

   ```json
   { "anchor": { "mode": "fixed", "tags": [ { "kind": "aruco", "id": 17, "sizeM": 0.06 } ] } }
   ```

4. Speichern. Das Objekt zeigt sich in der 3D-Ansicht als der Tag selbst in
   Originalgröße mit gelbem Rahmen — so sieht man beim Platzieren, ob die
   virtuelle Tafel auf der echten liegt. In der AR-Ansicht erscheint der Tag
   mit Name und Abstand im Bild, sobald er erkannt ist, und die eigene
   Position springt auf den zentimetergenauen Wert. Verschwindet der Tag aus dem Bild, übernimmt nach
   zwei Sekunden wieder GPS.

Ein Bild-Marker geht genauso, mit `"kind": "image"`, der Bild-URL und der
Bildbreite als `sizeM`. Die alte Schreibweise `state.marker` mit `image` und
`widthM` funktioniert weiter.

## Fall 2 · Objekte, die am Marker sitzen

![Objekte am Marker](img/marker-objekte.svg)

**Ein Objekt auf dem Tag:** Der Drache auf dem Tisch ist selbst das verankerte
Objekt. Der Tag liegt flach auf dem Tisch, das Objekt bekommt die Verankerung
wie in Fall 1, Höhe = Tischhöhe, Ausrichtung = Blickrichtung des Drachen.

**Mehrere Objekte an einem Tag:** Der Tag gehört einem **Sammelobjekt** als
Träger — „Rack 3" mit dem Tag an der Front —, und Server, Switch und Sensor
sind seine Kinder mit Versatz (`local`: `east`, `north`, `up` in Metern).
Siehe [Objektmodell → Sammelobjekte](Objektmodell.md#sammelobjekte--ein-objekt-enthält-andere).
Der Träger darf unsichtbar sein; eine Konstellation steht für einen Ausschnitt
der Welt wie „Wohnzimmer", „Tisch", „Rack 3".

> **Stand 20.11.:** Solange ein Tag im Bild ist, hängen das Objekt und seine
> Kinder mit Versatz direkt an der erkannten Pose — Perspektive und Lage sind
> dann die der Kamera, egal was GPS, Kompass oder Ausrichtung sagen. Verliert
> die Kamera den Tag, fällt das Objekt nach einem Augenblick auf seine
> Geo-Lage zurück. Mehrere gleichzeitig sichtbare Tags werden noch nicht
> gemeinsam verrechnet, der größte zählt.

## Fall 3 · Mobile Objekte, zum Beispiel ein Roboter

![Mobile Objekte](img/marker-mobil.svg)

`"mode": "mobile"` sagt: nicht der Spieler richtet sich nach dem Tag, sondern
das Objekt folgt dem Tag.

- **Mit Telemetrie:** der Roboter (sein Agent) schreibt seine Lage selbst. Der
  Tag bleibt Referenz, solange die Lage frisch ist.
- **Ohne Telemetrie:** wer den Tag sieht, schreibt die Lage des Objekts dorthin
  — ein Spieler oder eine **fest montierte Kamera als Agent**, die ihren
  eigenen Ort kennt. Dafür braucht der Beobachter das Recht `move` am Objekt.

> **Stand 20.11.:** Mobile Tags setzen den Spieler nicht mehr. Wer den Tag
> sieht und das Objekt bewegen darf, schreibt seine Lage, höchstens einmal pro
> Sekunde und nur bei Änderung. Noch offen: Vorrang eigener Telemetrie des
> Roboters, und die feste Kamera als Beobachter.

## Fall 4 · Konstellationen aus mehreren Tags

![Konstellation](img/marker-konstellation.svg)

Ein Rack hat Tags oben, mitten und unten, damit das Tracking beim Schwenken
nicht abreißt. Die Verankerung ist eine **Liste**; jeder Tag trägt seine Lage
relativ zum Objekt. Das Koordinatensystem: Ursprung ist die Objektlage,
`x` nach rechts (vom Betrachter vor dem Tag gesehen), `y` nach oben, `z` aus
der Fläche heraus zum Betrachter, in Metern; `rx`, `ry`, `rz` in Grad.

```json
{ "anchor": { "mode": "fixed", "tags": [
  { "kind": "aruco", "id": 7,  "sizeM": 0.06, "pose": { "x": 0, "y": 0,     "z": 0, "rx": 0, "ry": 0, "rz": 0 } },
  { "kind": "aruco", "id": 8,  "sizeM": 0.06, "pose": { "x": 0, "y": -1.0,  "z": 0, "rx": 0, "ry": 0, "rz": 0 } },
  { "kind": "aruco", "id": 9,  "sizeM": 0.06, "pose": { "x": 0, "y": -1.95, "z": 0, "rx": 0, "ry": 0, "rz": 0 } }
] } }
```

Kein Tag ist ausgezeichnet. **Entfernen** heißt Eintrag löschen, die übrigen
bleiben richtig — auch der erste. Ein Tag, der nur als Startpunkt in einer
Zimmerecke klebte, kann nach dem Einrichten wieder weg.

> **Ohne Maßband:** Das Objekt im Menü **📌 Zum Platzieren vormerken**. In
> der AR-Ansicht liest der Detektor ständig alle Tags, unbekannte erscheinen
> grau mit „antippen". Antippen fragt die Kantenlänge und bietet an: *Neues
> Objekt an diesem Tag*, *An „…" binden* (das vorgemerkte Objekt hat noch
> keine Verankerung; es wandert an die gemessene Tag-Lage) oder — wenn gerade
> ein bekannter Tag desselben Objekts im Bild ist und das Objekt daran hängt —
> *Verankerung von „…" erweitern*; dann misst die App die relative Pose selbst.
> *Ignorieren* blendet einen fremden Tag für diese Sitzung aus. Im Editor
> zeigt der Abschnitt **Verankerung (Marker)** die Liste: Modus Fixiert/Mobil
> und **Entfernen** je Tag; das Ergebnis steht sofort im *State (JSON)* und
> wird mit **Speichern** übernommen.

## Einschränkungen und Fallen

- **Dieselbe ID an mehreren Objekten.** Die Zuordnung läuft über die Nähe: nur
  Objekte im Umkreis von **25 m** um den Spieler kommen in Frage, und bei
  mehreren mit derselben ID gewinnt das nächste. Zwei Objekte mit Tag 17 im
  selben Raum: das entfernte wird nie erkannt, und steht der Spieler
  dazwischen, springt die Zuordnung. **Pro Ort IDs nur einmal vergeben.** Das
  Wörterbuch hat 250 IDs; dieselbe ID an zwei Standorten weit auseinander ist
  unproblematisch.
- **Zwei gleiche Tags gleichzeitig im Bild** sind nicht unterscheidbar. Keine
  Dubletten innerhalb einer Konstellation.
- **Größe stimmt nicht:** ist `sizeM` falsch, ist der Abstand im selben
  Verhältnis falsch. 6 cm gedruckt, 0,03 eingetragen — der Spieler steht
  doppelt so weit vom Tag wie real.
- **Ausrichtung** ist die Richtung, in die der Tag schaut. Vertauscht man sie
  mit der Blickrichtung des Spielers, ist die Szene beim Snap um 180° gedreht.
- **Nur in der AR-Ansicht** mit laufender Kamera. Die Erkennung kostet Akku;
  sie läuft nur, wenn Marker eingeschaltet sind und ein verankertes Objekt in
  der Nähe ist.
- **Bild-Marker** brauchen Textur (Plakat, Gemälde) und die Tracking-Engine;
  ein einfarbiges Quadrat oder ein ArUco-Tag taugt nicht als Bild-Marker.
- **Kalibrierung gilt pro Gerät** und pro Kamera. Ein anderes Telefon, neu
  kalibrieren. Wechselt der Browser zwischen Haupt- und Weitwinkelkamera,
  stimmt der Wert nicht mehr.
- **Rechte.** Wer das verankerte Objekt lesen darf, kennt die Lage seiner Tags
  und kann sich daran ausrichten. Das ist gewollt — und zugleich der Grund,
  Verankerungen privater Räume nicht öffentlich lesbar zu machen.
- **Genauigkeit ist relativ zum Anker.** Steht das Ankerobjekt zwei Meter
  neben dem echten Tag, stehen alle Spieler zwei Meter versetzt — gemeinsam
  und ruhig. Sprünge und Drift sind weg, ein fester Versatz bleibt, bis das
  Objekt genau sitzt.

## Wenn nichts erkannt wird

1. Einstellung *Tracking: Marker* nicht auf *Aus*?
2. Ist das Objekt näher als 25 m, und liegt `anchor` im **State**, nicht in
   einem anderen Feld?
3. Tag groß genug für den Abstand (Tabelle oben), flach, matt, ohne Glanz?
4. Für Entwickler: in der Browser-Konsole der AR-Ansicht zeigt
   `arucoTracking.stats()` Bildquelle, Zahl der verankerten Objekte in der
   Nähe, Kosten und Erkennungen.

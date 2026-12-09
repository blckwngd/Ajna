# Marker — ArUco neben Bild-Targets, Anlage aus dem Objekt, Fixiert/Mobil

> **Status:** Entscheidungen vom 06.11.2026. Schritt 1 (Spike, `client/poc/marker/`)
> abgeschlossen 10.11., Schritt 2 (ArUco-Pfad im Client) gebaut 10.11. — siehe
> „Stand Schritt 2" unten. Der Bild-Marker-Pfad ist in
> `client/core/MarkerTracking.js` und
> [realworld-remote.md](./realworld-remote.md#marker-zum-ausdrucken-8th-wall-bild-targets)
> beschrieben. **Anwender-Anleitung:** [wiki/Marker.md](../wiki/Marker.md).

## Ausgangslage

Es gibt heute **einen** Marker-Pfad: Objekte mit `state.marker` werden im
Umkreis von 25 m als Natural-Feature-Targets bei der 8th-Wall-Engine
registriert; die Engine liefert pro Bild die 6DoF-Pose erkannter Bilder, daraus
rechnet `MarkerTracking.computeSnap` die Kameraposition. Das funktioniert für
texturreiche Bilder (Wandbild, Plakat) und **nicht** für Binär-Fiducials wie
ArUco — die Engine sucht Textur, ein Tag hat keine. Einen zweiten Detektor gibt
es nicht.

Gewollt ist beides gleichzeitig: Bild-Marker in Wohnräumen, ArUco-Tags an
Serverschränken, Robotern, Gegenständen.

## Entschieden

### Zwei Detektoren, eine Bildquelle, ein Snap

| Frage | Entscheidung |
|---|---|
| Simultan | **Ja.** Bild-Targets bleiben in der Engine, ArUco läuft als eigener Detektor auf der CPU. Beide liefern dieselbe Größe: Relativpose Kamera↔Marker. |
| Bildquelle | Eine Abstraktion „Frame-Quelle“: im Passthrough-Modus das `<video>` von `ArPassthrough`, im SLAM-Modus die `slam-camerafeed`-Canvas. Der ArUco-Detektor merkt nicht, ob die Engine läuft. |
| 8th Wall schaltbar | **Ja, unabhängig.** Die Umschaltung nach Entfernung (`slamCfg.range`) und der Einstellungs-Schalter bleiben; ArUco läuft in beiden Zuständen weiter. Ziel: in präparierten Umgebungen (Rack, Wohnung mit Markern) kommt der Client **ohne** SLAM aus. |
| Intrinsics ohne Engine | Einmalige Kalibrierung pro Gerät **ohne Metermaß** mit dem gedruckten Tag-Blatt, schräg betrachtet (siehe unten), gespeichert in `localStorage` als f/Bildbreite. Mit Engine kommen sie aus `reality.intrinsics`. |
| Snap | Über die vorhandene **kamera-relative** Variante von `computeSnap` (`relCamM`): Kamera = Marker-Geo − R_Kamera · Relativvektor. Modusunabhängig; die Kamerarotation darf von SLAM oder vom Gyro kommen. |
| Zwischen zwei Markern | Mit SLAM: wie heute (`drTimeS`/`drMaxM`). Ohne SLAM: Gyro für die Rotation, keine Translation. Später (Schritt 5): KLT-Feature-Tracking für Rotationskorrektur und Marker-Nachführung. |
| Detektor | **js-aruco2** (reines JS, ~60 KB für Detektor+POSIT, MIT, Wörterbuch ARUCO_MIP_36h12 mit 250 IDs, Hamming 12). OpenCV.js (~8 MB WASM) nur, wenn der Spike zeigt, dass Genauigkeit oder Schräglage nicht reichen. |

### Kalibrierung ohne Metermaß

Ein frontal gesehenes Tag verrät die Brennweite nicht: ein Bild in 1 m mit f
ist pixelgleich mit einem in 2 m bei 2f. Daran ändern auch mehrere Tags in
derselben Ebene nichts — die Information steckt nicht in der Anzahl, sondern in
der **Perspektive**. Schräg betrachtet legt die Verkürzung (die Fluchtpunkte der
beiden Kantenrichtungen) f fest; aus der Homographie Blatt→Bild folgen zwei
lineare Gleichungen in 1/f² (Zhang 2000), die bei frontaler Sicht beide zu 0=0
entarten. Das gedruckte Zwölf-Tag-Blatt ist unser Schachbrett: Layout durch
den Druck bekannt, 48 Ecken je Bild, Telefon einige Sekunden schräg um das
Blatt bewegen, frontale Bilder fliegen über die Neigung raus, kleinste Quadrate
über den Rest.

Zwei Eigenschaften, die das bequem machen:

* **Der Druckmaßstab ist egal.** Die Gleichungen sind in den Blattkoordinaten
  homogen; nur die Form des Rasters zählt. Die Tag-Größe braucht man erst für
  die metrische Pose.
* **Das Ergebnis ist f/Bildbreite**, damit es für jede Verarbeitungsbreite
  gilt. Hauptpunkt = Bildmitte (bei Telefon-Hauptkameras bis auf wenige Pixel
  richtig), Verzeichnung ignoriert — für Weitwinkelkameras später nachprüfen.

Umgesetzt in `client/poc/marker/calib.js` (reines JS, nur die SVD aus
js-aruco2), in Node gegen synthetische Kameras geprüft. Dieselbe Rechnung
übernimmt in Schritt 2 der Client.

### Optical Flow ersetzt SLAM nicht

Flow liefert 2D-Bildbewegung, keine Pose. Metrische Translation aus einem
Monokularbild braucht Maßstab (IMU-Fusion oder bekannte Objektgröße) und
laufende Driftkorrektur — das ist SLAM. Nachgebaut mit OpenCV.js wäre es ein
Forschungsprojekt bei 20–40 ms pro Frame auf dem Telefon.

Was Flow bei uns leisten soll (Schritt 5): Rotation zwischen Marker-Sichtungen
stabilisieren (Homographie auf ferne Szene), Stillstand erkennen, die Ecken
eines erkannten Tags weiterverfolgen, wenn er für den Detektor zu schräg oder
zu klein wird.

### Marker gehören zum Objekt

| Frage | Entscheidung |
|---|---|
| Anlegen | **Antippen im Kamerabild** (Entscheidung 10.11., siehe „Anlegen per Antippen"): der Detektor liest alle Tags, unbekannte werden grau gezeichnet; ein Tipp bindet den Tag an das vorgemerkte Objekt oder legt ein neues an. Keine ID-Vergabe am Server — man druckt ein Blatt beliebiger IDs. Bild-Marker weiter im Editor **hochladen** (ein unbekanntes Wandbild kann der Detektor nicht finden). Kein freier Marker ohne Objekt. |
| Verknüpfung | Ein Objekt trägt eine **Verankerung** (`state.anchor`): eine Liste von Tags, Bild oder ArUco gemischt. Ein Tag ist der Sonderfall einer Liste mit einem Eintrag. Siehe „Verankerung mit mehreren Tags". |
| Lage | **Bezug ist das Objekt selbst** (Lage + `heading`, wie heute), nicht ein Tag. Jeder Tag trägt seine Pose relativ zum Objektrahmen; der erste angelegte bekommt die Identität, ist aber nicht ausgezeichnet. Nur so lässt sich jeder Tag entfernen, ohne die anderen umzurechnen. |
| Mehrere Objekte, eine Konstellation | Über Sammelobjekte: das Objekt mit der Verankerung ist der Elternteil (das Rack), die anderen (Server, Switch, Sensor) sind Kinder mit `local`-Versatz. Nichts Neues zu bauen — `parent`/`local` gibt es. Der Träger darf unsichtbar sein: eine Konstellation steht für einen zusammenhängenden Ausschnitt der Welt („Wohnzimmer“, „Tisch“, „Rack 3“). Wer ihn lesen darf, bekommt daraus seine eigene 6DoF-Pose — relativ zum Anker exakt, absolut so gut wie dessen Weltlage. |
| ID-Wiederverwendung | Dieselbe Tag-ID darf an verschiedenen Orten vorkommen; die Zuordnung läuft wie heute über den Umkreis (`RADIUS_M`). 250 IDs sind kein globaler Vorrat, sondern ein lokaler. |

### Verankerung mit mehreren Tags

Ein Rack hat Tags oben, mitten, unten; der Techniker schwenkt die Kamera am
Rack entlang, ohne die Verfolgung zu verlieren, sobald irgendeiner der Tags im
Bild ist. Dafür muss die Lage der Tags zueinander bekannt sein — und die
**misst die App, der Mensch misst nichts**:

1. **Scannen.** Im Editor „Verankerung scannen": die Kamera läuft mit beiden
   Detektoren, der Nutzer fährt das Objekt ab. Immer wenn zwei oder mehr Tags
   gleichzeitig im Bild sind, liefert jedes Paar eine Beobachtung seiner
   Relativlage (Pose A⁻¹·B). Über viele Bilder und Paare entsteht ein Graph;
   die Relativlagen zum Bezugstag kommen als Median über die Kette heraus
   (Marker-Bundle-Kalibrierung, wie in ArUco/AprilTag „marker mapper").
2. **Bestätigen.** Die App zeigt die gesehenen Tags mit Bildausschnitt und
   Sichtungszahl; der Nutzer hakt ab, welche dazugehören („Bild 1, ArUco 7 und
   12 ja; ArUco 13 war nur zufällig im Bild"). Das kann die App nicht selbst
   entscheiden: ein Tag am Nachbarschrank ist genauso starr wie die eigenen.
   Die App kann aber **warnen**, wenn ein Tag seine Relativlage im Lauf des
   Scans geändert hat (etwas Bewegliches) oder nur in einem Bild war.
3. **Speichern** als Liste, jeder Tag mit Pose relativ zum Objektrahmen. Die
   Welt-Lage des Objekts bleibt, wie sie ist.

**Anlegen ist Erweitern.** Es gibt einen Ablauf, „Verankerung erweitern", und
er funktioniert ab null Tags: der erste bestätigte Tag bekommt die Identität,
jeder weitere braucht im Scan ein Bild gemeinsam mit einem schon bekannten
(oder eine Kette über andere neue). Bekannte Tags erscheinen im Scan grün,
neue als Vorschlag. Derselbe Ablauf misst einen bestehenden Tag nach
(„Nachmessen", etwa nach dem Umhängen eines Bilds). So wächst ein kleines
Ein-Tag-Experiment ohne Neuanlage zur Konstellation.

**Entfernen** ist Löschen eines Listeneintrags, nichts wird neu gerechnet —
das ist der Grund, warum der Bezug das Objekt ist und nicht der erste Tag.
Gilt auch für Brückentags (ein Tag in der Zimmerecke nur als Startpunkt des
Scans): nach dem Scan entfernen, die über ihn gemessenen Posen bleiben gültig.
Verschwindet der erste Tag, sitzt der Objektursprung an einer leeren Stelle;
das ist die Objektlage, wer sie verschiebt, verschiebt alle Tags mit.

Genauigkeit und Fallen, aus dem Spike abgeleitet:

* Je Bild liegt eine Tag-**Position** auf wenige Millimeter, die
  **Rotation** aus POSIT nicht: 1° Fehler im Tag A wird auf 1 m Hebel zu
  17 mm im Tag B. Darum die Relativlage aus den Tag-**Mittelpunkten**
  ableiten, sobald drei nicht-kollineare Tags da sind (starre Passung nach
  Kabsch), Rotationen nur als Stütze. Zwei Tags: Rotation nötig, dafür
  schräge Sichten bevorzugen (dieselbe Regel wie bei der Kalibrierung).
* Planar-Pose-Zweideutigkeit (POSIT liefert zwei Lösungen, frontal fast
  gleich gut): Paarweise die Kombination nehmen, die zur bisherigen Schätzung
  passt; Bilder mit kleinem Unterschied der beiden Fehler verwerfen.
* Beim **Verfolgen** mit mehreren sichtbaren Tags nicht die Posen mitteln,
  sondern **alle Ecken gemeinsam** in eine Pose rechnen (3D-Modell der
  Konstellation → POSIT für nicht-koplanare Punkte bzw. später PnP). Das ist
  stabiler als jeder Tag allein und wird besser, je weiter die Tags auseinander
  liegen.
* Maßstab kommt aus der gedruckten Tag-Größe — jede Tag-Größe steht am
  Eintrag. Bild-Marker brauchen die Breite wie heute.

Auswirkung auf die Bedienung: aus dem Abschnitt „Marker" im Editor wird
„Verankerung" mit Liste (Generieren / Bild hochladen / Scannen), die Druck-
ansicht druckt die ganze Liste als Blatt, und „Mobil/Fixiert" gilt für die
Verankerung als Ganzes. Für das Wandbild mit einem Tag ändert sich nichts
Sichtbares — die Liste hat einen Eintrag.

### Anlegen per Antippen

Der Detektor läuft **immer**, wenn die AR-Ansicht offen ist und Marker
eingeschaltet sind — auch ohne bekannte Kandidaten, dann mit wenigen Bildern
pro Sekunde (Suchmodus), und zieht an, sobald etwas im Bild ist. Bekannte Tags
erscheinen wie bisher mit Name und Abstand, unbekannte dünn und grau mit
„antippen".

Beim Antippen eines unbekannten Tags fragt ein Dialog die **Kantenlänge** ab
(Vorgabe 60 mm, der Druck-Standard; sie steht auf dem Blatt unter jedem Tag) —
ohne Größe kennt POSIT nur die Richtung, nicht den Abstand. Dann, je nach
Zustand:

| Zustand | Angebot |
|---|---|
| kein Objekt vorgemerkt | **Neues Objekt an diesem Tag anlegen** — mit Lage und Heading des Tags, Verankerung = dieser Tag (Identität). Braucht das Anlegen-Recht. |
| Objekt vorgemerkt, ohne Verankerung | **An Tag binden** — Tag wird erster Eintrag mit Identitätspose, das Objekt wandert an die gemessene Tag-Lage (es sitzt physisch dort; die Kartenposition war Schätzung). Braucht Bearbeiten am Objekt. |
| Objekt vorgemerkt, Verankerung vorhanden | **Verankerung erweitern** — nur wenn der Snap an einen bekannten Tag dieses Objekts frisch ist (dann steht die relative Pose auf Zentimeter). Sonst: „einen bekannten Tag mit ins Bild nehmen". |

Die Tag-Lage ist **nicht** die GPS-Position des Spielers, sondern
Spielerlage + R_Kamera · (Kamera→Tag) — der Snap rückwärts; die Tag-Normale
gibt das Heading. Ist der Spieler gerade an einem Tag ausgerichtet, ist die
neue Lage relativ zu diesem Anker zentimetergenau: das ist das „Erweitern"
aus dem Abschnitt oben, ohne eigenen Scan-Modus. Der Scan (4b) bleibt für
den Fall, dass viele Tags auf einmal eingemessen werden sollen.

„Vormerken" ist derselbe Menüpunkt wie beim Platzieren in Sammelobjekte.
Bibliothek: `addAnchorTag(objectId, tag)`, `removeAnchorTag(objectId, index)`,
`setAnchorMode(objectId, mode)`; die Oberfläche schreibt nie direkt.

### Fixiert und Mobil

Physikalisch ist die Beziehung symmetrisch: Kamera↔Marker-Pose plus Welt-Pose
des Markers ergibt die Kamera-Welt-Pose — oder umgekehrt. Der Schalter
entscheidet, **wem geglaubt wird**, wenn beides nicht zusammenpasst.

| Modus | Referenz | Bei Sichtung |
|---|---|---|
| **Fixiert** (Wandbild, Schrank-Tag) | der Marker | Spielerposition wird korrigiert (Snap). |
| **Mobil mit Telemetrie** (Roboter, dessen Agent die Lage schreibt) | der Marker, solange der Datensatz frisch ist | wie Fixiert, mit Frischeprüfung (`updated` bzw. `state.motion`). |
| **Mobil ohne Telemetrie** (Tracker auf Wagen, Gegenstand) | der Beobachter | das Objekt wird dorthin geschrieben, wo es gesehen wird — mit `move`-Recht, entprellt. |

Der dritte Fall ist der erste echte Nutzer des `move`-Rechts (am Server
durchgesetzt seit 22.10.2026, `docs/permissions.md`). Ein Beobachter muss kein Spieler sein: eine **fest montierte
Kamera** (Überwachungskamera mit bekannter Lage und Kalibrierung) als Agent
sieht Tags und schreibt Roboter- oder Gegenstandslagen laufend in die Welt —
derselbe Detektor in Node (`js-aruco2` läuft dort, Bilder aus FFMPEG), dieselbe
Bibliotheksmethode. Offen dafür: Regel bei mehreren Beobachtern (zuletzt
gesehen gewinnt; ein Agent mit eigener Telemetrie überstimmt Beobachter).

### Die Anzeige am Marker fixieren

Unabhängig vom Modus: solange ein Marker im Bild ist, wird sein Objekt
**relativ zur erkannten Marker-Pose im Kameraraum** gerendert, nicht über GPS
und Geo-Frame. Mit Sammelobjekten wird daraus das Rack-Bild: Server, Switch und
Sensor sind Kinder mit `local`-Versatz, der Tag an der Front gibt die Pose, die
Anzeige sitzt zentimetergenau auf dem Blech — egal was GPS, Kompass oder SLAM
gerade meinen. Die Spielerkorrektur ist ein Nebenprodukt derselben Messung.

## Datenmodell (Vorschlag, wird in Schritt 3 festgezurrt)

```jsonc
"state": {
  "anchor": {
    "mode": "fixed",                      // "fixed" | "mobile" — für die ganze Verankerung
    "tags": [
      { "kind": "aruco", "dict": "ARUCO_MIP_36h12", "id": 17, "sizeM": 0.06,
        "pose": { "x": 0, "y": 0, "z": 0, "rx": 0, "ry": 0, "rz": 0 } },        // Meter/Grad relativ zum Objektrahmen
      { "kind": "aruco", "dict": "ARUCO_MIP_36h12", "id": 18, "sizeM": 0.06,
        "pose": { "x": 0, "y": -0.9, "z": 0, "rx": 0, "ry": 0, "rz": 0 } },
      { "kind": "image", "image": "https://…/plakat.jpg", "sizeM": 0.42,
        "pose": { "x": 0.6, "y": -0.4, "z": 0, "rx": 0, "ry": 0, "rz": 0 } }
    ]
  }
}
```

Kein Tag ist ausgezeichnet; die Reihenfolge der Liste bedeutet nichts.
Heutige Bild-Marker (`state.marker` mit `image`,
`widthM`) werden beim Lesen auf eine Liste mit einem `image`-Eintrag
abgebildet; nichts muss migriert werden. Schlüssel englisch, wie überall in
Nutzdaten.

## Reihenfolge

1. **Spike am Gerät** — `client/poc/marker/` (README dort). Entscheidet
   js-aruco2 gegen OpenCV.js. Braucht Telefon, Kalibrierblatt und einen Tag.
2. **Marker-Pfad im Client** — *gebaut 10.11.*, siehe „Stand Schritt 2".
3. **Anlegen per Antippen** — *gebaut 20.11.*, siehe „Stand Schritt 3":
   Detektor immer an, unbekannte Tags grau, Tipp → Größe → anlegen / binden /
   erweitern; Bibliotheksmethoden für die Verankerung; Editor-Liste
   „Verankerung (Marker)" mit Modus und Entfernen (schreibt ins State-JSON,
   überführt `state.marker` dabei nach `state.anchor`). Offen: Bild hochladen.
4. **Marker-relatives Rendern** — *gebaut 20.11.* (`AnchorLock.js`): Objekt
   und Sammelobjekt-Kinder mit `local` hängen an der erkannten Pose, solange
   ein Tag sichtbar ist (größter Tag zählt); Rückfall auf die Geo-Lage nach
   400 ms. Mehrere sichtbare Tags gemeinsam (PnP über alle Ecken) steht noch
   aus.
4b. **Erweitern/Scannen** — ein Ablauf ab null Tags: Relativlagen aus dem
   Abfahren mit der Kamera, Bestätigen-Dialog, Nachmessen, Entfernen,
   Warnung bei beweglichen Tags.
5. **Mobil** — *Grundgerüst 20.11.* (`MobileAnchorWriter.js`): mobile Tags
   setzen den Spieler nicht; wer den Tag sieht, schreibt die Objektlage
   (1 Hz, nur bei ≥ 5 cm / 3°, 60 s Pause bei Ablehnung). *Telemetrie 20.11.:*
   ändert sich der Datensatz ohne eigenes Schreiben (Agent, anderer
   Beobachter), schweigt der Beobachter 10 s und der Tag setzt derweil den
   Spieler wie ein fester (`telemetryFresh`). `move` wirkt am Server seit
   22.10. (`moveNurPosition`, erlaubt lat/lon/altitude/rotation/local/heading
   — genau die Felder des Beobachters). Offen: Kamera-Agent, Gyro+Flow-Brücke
   zwischen Markern.

## Spike-Ergebnis (06.11.2026, Notebook-Webcam 1280×720, Chrome)

Tag 60 mm, Brennweite aus dem Blatt (f/w 0,774, zweimal auf 1 % reproduziert),
Tag und Kamera ruhig, je Messung 2 s:

| Breite | erkennen p50/p95 | 0,5 m σ x/y/z | 1 m σ x/y/z | Reichweite (Seite ≥ 20 px, Trefferquote) |
|---|---|---|---|---|
| 480 px | 5 / 12 ms | 1/0/4 mm | 3/1/10 mm | ~1,0 m |
| 640 px | 8 / 12 ms | 0/0/2 mm | 1/1/7 mm | 1,3 m bei 41 %, 1,5 m bei 5 % |
| 960 px | 14 / 19 ms | 0/0/1 mm | 2/1/8 mm | 1,85 m bei ~90 %, σ z 30 mm |

Schräg 45° in 1 m: 1/0/4 mm. Die Pose ist damit weit unter den Schwellen
(10 mm x/y, 30 mm z); **js-aruco2 reicht, OpenCV.js ist nicht nötig.** Die
Grenze ist nicht die Bibliothek, sondern die **Pixelzahl pro Tag**: unter
~22 px Seite bricht die Erkennung ein, die Hamming-Distanz steigt. Ab Werk
nahm der Detektor bis 11 falsche von 36 Bits an und erfand IDs aus dem
Hintergrund — Grenze 4, Mindestseite 20 px.

Folgen für Schritt 2:

* **Zwei Betriebsarten.** Suchen: ganzes Bild bei 640 px, wenige Male pro
  Sekunde. Verfolgen: nur ein Ausschnitt um die letzte Tag-Lage, aber aus dem
  **vollen** Kamerabild (1280 oder 1920 px). Der Ausschnitt ist klein, also
  schnell, und die Reichweite wächst mit der Kameraauflösung statt mit der
  Rechenzeit — ein 6-cm-Tag auf 3 m wird damit realistisch.
* Reichweite planbar: Seite_px = f/w · Breite · Taggröße / Abstand. Für Tags
  an Racks (2–3 m) eher 8–10 cm drucken.
**Telefon (10.11.2026, Android 10, Chrome 156, Kamera 720×1280 hochkant,
Blatt mit 12 Tags, 0,5–0,7 m):**

| | Telefon | Notebook zum Vergleich |
|---|---|---|
| Verarbeitungsbild | 640×1138 = 728 k px (Breite 640 im Hochformat) | 640×360 = 230 k px |
| erkennen p50 / p95 | 20,6 / 26,5 ms | 7,6 / 11,7 ms |
| **Bild holen** (drawImage + getImageData) | **30,2 ms** | 7,5 ms |
| Seitenbildrate | 18 fps | 60 fps |

Je Pixel ist der Detektor am Telefon **so schnell wie am Notebook** (28 gegen
33 ns/px) — die 20 ms kommen von der 3,2-fachen Pixelzahl, weil „Breite 640" im
Hochformat die kurze Kante war. Der eigentliche Engpass ist das **Holen des
Bildes**: 30 ms für die Kopie des Kamerabilds aus dem GPU-Speicher in ein
auslesbares Canvas. Beides zusammen drückt die Seite auf 18 fps.

Folgen für Schritt 2 (zusätzlich zu oben):

* **Pixelbudget statt Breite:** die lange Kante bestimmt die Größe, 640 heißt
  640×360 in beiden Ausrichtungen (≈ 7 ms erkennen am Telefon).
* **Kleineres Kamerabild anfordern,** wenn kein SLAM läuft (`?cam=640` im
  Spike): das Holen skaliert mit dem Kamerabild, nicht mit dem Zielbild.
* **Detektor aus dem Render-Thread:** Worker mit übertragenem Puffer; in
  Chrome `MediaStreamTrackProcessor` direkt im Worker, dann berührt der
  Main-Thread das Bild gar nicht. Erkennen darf dann 20 ms dauern, ohne dass
  die AR-Szene ruckelt.
* Verfolgen im Ausschnitt (siehe oben) senkt beides, Holen und Erkennen.

Nachmessung am selben Telefon, lange Kante 640:

| Kamerabild | Bild holen | erkennen p50 / p95 | Seitenbildrate |
|---|---|---|---|
| 720×1280 → 360×640 | 28,1 ms | 6,1 / 9,0 ms | 28 fps |
| 360×640 → 360×640 | **4,0 ms** | 7,1 / 9,6 ms | **60 fps** |

Das Holen hängt allein an der Größe des **Kamerabilds**, nicht des Zielbilds.
Mit kleinem Kamerabild kostet der ganze ArUco-Pfad am Telefon rund 11 ms und
läuft in jedem Bild bei 60 fps, selbst auf dem Main-Thread.

Fazit: js-aruco2 reicht; die Arbeit steckt in Bildquelle und Threading, nicht
im Detektor. **Schritt 1 ist abgeschlossen.**

Entschieden für Schritt 2:

* **Ohne SLAM:** Kamera mit langer Kante 640 anfordern, Erkennung in jedem
  Bild. Reichweite 6-cm-Tag ≈ 1,3–1,5 m (f ≈ 0,77 · 640 px).
* **Mehr Reichweite** nicht über ein größeres Vollbild (Holen 28 ms), sondern
  über den Ausschnitt: in Chrome liefert `MediaStreamTrackProcessor` im Worker
  `VideoFrame.copyTo(buffer, { rect })` — der Ausschnitt kommt aus dem vollen
  Kamerabild, ohne das ganze Bild zu kopieren. Suchen im kleinen Vollbild,
  Verfolgen im hochaufgelösten Ausschnitt. Ob `drawImage` mit Quellrechteck
  dasselbe spart, wird in Schritt 2 gemessen, nicht angenommen.
* **Mit SLAM:** die Bildquelle ist die 8th-Wall-Canvas; was deren Auslesen
  kostet, ist die erste Messung in Schritt 2.

## Stand Schritt 2 (10.11.2026)

Gebaut, Tests grün (72 Modul-Testdateien, UI 1114), am Gerät noch nicht gemessen:

| Baustein | Datei | Was es tut |
|---|---|---|
| Verankerung lesen | `client/core/anchors.js` | `state.anchor.tags[]` normalisieren; `state.marker` liest sich als Liste mit einem Bild-Tag |
| Bildquelle | `client/core/FrameSource.js` | Passthrough-`<video>` oder SLAM-Canvas → kleines CPU-Bild, Pixelbudget auf der **langen** Kante; Rückabbildung auf den Bildschirm (cover bzw. gestreckt) |
| Detektor + Snap | `client/core/ArucoTracking.js` | js-aruco2 (Hamming ≤ 4, Seite ≥ 20 px), POSIT je Tag, Kandidaten im 25-m-Umkreis, `snap()` in der Form von `computeSnap` (kamera-relativ, `theta` nur mit Engine, `upm` null), Overlay, Schrittweite nach Zeitbudget (`ajnaArucoCfg.budgetMs`) |
| Geometrie | `client/core/ArucoPose.js` | POSIT→Szenenkamera (z negiert), Tag-Normale, Tag-Versatz im Objektrahmen, Brennweite aus Intrinsics oder f/Kante — gegen die echte POSIT getestet |
| Kalibrierung | `client/core/MarkerCalibration.js`, `MarkerSheet.js`, `ArucoCalibrationHud.js` | Zhang über das Blatt, eigener Jacobi-Eigenvektor (die SVD der Bibliothek liest bei rangdefizienten Matrizen über das Ende), Panel in der AR-Ansicht, Ergebnis `ajna.aruco.fn` |
| Einstellung | `MobileShell.js`, `main.js` | „Tracking: Marker" = Aus / ArUco-Tags / Bild-Marker + ArUco-Tags; die Engine hängt nur an SLAM und Bild-Targets; „Kamera-Kalibrierung" mit Link aufs Blatt |
| Bibliothek | `client/core/vendor/js-aruco2/*.cjs` | als CommonJS (package.json ist `type: module`), ESM-Einstieg `index.js` |

Snap-Integration in `main.js`: in beiden Pfaden (SLAM-Pose und Kompass) gilt
`Bild-Target || ArUco`. Ein ArUco-Snap misst keine SLAM-Skala, darum keine
Koppelnavigation: zwei Sekunden halten, dann GPS wieder frei.

**Am Gerät (18.11., Fairphone 5, Passthrough):** Erkennung und Snap
funktionieren, Abstände stimmen mit der Blatt-Kalibrierung (f/Kante 0,384 —
dieses Telefon hat ein weites Sichtfeld; der Druck war auf 38 mm skaliert, mit
korrigiertem `sizeM` passt es), Schrägsicht und GPS-Rückfall in Ordnung. Zwei
Befunde führten zu Umbauten:

* **Hauptthread-Last:** dieselbe Erkennung kostete allein 7 ms, in der App
  110 ms plus 27 ms Bildholen (Babylon lastet CPU und Grafikpipeline aus) →
  Ruckler alle 300 ms. Seitdem laufen **Bildholen und Erkennung im Worker**
  (`aruco.worker.js`): `MediaStreamTrackProcessor` auf dem Kamera-Track bzw.
  `captureStream()` der SLAM-Canvas, VideoFrames werden im Worker skaliert und
  erkannt, Takt `ajnaArucoCfg.maxHz` (15). Ohne Track-Prozessor (Firefox,
  Safari) greift der Hauptthread das Bild und der Worker erkennt.
* **Overlay zu breit:** die AR-Fläche ist um die Tab-Leiste kleiner als das
  Fenster; das Overlay rechnet jetzt mit seiner eigenen Fläche.

**Nachgemessen (18.11., in der App/WebView):** Worker-Modus läuft
(`mode: stream`, 480×640), und die SLAM-Canvas liefert über `captureStream`
Bilder (612×1350 → 290×640, Erkennung mit Engine-Intrinsics). Der Detektor
braucht auf diesem Telefon in der App 80–110 ms je Bild — im Worker, also ohne
Ruckler, aber nur ~10 Hz; die Ursache (WebView, Kerne durch Babylon belegt)
ist noch offen. Platzhalter verankerter Objekte ist seitdem der **Tag selbst
in Originalgröße** mit gelbem Rahmen (`tagTexture.js`, GameObject), nicht mehr
der rote Würfel, der aus der Nähe den Bildschirm füllte.

**Lage des Tags einstellen (18.11.):** Objekt-Felder `lat/lon/altitude/heading`
und der Editor-Gizmo. Für verankerte Objekte ist `heading` die Drehung
(`rotation.y = −heading`, GameObject.applyData), der Gizmo-Ring schreibt
`heading` mit; die Tafeln tragen nur ihre Pose im Objektrahmen. Im
Kompass-Pfad richtet der Tag seit 18.11. auch die Blickrichtung (`yawDelta`),
weil der Kompass neben dem Rack um 90° daneben lag.

**Gier-Korrektur im Kompass-Pfad (18.11., am Gerät):** konvergiert (Delta 8° →
1°, Korrektur −75° — so weit lag der Kompass neben dem Rack daneben); je
Erkennung einmal gegen das ungeglättete Kameraziel, sonst schwingt es. Mit
Heading 290° liegen die übrigen Objekte richtig → `headingSign = 1` bestätigt.
Die Tafel blieb trotzdem unsichtbar: Babylons Nah-Clip von 1 m schnitt sie ab
(mit Engine gilt deren Projektion mit 1 cm) — jetzt `minZ = 0.1`.

**Sichtfeld der virtuellen Kamera (18.11.):** ohne Engine schätzte
`ArFovCalibration` das Sichtfeld aus 67° Lens-Annahme — im Hochformat 99°
vertikal; die Tafel saß zu nah an der Bildmitte und zu klein. Jetzt nimmt sie
das kalibrierte f/Kante (`focalNorm`), sobald eine Kalibrierung vorliegt, und
übernimmt es direkt nach „Übernehmen". Der Regler-Faktor bleibt als Feintrimm.

**Ohne Engine abgenommen (18.11.):** Deckung, Ruhe, Richtung, Rückfall. Zwei
Befunde danach: (1) Reichweite 0,73 m für 38 mm trotz 1280×720 — Chrome wählt
am Fairphone 5 die **Ultraweitwinkel** (f/Kante 0,38 ≙ 105°), ein Tag hat dort
halb so viele Pixel wie mit der Hauptkamera → Kameraauswahl in den Einstellungen
(`ajna.ar.camera_id`, `ArPassthrough.cameraConstraints`). (2) Versatz mit SLAM
je nach Blickrichtung: `slamCfg.fovScale` teilte die Engine-Intrinsics durch
2,5 (Altlast eines anderen Geräts) → Vorgabe 1.

**Das Zittern (18.–20.11., sechs Messrunden):** Ecken, Relativvektor,
Spieler-Root, Objekt, Kamera-Lokalposition — alles still, nur Babylons
Kamera-Weltposition sprang um 2–4 mm je Bild. Die absoluten Werte lösten es:
`globalPos ≈ (−28 828, −15, −47 298)` — die Szene lag **47 km vom Ursprung**
(erster GPS-Fix = Dummy-Position), und bei 47 000 m ist der kleinste
32-Bit-Schritt 3,9 mm. Jede Matrixrundung springt in diesen Stufen. Lösung:
**Floating Origin** (`GeoTransformer.recenter`, main.js `_maybeRecenter` ab
2 km; Spieler-Root umgerechnet, Kulisse/Gelände/Pfade/UWB/Marker-Vorschau
neu). Die Zitter-Diagnose (`ajnaJitter()`, `arucoTracking.jitter()`) bleibt
als Werkzeug. Nebenbefund: in der App blockierte ein toter Standard-Server
den Start-Connect der übrigen (AjnaManager.connect, behoben).

**Engine-Modus am Gerät (20.11., per `tools/phone-cdp.mjs` in der App
gemessen):** Deckung mit fovScale 1 passt; die Engine selbst läuft am
Fairphone 5 mit 13–14 fps (frisch) bzw. 7–8 fps (warm/mit CameraPixelArray).
Isoliert: Detektor aus 7,4 fps, Canvas-Rückfall 7,3, Engine-Graubild 6,7 —
der ArUco-Detektor kostet < 1 fps, das `CameraPixelArray`-Modul (synchrone
Auslese je Engine-Bild) rund 6 fps → Modul nur opt-in
(`ajnaArucoCfg.enginePixels`), Vorgabe captureStream. Dieser Engine-Build
legt das Graubild unter `processGpuResult.camerapixelarray` ab. Nord-
Korrektur aus dem Tag: erste Messung voll, dann 0,35 je Erkennung, Residuen
nach jeder Korrektur umbezogen (sonst pendelt die Welt mit dem Medianfenster).
Entscheidung des Betreibers: vorerst ohne SLAM („ArUco-Tags"), dort läuft
alles ruhig und schnell.

**Offen am Gerät:** Pendeln mit SLAM nach dem Residuen-Fix; Reichweite mit
größeren Tags. **Noch nicht gebaut:**
Verfolgen im Ausschnitt (`VideoFrame.copyTo({rect})`) — erst, wenn die
Reichweite im Feld nicht reicht.

## Stand Schritt 4 (20.11.2026)

`client/core/AnchorLock.js`: `objectWorld = inverse(tagInObject) · tagInCamera ·
cameraWorld` mit Babylon-Matrizen (Zeilenvektor-Konvention). POSIT-Frames sind
linkshändig (x rechts, y oben, z vorwärts), Szenenkamera und Tag-Rahmen
rechtshändig — beide über einen z-Flip (`R' = F·R·F`, `t' = F·t`). Während der
Sperre ist `transformPaused` gesetzt (wie beim Gizmo), die Kinder bekommen
`local = {east, north, up, heading}` im Rahmen des Elternteils (+x rechts,
+y oben, +z Blick). Gegen die echte POSIT und Babylons Matrizen getestet
(frontal, versetzt, gegiert, gedrehte Kamera, Tag-Versatz, Kinder, Halten
und Freigeben). Am Gerät: Kinder sprangen zuerst (Babylon-Matrix-Cache im
selben Bild → Kinder aus der berechneten Elternmatrix), dann „klebte es fast":
die Erkennung (15 Hz) wurde gegen die aktuelle Kamera (60 Hz) gesetzt →
jetzt stempelt der Worker die Aufnahmezeit (Epoche − `cameraLatencyMs` 40),
main.js hält 48 Kameramatrizen vor, die Sperre nimmt die passende. Offen am
Gerät: Kleben beim Schwenken, Latenzwert.
Aussetzer (Hand vor dem Tag, Bewegungsunschärfe, Bildrand beim Nahsehen):
die Sperre hält die letzte Lage 1,5 s (`holdMs`) — das IST der Ort — und
gleitet danach in 0,8 s (`fadeMs`) zur Geo-Lage zurück, statt zu springen;
ein Sprung liest sich als „weg". Taucht der Tag währenddessen wieder auf,
übernimmt die Sperre sofort. Beide Werte über `window.anchorLock` stellbar.
Die Nah-Clip-Ebene der Kameras liegt bei 0,1 m (SLAM-Projektion 0,01 m) —
was beim Nahsehen „abgeschnitten" wirkt, ist meist der Tag am Bildrand.

## Stand Schritt 3 (20.11.2026)

`ArucoTracking` sucht jetzt immer im Vorgabe-Wörterbuch (`cfg.dict`), ohne
Kandidaten im Umkreis mit `searchHz` 4 statt 15 Hz; Tags ohne verankertes
Objekt landen in `unknownDetections()` und werden dünn grau mit „ID n ·
antippen" gezeichnet (`showUnknown`). `tapTest(x, y)` prüft den Tipp gegen die
Bildschirm-Vierecke (14 px Rand), `poseForUnknown(u, sizeM)` löst die Pose
erst nach der Größenabfrage (`solvePlanarPose`). `ignore(key)` blendet einen
Tag für die Sitzung aus.

`TagBindDialog.js` fragt Kante (Vorgabe 60 mm) und Name ab und bietet je nach
Zustand: *Neues Objekt an diesem Tag*, *An „X" binden* (vorgemerktes Objekt
ohne Verankerung) oder *Verankerung von „X" erweitern* (vorgemerkt, verankert
und gerade gesperrt — `anchorLock.isLocked`). Vormerken ist der Menüpunkt
„📌 Zum Platzieren vormerken" aus den Sammelobjekten (`placingId()`).

Die Lage kommt aus `tagInCamera(pose) · cameraWorldAt(capturedAt)` — die
Kameramatrix zur Aufnahmezeit, nicht die aktuelle und nicht GPS.
`anchorPlacementFromTagWorld` macht daraus lat/lon/altitude/heading (Heading
aus der Tag-Normale, `rotation.y = −heading`; Höhe nach `altitudeRef` wie beim
Gizmo-Speichern), `tagPoseInObject` die relative Pose `{x,y,z,rx,ry,rz}` beim
Erweitern (`tagWorld · inv(objectWorld)`, `ry = −yaw°`). Beide in
`AnchorLock.js`, gegen Babylon getestet (Roundtrip durch `tagInObject`).

Bibliothek: `AjnaClient.addAnchorTag / removeAnchorTag / setAnchorMode`
(schicken den **ganzen** `state` mit, PATCH ersetzt JSON-Felder), durchgereicht
im `AjnaManager`. Beim Entfernen des letzten Tags verschwinden `anchor` und
`marker`. Am Gerät noch nicht abgenommen — Abnahme in dieser Reihenfolge:

1. **Suchmodus:** AR-Ansicht ohne verankertes Objekt im Umkreis, Marker an.
   Ein frisches Blatt-Tag ins Bild → grauer Rahmen „ID n · antippen";
   `arucoTracking.stats().rateHz` = 4, mit bekanntem Tag im Umkreis 15.
2. **Neues Objekt:** grauen Tag antippen, Kante prüfen (Blattaufdruck), Name,
   *Neues Objekt an diesem Tag*. Erwartung: Tafel liegt sofort auf dem Tag,
   Objekt steht im Editor mit `state.anchor` (ein Tag, Identitätspose),
   Heading = Wandnormale. Telefon dabei zwischen Tipp und Bestätigen bewusst
   schwenken — die Lage darf sich dadurch NICHT ändern (Kameralage ist zur
   Tippzeit eingefroren).
3. **Binden:** ein Objekt ohne Verankerung „📌 Zum Platzieren vormerken",
   zweiten Tag antippen → *An „…" binden*. Objekt wandert an den Tag.
4. **Erweitern:** Objekt aus 3 vormerken, seinen Tag im Bild halten (Sperre
   aktiv, Tafel klebt), einen weiteren Tag daneben antippen → *Verankerung
   erweitern*. Danach den ersten Tag abdecken: die Tafel muss über den zweiten
   Tag an derselben Stelle bleiben. Pose im Editor unter „Verankerung
   (Marker)" plausibel (Abstand in m, `ry` ≈ Winkel zwischen den Tags).
5. **Entfernen:** im Editor den ersten Tag entfernen, speichern — der zweite
   trägt weiter, Tafel unverändert.
6. **Ignorieren:** fremden Tag antippen → *Ignorieren*; Rahmen weg bis zum
   Neuladen.
7. **Telemetrie:** Objekt auf Mobil, Tag beobachten (`mobileAnchorWriter.writes`
   zählt), dann im Editor am PC die Lage ändern → am Telefon
   `mobileAnchorWriter.telemetryFresh(id)` = true, `deferred` zählt, zehn
   Sekunden keine Schreibvorgänge, danach wieder.

## Welche Kamera (27.11.2026)

Die Brennweite 0,34–0,38 je lange Kante (105–112° Sichtfeld), die bisher am
Fairphone 5 kalibriert wurde, gehört zur **Ultraweitwinkel**, nicht zur
Hauptkamera. Nachgemessen am Kameradienst des Telefons
(`adb shell dumpsys media.camera`, `availableFocalLengths` und
`sensor.info.physicalSize`):

| Android-ID | Chrome-Label | Linse | f | Sensorbreite | f/Kante |
|---|---|---|---|---|---|
| 0 | `camera 0, facing back` | Haupt | 5,56 mm | 8,19 mm | **0,68** (73°) |
| 2 | `camera 2, facing back` | Ultraweit | 2,19 mm | 5,73 mm | **0,38** (105°) |
| 1 | `camera 1, facing front` | Front | 3,23 mm | 5,23 mm | 0,62 |

Mit `facingMode: environment` allein nahm Chrome die Ultraweitwinkel — darum
die kurze Reichweite (0,7 m für 38 mm bei 1280 px) und das weite Sichtfeld der
virtuellen Kamera. Zwei Folgen im Code:

* **Vorgabe ist die Hauptkamera.** Ohne Wahl in den Einstellungen nimmt
  `ArPassthrough` die am niedrigsten nummerierte Rückkamera (`pickDefaultCamera`:
  Android-Konvention, ID 0 = primäre Rückkamera; Labels gibt es erst nach der
  Kamerafreigabe, davor entscheidet weiter `facingMode`). Am Gerät geprüft:
  „camera 0, facing back", 1920×1080. Nachtrag 09.12.: beim ersten Start
  der App sind die Labels leer, die Wahl ging leer aus und `facingMode` nahm
  wieder die Weitwinkel — `enumerateLabelled` öffnet dann einmal kurz eine
  Rückkamera (320 px), stoppt sie und fragt erneut (die Engine macht es
  genauso). **Mit SLAM wählt die Engine die Kamera**, am Fairphone 5 die
  Weitwinkel (ihre Geräteliste greift nur bei Samsung/Huawei/ASUS, sonst
  `facingMode`); der Detektor rechnet dann mit ihren Intrinsics. Das
  Kalibrier-Panel verweigert sich darum bei laufender Engine — gemessen hätte
  es den Canvas-Ausschnitt der Weitwinkel (0,34 statt 0,38 wegen des
  Cover-Zuschnitts) und den Rückfallwert `ajna.aruco.fn` überschrieben.
  Dabei mitgefunden: öffnet der AR-Tab den Passthrough und schaltet die
  Reichweiten-Automatik gleich darauf SLAM an, kam `disable()` an, bevor der
  Kamera-Stream da war — der Stream wurde danach trotzdem angeschlossen, und
  zwei Kameras liefen nebeneinander (Hauptkamera im Passthrough, Weitwinkel in
  der Engine). `enable()` zählt jetzt Generationen; ein spätes `disable()`
  gewinnt, der verspätete Stream wird gestoppt. Die Kameraliste der
  Einstellungen blieb leer: sie wurde einmal beim Start gebaut, wenn der
  Browser nur einen namenlosen Eintrag ohne ID kennt, und der dynamische
  `import()` von `ArPassthrough.js` lief im Mobil-Bündel nie durch (drei
  Bündel teilen sich `webpackChunkajna`). Jetzt fest eingebunden und bei jedem
  Öffnen der Einstellungen neu gefüllt. Hauptkamera am Gerät kalibriert
  (09.12.): f/Kante 0,734 bei 1920×1080 — höher als die 0,68 aus den
  Sensordaten, plausibel, wenn der 16:9-Videomodus den Sensor seitlich
  beschneidet; Gegenprobe mit einem Tag in gemessener Entfernung steht aus.
* **Die Engine nimmt dieselbe Kamera** (Entscheidung 09.12.2026). 8th Wall
  hat dafür keine Option — seine eigene Gerätewahl läuft nur auf
  Samsung/Huawei/ASUS, sonst entscheidet `facingMode`. `WorldTracker`
  umhüllt darum während des Engine-Starts `getUserMedia`: fragt die Engine
  nach einer Rückkamera ohne `deviceId`, bekommt sie die aus `chosenCameraId()`
  (Einstellung oder Vorgabe `camera 0`) hinzugesetzt; lässt sich die nicht
  öffnen, geht ihre eigene Anfrage durch. Das Label der geöffneten Kamera ist
  der Kalibrierschlüssel auch im Engine-Modus (`tracker.cameraLabel`);
  `arucoTracking.stats().engineFn` zeigt die Engine-Brennweite je lange
  Canvas-Kante zum Vergleich mit der Blatt-Kalibrierung. Kamerawechsel in den
  Einstellungen startet eine laufende Engine neu. Preis: SLAM sieht mit der
  Hauptkamera nur 73° statt 105°. Die Einstellung speichert das **Label** der
  Kamera, nicht die deviceId: die wechselt in der WebView mit jedem App-Start
  (gemessen 09.12.: gespeicherte ID passte zu nichts → `OverconstrainedError`
  → `facingMode` → Weitwinkel); eine Wahl, zu der keine Kamera mehr passt,
  fällt auf „Automatisch" zurück.

**Kandidaten und GPS (09.12.2026):** Beim Abnehmen des Modus „Mobil" wurde
Tag 7 mitten im Verfolgen grau (unbekannt). Gemessen: das GPS meldete drinnen
100 m Genauigkeit und setzte den Spieler in der Szene 184 m weit weg; bei
fixierten Tags hält der Snap den Spieler, bei mobilen gibt es keinen Snap,
also fiel der Tag aus dem 25-m-Kandidatenkreis. Dazu kam am selben Tag der
Zwilling: dieselbe Tag-ID an zwei Orten 5 km auseinander — der Snap setzte den
Spieler an den **falschen** Ort, von dort war der Zwilling „der nächste", und
die GPS-Plausibilität verwarf den echten Fix als 5 km daneben: ein Irrtum,
der sich selbst festhält. Regel seit 09.12. (Vorgabe des Users): Kandidaten
werden **an der GPS-Position** gemessen, nicht an der Spielerposition in der
Szene; nur Objekte **im Radius** (max. 25 m, 2 × GPS-Genauigkeit) kommen in
Frage — derselbe Druck 6,6 km von seinem einzigen Objekt entfernt bleibt
„unbekannt", statt den Spieler quer durch die Stadt zu setzen —, und unter
denen gilt **das nächste**. Liegt ein zweites Objekt mit derselben ID
**innerhalb**, ist das ein **Konflikt** — roter Rahmen mit
„Konflikt" im Overlay, einmal pro Minute eine Meldung in Konsole und
Nachrichten-Verlauf („Marker-Konflikt: Tag … gehört zu mehreren Objekten im
Umkreis von … m"); die bisherige Wahl hält, solange sie im Radius bleibt
(kein Flattern um die Mitte). Offen bleibt die Kehrseite: der Beobachter schreibt die Lage eines mobilen Objekts aus seiner
eigenen, GPS-getragenen Position — springt die, springt das Objekt mit. Darum
eine weitere Regel: der Beobachter schreibt
mobile Lagen nur, wenn seine eigene Position belastbar ist: GPS-Genauigkeit
≤ 25 m oder ein fixierter Tag hat ihn in den letzten 10 s gesetzt
(`MobileAnchorWriter.observerTrusted`, Zähler `untrusted`). Der gedachte
Aufbau ist also: **fixierter Tag als Bezug neben dem mobilen Objekt** — drinnen
ohne ihn bleibt das mobile Objekt, wo es ist.
* **Kalibrierung je Kamera.** `ajna.aruco.fn_by_camera` hält f/Kante je
  Track-Label (es überlebt eine gelöschte deviceId); `ajna.aruco.fn` bleibt der
  letzte Wert für Aufrufer ohne Kamera. Detektor, Kalibrier-Panel und
  `ArFovCalibration` fragen mit dem Label der laufenden Kamera. Läuft die
  Engine, ist das Bild ihr Canvas (eigene Kamerawahl, eigene Intrinsics) —
  dann kein Schlüssel. **Die Hauptkamera ist damit noch unkalibriert**
  (Vorgabe 0,78, Hardware sagt 0,68): einmal das Blatt schräg abfilmen.

Nicht geregelt: welche Linse die 8th-Wall-Engine für SLAM wählt.

## Offen

* **Bild-Marker hochladen** im Editor; heute nur als URL im State-JSON.

* **Start-Trägheit:** der Ursprung kommt vom Dummy-Fix, der echte Fix löst
  dann den Floating-Origin-Umzug samt Kulisse/Gelände-Neubau aus (5–10 s
  Sättigung). Gefunden 20.11.: die 30-s-Sperre zwischen Umzügen zählte ab
  Seitenstart (`_lastRecenterAt = 0`), der erste Umzug kam also frühestens
  nach 30 s — jetzt ab −∞, der erste Umzug nach zwei Prüfungen (≈ 4 s). Am
  Gerät nachmessen. Weiter offen: Umzug ohne doppelten Kulisse-Neubau.
* **Planar-Zweideutigkeit (POSIT):** POSIT allein machte am Gerät aus
  15°/15° Neigung reine 30°-Gier. Am Gerät aufgezeichnet (20.11., 42 s
  Neige-Sequenz): die erste Gauss-Newton-Fassung brach beim ersten nicht
  verbessernden Schritt ab und ließ ein Drittel der Nahfeld-Neigungen in
  einem schlechten Minimum (2–4,7 px). Jetzt `solvePlanarPose`: sieben Starts
  (beide POSIT-Lösungen, frontale Schätzung, vier gekippte) mit
  Levenberg-Marquardt, kleinster Pixelfehler gewinnt, Normalen-Stetigkeit
  nur unter 0,3 px Abstand. Synthetisch 0 von 60 Nahfeld-Fällen über 1 px,
  1,8 ms je Lösung am PC.
* **GPS-Plausibilität:** GPS meldete 55 km daneben; nach einem Snap wird es
  erst freigegeben, wenn sein Fix < 1 km von der Tag-Lage liegt — sonst zog
  jeder Tag-Verlust den Spieler weg und baute Kulisse/Gelände im Sekundentakt
  neu (die „Trägheit").
* Schritt 2 am Gerät: SLAM-Canvas-Auslesen, Normalen-Vorzeichen, Deckung
  (siehe „Stand Schritt 2").
* Ausschnitt-Verfolgung (`drawImage` mit Quellrechteck gegen
  `VideoFrame.copyTo({rect})`), wenn die Reichweite nicht reicht.
* Akku und Bildrate mit **beiden** Detektoren bei laufendem SLAM — erst in
  Schritt 2 messbar.
* Wörterbuch: MIP_36h12 (250 IDs, robust) als Vorgabe; ob ARUCO 7×7 (1023 IDs)
  als zweites angeboten wird, hängt an der Erkennungsrate bei kleinen Tags.
* Mehrere Beobachter im Mobil-Modus: heute „wer zuletzt schrieb, hat 10 s
  Ruhe" — ohne Gewichtung nach Abstand oder Kalibrierung.
* **Unauffällige Tags** (Idee 06.11.2026): Tags aus Polarisationsfolie
  (Zellen um 90° gedreht bzw. links-/rechtszirkular wie Kino-3D-Brillen,
  Verzögerungsschicht nach außen) sind fürs Auge gleichmäßig grau, für eine
  Kamera mit Analysator ein ArUco-Muster. Linear kippt mit der Kameradrehung,
  zirkular verliert ab ~45° Sicht; Spielertelefone haben keinen Filter.
  Zweite Variante: zwei Schwarz (Ruß vs. Farbstoff), nur im Infrarot ein
  Muster. Beides passt zur **festen Kamera als Agent** (Filter vor der Linse
  oder Polarisationssensor), nicht zum Telefon. Für Wohnräume bleibt das
  Wandbild als Bild-Target der unaufdringliche Weg. Versuch: 3D-Brille, ein
  Glas vor die Kamera, das andere in Zellen auf weißen Karton.

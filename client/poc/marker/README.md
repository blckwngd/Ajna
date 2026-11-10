# Marker-Spike — ArUco ohne 8th Wall

Beantwortet Schritt 1 aus [docs/marker.md](../../../docs/marker.md):

> **Reicht js-aruco2 (reines JS, ohne OpenCV) auf dem Telefon für Tags von
> 5–7 cm auf 0,5–2 m — bei welcher Bildrate und mit welchem Posen-Rauschen?**

Die Seite braucht keine Sensoren und keine Engine. Sie läuft im normalen
Browser, in Brave und im WebView.

## Ablauf

1. **Drucken:** Kalibrierblatt `/poc/marker/print.html?ids=0-11&mm=30` und
   den Mess-Tag `/poc/marker/print.html?ids=17&mm=60`. Drucken mit 100 %,
   matt, flach aufkleben. `mm` ist die Kante des **schwarzen** Quadrats; die
   weiße Ruhezone gehört dazu. Das Blatt verträgt einen falschen Maßstab, der
   Mess-Tag nicht.
2. **Kalibrieren** (einmal pro Gerät, ohne Metermaß):
   `/poc/marker/aruco.html?calib=sheet` öffnen und das Blatt aus 30–60 cm
   **schräg** zeigen — Telefon langsam um das Blatt herum kippen, aus mehreren
   Richtungen, 10–20 s. Frontale Bilder tragen nichts bei und werden verworfen
   („zu flach“); die Anzeige „Neigung NN° ✓“ sagt, wann es zählt. Im Kopf steht
   dann „f ≈ NNN px · f/w = N.NNN“. Die zweite Zahl ist unabhängig von der
   Verarbeitungsbreite — die nehmen wir mit.
   Warum das ohne Abstand geht: steht in `calib.js` oben und in
   [docs/marker.md](../../../docs/marker.md#kalibrierung-ohne-metermaß).
   Zur Kontrolle gibt es weiterhin `?size=0.06&d=1.0` (ein Tag in genau 1 m).
3. **Messen:** `/poc/marker/aruco.html?size=0.06` (die Brennweite liegt nach
   der Kalibrierung im localStorage, sonst `&fn=N.NNN`). Tag und Kamera
   **beide ruhig** — Tag an die Wand, Telefon aufstützen —, dann **„Messen
   3 s“**: nach 3 s Vorlauf werden 2 s eingefroren und als Messung gelistet.
   Das je einmal aus 0,5 m, 1 m und 2 m, dazu einmal schräg (45°). Die
   Live-Zeilen darunter enthalten Bewegung und das Weglegen, daraus kein
   Rauschen ablesen. Dann einmal mit `&w=480`, einmal mit `&w=960`.
4. **„Protokoll kopieren“** und den Text hierher zurückgeben. Er enthält
   Gerät, Einstellungen, Bildrate, Erkennungszeit (p50/p95) und je Messung
   Abstand und Rauschen (σ in mm) der POSIT-Pose.

Der Detektor nimmt ab Werk Codes mit bis zu 11 falschen von 36 Bits an und
erfindet so IDs aus Mustern im Hintergrund; die Seite begrenzt das auf
`?hd=4` und wertet Tags unter `?minside=20` Pixeln nicht (gelb gezeichnet).

## Was wir wissen wollen

| Frage | Schwelle |
|---|---|
| Erkennungszeit bei 640 px | unter 15 ms p50 — sonst nur jedes zweite Bild oder kleiner |
| Erkennt der Detektor einen 6-cm-Tag auf 2 m | Seitenlänge ≳ 20 px nötig; bei 640 px Breite und ~70° Sichtfeld sind das ~25 px — knapp |
| Rauschen der Pose in 1 m | σ unter 10 mm in x/y und unter 30 mm in z: brauchbar für den Snap; darüber muss OpenCV.js (solvePnP, Subpixel-Ecken) ran |
| Schräge Sicht (45°) | wird noch erkannt? POSIT-Fehler stabil? |
| Bildrate der Seite | bleibt bei 30 fps, während erkannt wird? |

## Ergebnis

Steht in [docs/marker.md](../../../docs/marker.md#spike-ergebnis-06112026-notebook-webcam-1280720-chrome):
js-aruco2 reicht, die Grenze ist die Pixelzahl pro Tag. Telefon: Detektor je
Pixel so schnell wie das Notebook, Engpass ist das Holen des Kamerabilds
(30 ms bei 720×1280). `?w=` meint seither die **lange** Kante, `?cam=` die
Kameragröße — am Telefon `aruco.html?cam=640` gegen die Vorgabe vergleichen.

## Dateien

- `aruco.html` — das Messgerät. Parameter stehen im Kopf der Datei.
- `print.html` — Tags als SVG in exakter Größe, einzeln oder als Blatt (`?ids=0-11`) in festem Raster.
- `sheet.js` — das Raster (mm-Koordinaten jeder Ecke), gemeinsam für Druck und Kalibrierung.
- `calib.js` — Brennweite aus Homographien zum Blatt (Zhang); in Node geprüft: synthetische f = 812 px wird bei 1 px Eckenrauschen auf ±2 px getroffen.

Die Client-Fassung dieser Rechnung ist `client/core/MarkerCalibration.js`
(mit eigenem Eigenvektor statt der SVD, die bei genau vier Punkten über das
Array-Ende liest), das Raster `client/core/MarkerSheet.js`. Diese Seiten hier
bleiben das Messgerät.
- `vendor/` — js-aruco2 2.0.0 unverändert (MIT), siehe `HERKUNFT.txt`.

Nicht Teil dieses Spikes: ArUco **neben** laufendem SLAM. Das misst sich erst im
echten Client, wenn der Detektor an der Bildquellen-Abstraktion hängt (Schritt 2).

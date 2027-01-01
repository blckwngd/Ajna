# Die App

<!-- nav -->
[← Inhalt](Home.md#inhalt) · Benutzen: [Erste Schritte](Erste-Schritte.md) · **Die App** · [Privatsphäre](Privatsphaere.md)
<!-- /nav -->










Der Haupt-Client liegt unter `/` und hat vier Reiter. Daneben gibt es Einzelseiten für Sonderfälle: `/index-map.html` (nur Karte, Desktop-Editor) und `/index-ar.html` (nur 3D/AR, ohne Reiterleiste).

Alle Ansichten haben denselben Aufbau: oben eine farbige Titelleiste mit Standort und weiteren Knöpfen, links die **Modi**, unten die Karte des gewählten Objekts. Die Farbe zeigt, worum es geht: Orange für Live, Violett für Spiel, Blau für Info, Grün für Technik, Rot für Menschen. Dunkel, hell oder automatisch wählst du unter *Einstellungen › Darstellung & Sprache*.

## 🗺 Karte

![Kartenansicht](img/app-karte.png)

Zweidimensionale Übersicht auf Basis von OpenStreetMap. Objekte erscheinen als Symbole an ihren echten Koordinaten.

- **Kartenebenen** (Knopf oben rechts): die Ajna-Karte in den Farben der App, eine helle, eine dunkle und Satellit; dazu die Interessensbereiche. Die Wahl wird gemerkt.
- **Objekt antippen** zeigt unten seine Karte mit Entfernung, Richtung und den wichtigsten Aktionen. *Im Scanner* erfasst es dort, *Mehr …* öffnet alle Aktionen — welche erscheinen, hängt von deinen Rechten am Objekt ab. Ein Tipp ins Leere schließt die Karte.
- **Untersuchen** öffnet das Objekt als Karte im Stil einer Spielkarte: Foto, Bild des 3D-Modells oder Symbol, Werte, Beschreibung, Herkunft und die wichtigsten Aktionen. *Auf-* und *Zuklappen* gibt es bei Sammelobjekten, *Einsammeln* bei allem, was als aufnehmbar markiert ist (auch bei eigenen Objekten), *Bearbeiten*, wenn du darfst. Das gilt in jeder Ansicht und auch im Inventar. ✕, Escape oder ein Tipp daneben schließt sie.
- **Modus** (Leiste links): zeigt nur eine Art von Inhalten, siehe [Scanner](#-scanner).
- **Zoomen**: mit zwei Fingern, Doppeltipp oder den Knöpfen. Der Maßstab bleibt beim Wechsel der Ansicht, des Modus und nach einem Neustart erhalten.
- **Knöpfe rechts**: vergrößern, verkleinern, zur eigenen Position.
- **Eigene Objekte verschieben**: mit gedrücktem Zeiger ziehen.
- **Rechtsklick / langes Tippen** auf freie Fläche legt ein neues Objekt an dieser Stelle an.
- **Inhaltsfilter** (Knopf *Filter*): Agents melden an, welche Ebenen sie liefern. Hier wählst du pro Agent aus, was du sehen willst — z. B. POIs ja, WLAN-Netze nein. Ganz oben stehen die Modi des Scanners als Presets: *Live* schaltet alles ein, was sich gerade bewegt, also Flugzeuge, Schiffe und Fahrzeuge, auch wenn du es sonst ausgeblendet hast. Änderungen an den Schaltern gelten dann bis zum nächsten Preset; mit *Alles* ist deine eigene Auswahl wieder da.
- **Sammelobjekte**: Ein Objekt kann andere enthalten — ein Serverschrank seine Server, eine Truhe ihre Beute, ein UWB-Netz seine Anker. Eingeklappt zeigt es ein Abzeichen (Anzahl · Status, orange bei Warnung, rot bei Fehler) und einen Pfeil ▸. **Aufklappen** auf der Objektkarte oder im Aktionsmenü zeigt den Inhalt — an seiner Lage oder, bei Truhen, im Kreis darum. Was du auf- und zuklappst, gilt nur für dich. Ein Objekt **hineinlegen**: am Objekt „📌 Zum Platzieren vormerken", dann am Sammelobjekt „📥 … hierin platzieren" — oder es auf der Karte einfach auf das Sammelobjekt ziehen und die Rückfrage bestätigen. Es bleibt, wo es steht, und wandert ab jetzt mit. Aus dem **Rucksack** geht es direkt: im Inventar „📍 Platzieren" wählen und dann das Sammelobjekt antippen statt einer freien Stelle — der Gegenstand liegt danach in der Truhe. „📤 Herausnehmen" holt es wieder heraus. Löschst du ein Sammelobjekt mit Inhalt, fragt die App, ob der Inhalt mit soll oder eine Ebene hochrückt.

## 🥽 AR

![AR-Ansicht mit anvisiertem Objekt](img/app-ar.png)

<sub>Entwicklungs-Instanz mit Testdaten; ohne immersives WebXR ersetzt eine Himmelskuppel das Kamerabild.</sub>

Dieselbe Welt in 3D, am selben Ort stehend, am Telefon gleich mit Kamerabild. Die Brille oben rechts schaltet die Stereo-Ansicht für eine Cardboard-Halterung: zwei Augen nebeneinander, Querformat, die Leisten verschwinden; ein Tipp auf den Bildschirm beendet sie. Objekte wählst du dort mit dem Blick: Anschauen zeigt Karte und Aktionen vor dir, gut eine Sekunde auf einer Aktion verweilen löst sie aus. Lange gedrückt öffnet die Brille stattdessen Chrome für immersives WebXR, angemeldet und mit denselben Filtern; ohne ARCore nimmt Chrome dort seine eigene Cardboard-Darstellung.

- **Titelleiste**: Standort und Genauigkeit, Güte des Kompasses und unter *⋯* Kamerabild, Editor und Debug. Darunter läuft der Kompass mit.
- **Modus** (Knopf links): antippen zeigt alle Modi.
- **Beschriftungen** schweben über den Objekten, an einer schmalen Säule zum Boden verankert. Sie skalieren mit der Entfernung; die angeschaute Tafel wird größer. Was draufsteht, bestimmt der Agent über `appearance.label` ([Objektmodell](Objektmodell.md)).
- **Kulisse**: Straßen, Gebäude und Gewässer aus OSM als Drahtgitter, dazu ein Höhenrelief. Beides zieht mit der Kamera mit.
- **Minimap**: runde Karte des aktuellen Kamerastandorts, nordorientiert, mit Blickkegel. Ziehen verschiebt sie, zwei Finger zoomen, die vier Eckknöpfe schalten Kartenstil, Zoom und Schließen.
  Objekte im sichtbaren Umkreis erscheinen als reines Symbol und laufen live mit; den Namen zeigt ein Tooltip beim Überfahren (am Telefon beim Antippen). Anfassen lässt sich dort nichts — gehandelt wird in der AR-Ansicht oder auf der großen Karte. Der Inhaltsfilter gilt auch hier.
  Der Ausschnitt folgt der Flughöhe: je höher die Kamera, desto weiter der abgedeckte Radius. Zoomst du von Hand, gilt dein Abstand zur automatischen Stufe weiter — beim Steigen und Sinken zoomt die Karte dann entsprechend mit.
- **Leiste am rechten Rand**: Inventar, Chat, Freunde, Aufträge, Inhaltsfilter und Minimap liegen in einer Leiste, die der Griff am rechten Rand ein- und ausfährt. Antippen eines Knopfs oder ein Tipp daneben schließt sie wieder; **Anheften** (Nadel) lässt sie offen. Langer Druck auf einen Knopf zeigt seinen Namen. Am Rechner: Taste **H** für die Leiste, die Buchstaben am Knopf (I, C, E, Q, F, M) für die Fenster.
- **Sammelobjekte** verhalten sich wie auf der Karte: eingeklappt tragen sie das Abzeichen in ihrer Beschriftung, Aufklappen und Hineinlegen laufen über das Aktionsmenü; aus dem Inventar heraus „📍 Platzieren" wählen und die Truhe antippen. Beute aus einer aufgeklappten Truhe lässt sich einsammeln — damit ist sie aus der Truhe heraus.
- **Schnellzugriff**: das anvisierte Objekt zeigt unten seine Karte und die wichtigsten Aktionen.

## 📡 Scanner

![Scanner im Modus Live](img/app-scanner.png)

Zeigt, was um dich herum ist: oben eine Sichtscheibe, die sich mit dir dreht, darunter die Auswertung des erfassten Ziels und die Liste der übrigen Objekte. Die Pfeile in der Liste sagen, wohin du dich drehen musst.

- **Modus** (Leiste links): *Alles*, *Live* (Flugzeuge, Schiffe, Bus und Bahn, besenderte Tiere), *Spiel*, *Info* (Wikipedia, Denkmäler, Orte), *Technik* (WLAN, Sensoren, eigene Geräte) und *Menschen*. Der Modus gilt auch für Karte und AR und lässt sich dort ebenso umschalten. Ein Modus zeigt alles aus seinem Bereich, auch was du im Inhaltsfilter ausgeblendet hast; unter *Alles* gilt wieder deine eigene Auswahl. Nach einem Neustart ist *Alles* aktiv.
- **Zielen**: Sichtscheibe gedrückt halten und das Telefon schwenken. Was im Lichtkegel liegt, wird angezeigt; Loslassen erfasst es. Das braucht einen Kompass.
- **Antippen** eines Punkts oder einer Zeile erfasst direkt. ✕ oder ein Tipp ins Leere löst wieder.
- **Reichweite**: mit zwei Fingern oder über + und −, von 10 m bis 30 km. Sie bleibt beim Moduswechsel gleich, und Karte und Scanner teilen sich den Maßstab: Zoomst du in der einen Ansicht, ist die andere genauso nah. Gezielt wird nur auf Objekte innerhalb der Reichweite.
- **Hosentasche** (Knopf in der Sichtscheibe): Du steckst das Telefon ein, und es meldet per Vibration und kurzer Ansage, wenn etwas Neues in deine Nähe kommt oder ein Gegner in Angriffsreichweite ist.
  - Es zählt, was der gewählte Modus zeigt, und nur innerhalb der eingestellten Reichweite. Was stillsteht, wird erst ab 200 m gemeldet, damit es nicht ständig spricht. Fahrendes und Fliegendes gilt bis zur vollen Reichweite.
  - Was beim Einschalten schon da ist, wird nicht angesagt. Zwischen zwei Meldungen liegen mindestens 30 Sekunden, mehrere Funde kommen zusammen. Warnungen vor Gegnern kommen sofort.
  - Laufende Musik pausiert für die Ansage und läuft danach weiter (Android-App). Während eines Telefonats vibriert es nur.
  - Unter *Einstellungen → Hosentaschen-Modus* schaltest du die Sprache ab. Der Modus hält Standort und Verbindung auch bei gesperrtem Bildschirm aktiv und braucht mehr Akku. Nach einem Neustart der App ist er aus.
- **Hell und dunkel** (☀ oben rechts): hell für draußen bei Sonne. Gilt für die ganze App.

## Woher ein Objekt stammt

Objekte tragen ein Feld, in dem der anlegende Agent seine Quelle nennt — das ist eine **Selbstauskunft**, kein Nachweis. Die App prüft sie gegen das Konto, dem die Quelle gehört, und zeigt das Ergebnis im AR-Callout, in der Objektliste und im Tap-Menü:

| | |
|---|---|
| **✓ @handle** | Bestätigter Agent dieser Instanz |
| **@handle** | Der Inhaber der Quelle — vom Betreiber aber nicht bestätigt |
| **? quelle** | Quelle auf diesem Server nicht registriert. Kein Verdacht, nur keine Bestätigung |
| **⚠ angeblich @handle** | Gibt sich als fremde Quelle aus. **Inhalt als unbelegt behandeln** |

In Listen erscheint nur die Warnung — sonst ginge sie in Häkchen unter. Gewöhnliche Nutzerobjekte tragen nichts, sie behaupten ja auch nichts.

## ⚙️ Einstellungen

Alle Einstellungen gelten **pro Gerät** und liegen lokal im Browser. Die
Übersicht zeigt zu jedem Abschnitt, was gerade eingestellt ist. Antippen öffnet
ihn als eigene Seite, die Titelleiste führt zurück. Erklärungen stehen hinter ⓘ.

| Abschnitt | Inhalt |
|---|---|
| **Konto** | Anmelden, abmelden; darunter *Verwaltung*: Server (mehrere gleichzeitig möglich), Profil, Inhaltsfilter |
| **Privatsphäre** | Standort-Freigabe je Server, siehe [Privatsphäre](Privatsphaere.md) |
| **Darstellung & Sprache** | Dunkel, hell oder automatisch; Sprache der Oberfläche; Namen und Aktionen vorlesen lassen |
| **Sichtweite** | Wie weit Objekte, Kulisse, Gelände und Animationen gezeichnet werden |
| **AR-Ansicht** | Blickfeld, Nord-Offset, Augenhöhe, Kompass-Anzeige, Objekt-Aura, Karten-Kompass |
| **Tracking** | Kamera, Bewegungs-Tracking (SLAM), Marker, Kamera-Kalibrierung |
| **Geräte** | Zauberstab, UWB-Module und „Zeigen unterwegs" (nur mit *Erweiterte Funktionen*) |
| **System** | App im Hintergrund, echtes GPS oder Testposition, erweiterte Funktionen einblenden |
| **Debug** | Diagnose und Ereignis-Protokoll (nur mit *Erweiterte Funktionen*) |
| **Hilfe** | Handbuch |

### Sichtweite

![Sichtweiten-Regler](img/app-sichtweite.png)

Drei Regler begrenzen, was die 3D-Ansicht zeichnet — der wirksamste Hebel gegen Ruckeln auf schwachen Geräten.

- **Objekte** — horizontale Entfernung zur Kamera. Ganz rechts heißt unbegrenzt und ist die Voreinstellung; sonst verschwinden Flugzeuge und Schiffe, die naturgemäß weit weg sind.
- **Kulisse** — Gebäude, Straßen, Gewässer, Gleise. Der teuerste Posten.
- **Gelände** — Höhenrelief ringsum. Wird automatisch mindestens so groß wie die Kulisse.

### Tracking in der AR-Ansicht

Zwei Einstellungen bestimmen, woran sich die AR-Ansicht ausrichtet:

- **Tracking: SLAM** — *Aus* (nur Kompass), *Rotation* (ruhige Blickrichtung
  aus dem Kamerabild, gegen das Schwimmen) oder *Voll* (auch die Position).
  Braucht Bewegungssensoren; Brave und Firefox liefern keine.
- **Tracking: Marker** — *Aus*, *ArUco-Tags* oder *Bild-Marker + ArUco-Tags*.
  Sobald ein Tag oder Bild-Marker eines verankerten Objekts im Bild ist, wird
  die eigene Position daran ausgerichtet, genauer als GPS und Kompass. ArUco-
  Tags (schwarz-weiße Quadrate, etwa an Serverschränken) brauchen weder die
  Tracking-Engine noch Sensoren; Bild-Marker (Wandbilder, Plakate) laufen über
  die Engine.

**Kamera-Kalibrierung:** Für genaue Abstände zu ArUco-Tags muss die App die
Brennweite der Kamera kennen. Einmal pro Gerät: das Tag-Blatt drucken (Link in
den Einstellungen, zwölf Tags), in der AR-Ansicht *Kalibrieren…* und das Blatt
aus 30–60 cm **schräg** aus mehreren Richtungen zeigen, bis *Übernehmen*
anwählbar wird. Frontale Ansichten zählen nicht, das Panel sagt, wann es passt.
Ein Metermaß ist nicht nötig, und ob der Drucker das Blatt exakt in Originalgröße
druckt, spielt dafür keine Rolle. Ohne Kalibrierung rechnet die App mit einem
Schätzwert, die Abstände sind dann einige Prozent ungenau.

Wie man Tags druckt und Objekte daran verankert, steht in [Marker](Marker.md).

### Mehrere Server gleichzeitig

Unter *Zugang → Server* lassen sich weitere Instanzen hinzufügen. Der Client verbindet sich zu allen und zeigt deren Objekte nebeneinander; Anmeldung, Gruppen und Inventar bleiben **je Server getrennt**. Auch die Standort-Freigabe wird pro Server eingestellt — ein Server, dem du nicht traust, bekommt „Verborgen", während ein anderer „Genau" bekommt.

<!-- navfuss -->
---

← [Erste Schritte](Erste-Schritte.md) · [Inhalt](Home.md#inhalt) · [Privatsphäre](Privatsphaere.md) →
<!-- /navfuss -->

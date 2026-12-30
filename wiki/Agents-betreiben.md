# Agents betreiben

<!-- nav -->
[← Inhalt](Home.md#inhalt) · Betreiben: [Server betreiben](Server-betreiben.md) · **Agents betreiben** · [Berechtigungen](Berechtigungen.md)
<!-- /nav -->

<!-- seiteninhalt -->
**Auf dieser Seite:** [Mitgelieferte Agents](#mitgelieferte-agents) · [Erststart](#erststart) · [Interessensbereiche](#interessensbereiche) · [Wer darf Agents Kommandos geben?](#wer-darf-agents-kommandos-geben) · [Dauerbetrieb](#dauerbetrieb) · [Läuft es?](#läuft-es)
<!-- /seiteninhalt -->

Agents sind normale Node-Prozesse, die sich als regulärer Benutzer anmelden und Objekte pflegen. Ein leerer Server ist funktionsfähig, aber leer — die Agents machen die Welt aus.

## Mitgelieferte Agents

| Agent | Start | Was er tut | Braucht |
|---|---|---|---|
| **World-Director** | `npm run director` | Belebt die Welt: setzt Figuren, plant Wege über das Straßennetz, lässt Vögel und Drachen fliegen, verteilt Truhen mit Beute (`WD_COUNT_CHEST`, Vorgabe 1; leere Truhen füllt er beim Start nach). Folgt den Interessensbereichen der Spieler. | — |
| **POI-Bridge** | `npm run poi` | Legt Punkte von Interesse aus OpenStreetMap an (Bänke, Cafés, Brunnen), dazu Wikipedia-Artikel, Commons-Fotos und **Denkmäler** (Natur-, Kultur-, Stolpersteine) — drei getrennt schaltbare Quellen. | — |
| **Karte von Morgen** | Teil von `npm run poi` | Initiativen, Projekte und Unternehmen, die Unterstützung verdienen (kartevonmorgen.org). Eigene Quelle `kartevonmorgen` mit eigenem Schalter — `POI_KVM=0` schaltet sie ab. Veranstaltungen bleiben draussen, bis Objekte eine Lebensdauer haben. | — |
| **AIS-Bridge** | `npm run ais` | Schiffspositionen von aisstream.io. | API-Schlüssel |
| **ADS-B-Bridge** | `npm run adsb` | Flugzeuge von adsb.fi und adsb.lol, mit Zugang auch OpenSky. Fotos von airport-data.com, abschaltbar mit `ADSB_PHOTOS=0`. | optional OAuth2 |
| **C-ITS-Brücke** | `npm run cits` | Straßenverkehr aus C-ITS-Funksprüchen über opentrafficmap.org: Ampeln mit Signalphase, Straßenstationen, Straßenbahn und Bus mit Linie — und, wenn gewünscht, Fahrzeuge. Siehe unten. | — |
| **APRS-Brücke** | `npm run aprs` | Amateurfunk-Positionsbaken über APRS-IS: Fahrzeuge, Wetterstationen, Digipeater, ausgerufene Objekte. **Nicht** über die aprs.fi-API — die kann nur einzelne Rufzeichen und verbietet Zwischenspeichern. Braucht einen ausgehend offenen Port 14580. | Kennung (`APRS_CALL`) |
| **WiGLE-Bridge** | `npm run wigle` | WLAN-Netze aus WiGLE. | Zugangsdaten |
| **Movebank-Bridge** | `npm run movebank` | Besenderte Wildtiere aus Movebank. | Zugangsdaten |
| **Home-Assistant-Gateway** | `npm run ha-gateway` | Smart-Home-Geräte als Objekte, in beide Richtungen. Eigene Anleitung: [`docs/homeassistant.md`](https://github.com/blckwngd/Ajna/blob/main/docs/homeassistant.md) | HA-Instanz |
| **Roboter** | `npm run robot` | Betreibt ein teilautonomes Gerät (Rover, Hexapod) als Spielobjekt: Wegpunkte, Spielaktionen, Telemetrie. Mit `ROBOT_DRIVER=sim` **ohne jede Hardware** ausprobierbar — Agent, Navigation und Ajna-Objekt sind echt, nur die Räder nicht. Einen eigenen Antrieb anschliessen: siehe `agents/lib/robot-driver.mjs`. | — (Simulation) |
| **UWB-Anker** | `npm run uwb-anchors` | Legt UWB-Anker aus einer JSON-Datei als Objekte an; ein Netz wird zum Sammelobjekt, seine Anker hängen darin. Siehe [`docs/uwb.md`](https://github.com/blckwngd/Ajna/blob/main/docs/uwb.md) | Ankerdatei |
| **Wand-Agent** | `npm run wand-agent` | Gegenstück zum Zeigegerät. Siehe [`docs/wand-slice.md`](https://github.com/blckwngd/Ajna/blob/main/docs/wand-slice.md) | Zauberstab |
| **Persona** | `npm run persona -- --persona <name>` | **Eine** Figur mit **eigenem Konto** je Prozess — geht die Wege eines Spielers statt die des Directors und stößt an dieselben Wände. Einmalig `--setup` (legt das Konto als Superuser an und versiegelt es). Beschreibung in [`personas/README.md`](https://github.com/blckwngd/Ajna/blob/main/personas/README.md) | `AJNA_SU`/`AJNA_SU_PASS` fürs Setup |

## Erststart

Jeder Agent bringt einen Einrichtungsassistenten mit. Fehlt eine Pflichtangabe, startet er von selbst; erzwingen lässt er sich mit `--setup`:

```bash
node agents/ais-bridge.mjs --setup
```

Der Assistent fragt die nötigen Werte ab (Kennwörter verdeckt) und schreibt sie nach `agents/.env.<name>` mit Dateirechten `0600`. Ohne Terminal — etwa unter pm2 — bricht ein Agent mit fehlender Konfiguration mit einer klaren Meldung ab, statt still nichts zu tun.

### Konto für den Agenten

Jeder Agent braucht ein eigenes Benutzerkonto (kein Administrator). Das lohnt sich doppelt: Rechte lassen sich pro Agent vergeben, und `state.source` plus Eigentümerschaft machen sichtbar, wer was angelegt hat.

Damit Spieler die Objekte sehen, braucht das Konto Standard-Rechte:

```json
[{ "subject_type": "authenticated", "rights": ["view"] }]
```

Ohne diesen Eintrag legt der Agent fleißig Objekte an, die niemand sieht — der häufigste Anfängerfehler.

## Interessensbereiche

Die meisten Bridges fragen ihre Quelle **nur dort ab, wo Spieler sind**. Grundlage ist das anonymisierte Aggregat der Interessensbereiche ([Privatsphäre](Privatsphaere.md)).

Das hat eine Folge, die man kennen sollte: **Steht kein Spieler mit Freigabe „Gegend" oder höher auf dem Server, tun diese Agents nichts** — und das ist richtig so. Wer zum Ausprobieren trotzdem Daten sehen will, setzt einen festen Mittelpunkt, etwa `ADSB_CENTER_LAT`/`ADSB_CENTER_LON`, der als Rückfallposition dient.

## Wer darf Agents Kommandos geben?

Spieler können laufenden Agents Kommandos schicken (etwa `spawn` an den World-Director). Der Server prüft dabei nur, **dass** jemand angemeldet ist — die Auswahl trifft der Agent.

Voreinstellung ist „jeder Angemeldete“; Abklingzeiten und Obergrenzen begrenzen den Schaden. Enger geht über eine Liste von Konto-IDs:

```ini
WD_COMMAND_USERS=p48f2t9sf416mdo,ls01i6k496eb1q3
```

Abgelehnte Kommandos landen mit Absender im Protokoll.

## Dauerbetrieb

Auf dem Server laufen die Agents unter pm2, und zwar **über `ecosystem.config.cjs`** — nicht über einzelne `pm2 start`-Aufrufe. Welche Agents laufen, steht dort in der Liste `AGENTS`:

```js
const AGENTS = [
  'poi-bridge',
  'world-director',
  // 'cits-bridge',   // einschalten: Kommentarzeichen weg
]
```

Die Datei ist eingecheckt. Ändere sie **im Repo, nicht auf dem Server** — `scripts/deploy.sh` zieht mit `git pull --ff-only`, und eine lokale Änderung auf dem Server lässt den nächsten Deploy auflaufen.

Einen Agenten dazuzunehmen sind drei Schritte:

1. **Konto anlegen** (siehe oben) und die Standard-Rechte setzen, sonst sieht niemand die Objekte.
2. **Auf dem Server einrichten** — der Assistent schreibt `agents/.env.<name>` mit Rechten `0600`:
   ```bash
   node agents/cits-bridge.mjs --setup
   ```
3. **Ausrollen:** `npm run deploy` (zieht, baut, prüft die Migrations-Historie, lädt pm2 neu und speichert die Prozessliste).

> **Der Name der .env-Datei ist nicht der Dateiname des Agenten.** Er kommt aus dem ersten Argument von `bootAgent(…)` und ist meist kürzer:
>
> | Agent | .env-Datei |
> |---|---|
> | `adsb-bridge` | `agents/.env.adsb` |
> | `ais-bridge` | `agents/.env.ais` |
> | `ais-vesselfinder` | `agents/.env.ais-vf` |
> | `cits-bridge` | `agents/.env.cits` |
> | `homeassistant-gateway` | `agents/.env.ha-gateway` |
> | `movebank-bridge` | `agents/.env.movebank` |
> | `poi-bridge` | `agents/.env.poi` |
> | `wigle-bridge` | `agents/.env.wigle` |
> | `world-director` | `agents/.env.director` |
>
> Wer `agents/.env.cits-bridge` anlegt, bekommt einen Agenten, der die Datei nie liest und mit „Fehlende Konfiguration" abbricht.

Zum Ausprobieren startet `npm run stack:all` den Stack zusammen mit POI, AIS, ADS-B, WiGLE und World-Director in einem Terminal.

> **Ein Agent je Objekt.** Mehrere Agents dürfen dasselbe Objekt anfassen, aber sie stimmen sich nicht ab — bei gleichzeitigen Änderungen gewinnt die letzte. Unter Windows ist die häufigste Ursache ein zweiter, vergessener Prozess: zwei Schreiber lassen Figuren springen.

## Läuft es?

```bash
node tools/ajna.mjs objects --limit 5      # was liegt auf dem Server?
pm2 logs ajna-director                     # was macht der Agent?
```

Jeder Agent protokolliert mit seinem Namen als Präfix, etwa `[director] …`. Bridges melden beim Start ihre Konfiguration — Radius, Taktrate, Grenzen —, sodass Fehlkonfigurationen in der ersten Zeile auffallen.

### Wie viel Speicher braucht er?

Jeder Agent sagt das von selbst, beim Start und dann alle zehn Minuten:

```
[director] Speicher beim Start: RSS 63 MB · Heap 10.2/14 MB · Heap-Grenze 208 MB · Marke 166 MB
[director] [speicher] RSS 118.4 MB · Heap 74.2/96 MB · +6.1 MB seit der letzten Meldung
           · Figuren 42 · Wegegraphen 24/24 Einträge · 88 % Treffer · 31 verdrängt
```

Der **Zuwachs** ist die eigentliche Auskunft: „118 MB" sagt nichts, „118 MB,
vor zehn Minuten 112" sagt alles. Wird die Marke überschritten, kommt **eine**
Warnung — nicht bei jeder Meldung, denn eine Zeile, die sich alle zehn Minuten
wiederholt, liest am Ende niemand mehr.

| Env | wofür |
|---|---|
| `AJNA_MEM_REPORT_S` | Takt in Sekunden (Vorgabe 600, `0` schaltet ab) |
| `AJNA_MEM_WARN_MB` | Marke; ohne Angabe 80 % der Heap-Grenze |
| `AJNA_HEAP_MB` | Heap-Budget je Agent (Vorgabe 96, `0` = keins) |
| `AJNA_HEAP_MB_<agent>` | einzeln übersteuern, Bindestrich → Unterstrich |

Auf einem kleinen Server ist das keine Kosmetik: `docs/deployment.md` rechnet
vor, warum auf 2 GB sechs Agents passen und nicht zehn.

<!-- navfuss -->
---

← [Server betreiben](Server-betreiben.md) · [Inhalt](Home.md#inhalt) · [Berechtigungen](Berechtigungen.md) →
<!-- /navfuss -->

## C-ITS: Straßenverkehr — und was man dabei entscheidet

`npm run cits` spiegelt, was Ampeln, Straßenbahnen, Busse und neuere Autos
unverschlüsselt in die Luft funken (ITS-G5). Die Daten kommen über
[opentrafficmap.org](https://opentrafficmap.org/), ein Gemeinschaftsprojekt mit
selbstgebauten Empfängern — ohne Schlüssel und ohne Anmeldung, über denselben
öffentlichen Kanal, den auch die Karte im Browser benutzt.

**Die Entscheidung, die du treffen musst:** Ein Teil der Punkte sind private
PKW. Kennzeichen liefert die Quelle nicht, aber eine Station plus Weg ist ein
Bewegungsprofil. Voreingestellt werden sie mitgespiegelt; mit einer Zeile in
`agents/.env.cits` bleiben nur Infrastruktur und öffentlicher Verkehr:

```ini
CITS_PRIVAT=off
```

Der Schalter wirkt sofort — bereits angelegte Fahrzeuge werden beim nächsten
Durchlauf entfernt, nicht bloss nicht mehr gepflegt.

| Regler | Vorgabe | wofür |
|---|---|---|
| `CITS_CENTER_LAT` / `CITS_CENTER_LON` | Neuwied | Mittelpunkt des Gebiets |
| `CITS_RADIUS_KM` | 30 | Umkreis; darüber hinaus wird nichts angelegt |
| `CITS_PRIVAT` | an | private Fahrzeuge mitspiegeln |
| `CITS_ARTEN` | alle | Komma-Liste, z. B. `traffic_light,tram,bus` |
| `CITS_MAX_AGE_S` | 60 | älter gilt als verschwunden. Gemessen: eine lebende Station meldet sich im Median alle 0,2 s, 99,9 % der Abstände liegen unter 60 s. Mit den früheren 900 s waren drei Viertel der gespiegelten Objekte verstummte Sender. |
| `CITS_SWEEP_S` | 20 | Aufräumtakt. Zusammen mit der Verfallszeit muss er unter den 150 s bleiben, die der Client vorausrechnet — sonst steht ein Geist noch da, nachdem die Extrapolation ihn abgesetzt hat. |
| `CITS_MAX` | 300 | Obergrenze, damit eine Kreuzung die Welt nicht flutet |
| `CITS_RENDER_RANGE_M` | 1500 | Sichtweite je Quelle — eine Ampel in 20 km ist Rauschen |

**Abdeckung ist örtlich sehr verschieden.** Es gibt Empfänger nur dort, wo
jemand einen aufgestellt hat; um Koblenz sind es heute einzelne Fahrzeuge und
keine Ampeln. Wer selbst empfangen will, findet im
[Wiki des Projekts](https://wiki.opentrafficmap.org/) einen ESP32-Bausatz — das
speist zugleich ins Netz ein und schaltet den vollen MQTT-Strom frei. Anonym
mitlesen geht dort nicht: Der Broker nimmt die Verbindung an und lehnt jedes
Abonnement ab.

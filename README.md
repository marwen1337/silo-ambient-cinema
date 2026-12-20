# Ambient Cinema für Silo

„Kinolicht“ wie bei YouTube für den Web-Player des [Silo Media Servers](https://siloserver.org): Die schwarzen Balken neben dem Bild bekommen die Farbe des Films. Alle paar Sekunden misst das Skript die Durchschnittsfarbe des Bildes und blendet einen weichen Verlauf darauf über. Der Verlauf geht von der Bildschirmmitte aus und endet erst außerhalb des Bildschirms, sodass jede Stelle des Rands Farbe hat.

![4:3-Inhalt auf einem 16:9-Bildschirm: Die Seiten leuchten in der Durchschnittsfarbe des Bildes](docs/preview-4-3.png)

- Leuchtet links und rechts (z. B. 4:3-Serien auf 16:9 oder 16:9 auf Ultrawide), auf Wunsch auch oben und unten.
- Erkennt auch Balken, die im Video selbst stecken, etwa eine 4:3-Serie, die als 16:9-Datei gespeichert ist.
- Sparsam: Pro Messung wird nur ein winziges Vorschaubild gelesen, den Farbwechsel übernimmt eine CSS-Überblendung.
- Taste **A** im Player schaltet das Kinolicht ein oder aus. Die Wahl merkt sich der Browser.
- Alles läuft im Browser. Das Plugin liefert nur das Skript und die Einstellungen aus. Es werden keine Bilddaten verschickt.

![Breitbild-Film mit Kinolicht oben und unten (Einstellung „All sides“)](docs/preview-21-9-all.png)

## Wie es funktioniert

Silo bietet Plugins keine Möglichkeit, eigenes JavaScript in die Weboberfläche zu laden. Silo-Plugins laufen auf dem Server, und Silo zeichnet nur Oberflächen für Plugin-Typen, die es kennt, z. B. den Anmeldebutton eines Login-Plugins. Das Plugin geht deshalb einen von zwei Wegen:

1. **Cinema-Seite (ohne weitere Einrichtung):** Das Plugin hängt den Eintrag **Cinema** in die Seitenleiste. Die Seite liegt auf Silos eigener Adresse, zeigt die komplette Silo-Oberfläche bildschirmfüllend in einem Frame und lädt dort das Kinolicht-Skript. Weil Seite und Silo vom selben Ursprung kommen, erlaubt Silos Content-Security-Policy das Skript.
2. **Reverse Proxy (nahtlos, optional):** Traefik oder Caddy fügt das Skript in jede Silo-Seite ein. Dann gibt es das Kinolicht auch unter Silos normaler Adresse. Siehe [unten](#optional-kinolicht-auf-silos-normaler-adresse).

Das Kinolicht gibt es nur in der Weboberfläche. Die nativen Apps (iOS, tvOS, Android) kann ein Plugin nicht verändern.

## Installation

Voraussetzung ist ein Silo-Server mit Plugin-Unterstützung (Plugin-API `v1`). Unterstützte Plattformen sind Linux (amd64, arm64), FreeBSD (amd64, arm64) und macOS (arm64).

### Variante A: Über das Plugin-Repository (empfohlen)

So bekommst du auch Updates automatisch angeboten.

1. Öffne in Silo **Administration → Plugins → Repository → Repository hinzufügen**.
2. Trage ein:
   - **Repository-URL:** `https://raw.githubusercontent.com/marwen1337/silo-ambient-cinema/main/repository.json`
   - **Name des Repositorys:** `Ambient Cinema`
   - **Authentifizierung:** Keine (öffentlich)
3. Optional: Mit **Verbindung testen** prüfst du, ob Silo die Datei lesen kann.
4. Wechsle zum Tab **Katalog**. Unter **Andere Quellen** findest du **Ambient Cinema**. Klicke auf **Installieren**.

### Variante B: Datei hochladen

1. Lade von der [neuesten Release-Seite](https://github.com/marwen1337/silo-ambient-cinema/releases/latest) die Datei für deinen Server herunter. Für Docker auf einem normalen PC oder NAS ist das meist `plugin-linux-amd64`, auf ARM-Geräten (Raspberry Pi, manche NAS) `plugin-linux-arm64`.
2. Vergleiche optional die SHA-256-Prüfsumme mit `checksums.txt` aus demselben Release.
3. Öffne **Administration → Plugins → Aus Datei installieren**, wähle die Datei und klicke auf **Hochladen**.

Per Upload installierte Plugins aktualisiert Silo nicht selbst. Für Updates lädst du die neue Datei genauso hoch.

## Einrichtung

Unter **Administration → Plugins → Ambient Cinema** findest du den Bereich **Appearance**. Die Einstellungen gelten für alle Nutzer. Sie greifen, sobald eine Player-Seite neu geladen wird.

| Einstellung | Standard | Bedeutung |
|---|---|---|
| Glow on by default | an | Ob das Kinolicht anfangs an ist. Jeder Nutzer kann es mit **A** umschalten. |
| Where to glow | Left and right | `Left and right` oder `All sides`, also auch oben und unten bei Breitbildfilmen. |
| Brightness (%) | 90 | Helligkeit der Farbe im Vergleich zum Durchschnitt des Bildes. 100 entspricht ihm. |
| Saturation (%) | 130 | Farbsättigung. 100 lässt die Durchschnittsfarbe, wie sie ist. Etwas mehr hilft, weil Durchschnitte zu Grau neigen. |
| Update every (seconds) | 3 | Wie oft die Farbe neu gemessen wird. |
| Fade (seconds) | 2 | Wie lange die Überblendung zur neuen Farbe dauert. |
| Detect black bars inside the video | an | Färbt auch Balken ein, die Teil der Videodatei sind, und lässt sie bei der Farbmessung weg. |
| Only in fullscreen | aus | Nur leuchten, wenn der Browser im Vollbild ist. |

## Benutzung

1. Klicke in der Seitenleiste unter den Apps auf **Cinema**. Silo öffnet sich wie gewohnt, nur mit Kinolicht.
2. Spiele etwas ab. In der Adresszeile steht jetzt etwas wie `https://silo.example.com/api/v2/plugin-content/plugins/7/cinema#/…`.
3. **Lege dir ein Lesezeichen auf diese Seite an.** Sie funktioniert auch später direkt, ohne Umweg über die Seitenleiste. Die aktuelle Silo-Seite steht hinter dem `#`, deshalb landest du nach dem Neuladen wieder am selben Ort.
4. Mit **A** schaltest du das Kinolicht im Player ein oder aus.

Gut zu wissen:

- **Anmeldung:** Anbieter für Single Sign-on (z. B. Pocket ID oder Authelia) lassen sich meist nicht in einem Frame anzeigen. Wenn du nicht angemeldet bist, wechselt die Cinema-Seite deshalb zur normalen Silo-Anmeldung. Danach öffnest du **Cinema** wieder über die Seitenleiste oder dein Lesezeichen.
- **Vollbild** funktioniert wie gewohnt über den Player-Button oder die Taste **F**.
- **Klickst du innerhalb der Cinema-Seite noch einmal auf „Cinema“**, bleibt es bei einer Ebene. Es entsteht kein Frame im Frame.

## Optional: Kinolicht auf Silos normaler Adresse

Wenn Silo hinter Traefik oder Caddy läuft, kann der Proxy das Skript in jede Silo-Seite einfügen. Dann brauchst du die Cinema-Seite nicht. Das Skript erkennt doppeltes Laden und läuft nur einmal.

**Installations-ID herausfinden:** Öffne einmal **Cinema** in der Seitenleiste. Die Zahl in der Adresse nach `/plugins/` ist die ID, im Beispiel oben die `7`. Das Skript liegt dann unter:

```
/api/v2/plugin-content/plugins/7/ambient.js
```

Die ID bleibt gleich, solange du das Plugin nicht deinstallierst und neu installierst.

**Wichtig:** Silo liefert die HTML-Seite bevorzugt mit Brotli komprimiert aus. Die gängigen Rewrite-Plugins können nur unkomprimierte oder gzip-Antworten verändern. Deshalb fragen die Beispiele bei Silo für die HTML-Seite nur gzip bzw. gar keine Kompression an.

### Traefik

Statische Konfiguration (Plugin [packruler/rewrite-body](https://plugins.traefik.io/plugins/6294728effc0cd18356a97c3/rewrite-body-with-compression-support) aus dem Traefik-Plugin-Katalog). Traefik lädt Plugins nur aus diesem Katalog; Forks, die dort nicht gelistet sind, schlagen beim Start mit „Unknown plugin“ fehl, und Traefik schaltet dann **alle** Plugins ab:

```yaml
experimental:
  plugins:
    rewrite-body:
      moduleName: github.com/packruler/rewrite-body
      version: v1.2.0
```

Dynamische Konfiguration (Dateiprovider, Traefik v3). Der zusätzliche Router greift nur bei Seitenaufrufen des Browsers, nicht bei API-Aufrufen, Bildern oder Videos. `entryPoints` und `tls` übernimmst du von deinem bestehenden Silo-Router:

```yaml
http:
  routers:
    silo-html:
      rule: Host(`silo.example.com`) && HeaderRegexp(`Accept`, `text/html`) && !PathPrefix(`/api/`)
      priority: 1000
      entryPoints: [websecure]
      tls: {}
      service: silo            # derselbe Service wie dein bestehender Silo-Router
      middlewares:
        - silo-ambient-inject
        - silo-ambient-gzip

  middlewares:
    silo-ambient-gzip:
      headers:
        customRequestHeaders:
          Accept-Encoding: gzip
    silo-ambient-inject:
      plugin:
        rewrite-body:
          lastModified: false
          rewrites:
            - regex: "</head>"
              replacement: '<script src="/api/v2/plugin-content/plugins/7/ambient.js" defer></script></head>'
          monitoring:
            types: [text/html]
            methods: [GET]
```

### Traefik mit Docker-Compose-Labels

Dasselbe wie oben, nur über Labels. Die Plugin-Deklaration gehört zur statischen Konfiguration und steht deshalb bei Traefik selbst. Hast du eine `traefik.yml`, trag dort den `experimental`-Block von oben ein. Sonst hängst du an den Traefik-Container diese zwei Startparameter an:

```yaml
services:
  traefik:
    image: traefik:v3
    command:
      # … deine bisherigen Parameter …
      - --experimental.plugins.rewrite-body.modulename=github.com/packruler/rewrite-body
      - --experimental.plugins.rewrite-body.version=v1.2.0
```

Traefik lädt das Plugin beim Start von GitHub herunter, braucht dafür also einmal Internetzugang. Nach dem Ändern startest du Traefik neu: `docker compose up -d traefik`.

Am Silo-Container stehen dann zwei Router: dein bisheriger für alles und ein zusätzlicher mit höherer Priorität nur für Seitenaufrufe. Weil es zwei Router sind, braucht Traefik einen benannten Service, damit beide denselben Container ansprechen. Ersetze `silo.example.com`, `websecure`, `letsencrypt` und die ID `7` durch deine Werte:

```yaml
services:
  silo:
    image: ghcr.io/silo-server/silo-server:latest
    # … deine bisherige Konfiguration …
    labels:
      - traefik.enable=true

      # Gemeinsamer Service: Silo lauscht im Container auf 8080.
      - traefik.http.services.silo.loadbalancer.server.port=8080

      # Bisheriger Router für alles
      - traefik.http.routers.silo.rule=Host(`silo.example.com`)
      - traefik.http.routers.silo.entrypoints=websecure
      - traefik.http.routers.silo.tls.certresolver=letsencrypt
      - traefik.http.routers.silo.service=silo

      # Zusätzlicher Router nur für Seitenaufrufe des Browsers
      - traefik.http.routers.silo-html.rule=Host(`silo.example.com`) && HeaderRegexp(`Accept`, `text/html`) && !PathPrefix(`/api/`)
      - traefik.http.routers.silo-html.priority=1000
      - traefik.http.routers.silo-html.entrypoints=websecure
      - traefik.http.routers.silo-html.tls.certresolver=letsencrypt
      - traefik.http.routers.silo-html.service=silo
      - traefik.http.routers.silo-html.middlewares=silo-ambient-inject,silo-ambient-gzip

      # Silo die HTML-Seite gzip- statt Brotli-komprimiert schicken lassen
      - traefik.http.middlewares.silo-ambient-gzip.headers.customrequestheaders.Accept-Encoding=gzip

      # Das Skript vor </head> einfügen
      - traefik.http.middlewares.silo-ambient-inject.plugin.rewrite-body.lastModified=false
      - traefik.http.middlewares.silo-ambient-inject.plugin.rewrite-body.rewrites[0].regex=</head>
      - 'traefik.http.middlewares.silo-ambient-inject.plugin.rewrite-body.rewrites[0].replacement=<script src="/api/v2/plugin-content/plugins/7/ambient.js" defer></script></head>'
      - traefik.http.middlewares.silo-ambient-inject.plugin.rewrite-body.monitoring.types[0]=text/html
      - traefik.http.middlewares.silo-ambient-inject.plugin.rewrite-body.monitoring.methods[0]=GET
```

Hinweise:

- **Anführungszeichen:** Die Zeile mit `replacement=` muss in einfachen Anführungszeichen stehen, weil der Wert doppelte Anführungszeichen enthält.
- **Zertifikate:** Nutzt dein bestehender Router `tls=true` mit einem Wildcard-Zertifikat statt `certresolver`, übernimm das genauso für `silo-html`.
- **Netzwerk:** Hängen Silo und Traefik in mehreren Docker-Netzen, brauchst du wie bisher `traefik.docker.network=<dein-netz>`.
- **Labels übernehmen:** Neue Labels greifen erst, wenn der Silo-Container neu erstellt wird: `docker compose up -d silo`.
- **Wenn es nicht klappt**, zeigt das Traefik-Dashboard, ob der Router `silo-html` und beide Middlewares ohne Fehler geladen sind. Ein Tippfehler im Plugin-Namen oder ein nicht geladenes Plugin erscheint dort als Fehler an der Middleware.

### Caddy

Caddy braucht dafür das Modul [replace-response](https://github.com/caddyserver/replace-response). Das baust du z. B. mit `xcaddy build --with github.com/caddyserver/replace-response` ein.

```caddyfile
{
	order replace after encode
}

silo.example.com {
	encode zstd gzip

	@page {
		header Accept *text/html*
		not path /api/*
	}
	replace @page {
		"</head>" "<script src=\"/api/v2/plugin-content/plugins/7/ambient.js\" defer></script></head>"
	}

	reverse_proxy silo:8090 {
		# Unkomprimiert von Silo holen, damit replace den Text sieht.
		# encode komprimiert die Antwort danach wieder für den Browser.
		header_up -Accept-Encoding
	}
}
```

### Prüfen

Öffne Silo unter seiner normalen Adresse und schau im Seitenquelltext (`Strg+U`) nach dem `<script src=".../ambient.js">` vor `</head>`. In der Browser-Konsole liefert `window.__siloAmbientCinema` die geladene Version und die Einstellungen.

## Fehlersuche

- **Kein Eintrag „Cinema“ in der Seitenleiste:** Prüfe, ob das Plugin unter **Administration → Plugins → Installiert** aktiviert ist, und lade die Seite neu.
- **Keine Farbe am Rand:** Das Kinolicht leuchtet nur, wenn neben dem Bild wirklich Platz ist. Ein 16:9-Film auf einem 16:9-Bildschirm füllt alles aus. Bei Breitbildfilmen (21:9) liegen die Balken oben und unten, die leuchten nur mit **Where to glow → All sides**. Prüfe auch, ob du das Kinolicht mit **A** ausgeschaltet hast.
- **Diagnose:** Öffne die Entwicklertools des Browsers (`F12`) und wechsle zur Konsole. Auf der Cinema-Seite tippst du `ambientDebug()`, auf Silos normaler Adresse (mit Reverse Proxy) `__siloAmbientCinema.diagnose()`. Unter `status` steht, warum nichts gezeichnet wird, darunter, welchen Player und welche Bildquelle das Skript gefunden hat. Die Zeile `[Ambient Cinema] … loaded` in der Konsole zeigt, dass das Skript geladen wurde.
- **Das Plugin startet nicht:** Unter **Administration → Plugins → Ambient Cinema** zeigt Silo den Status und Fehler an.

## Entwicklung

```sh
make test       # Go-Tests und Syntaxprüfung der Browser-Skripte
make build      # ./plugin für die aktuelle Plattform
make build-all  # alle Release-Binaries plus checksums.txt in dist/
make manifest   # Manifest so ausgeben, wie Silo es liest
```

| Pfad | Inhalt |
|---|---|
| `web/ambient.js` | Das Kinolicht im Browser. Erkennt den Player und die Balken, misst die Farbe und legt den Verlauf um das Bild. |
| `web/cinema.html`, `web/cinema.js` | Die Cinema-Seite mit Silo im Frame. |
| `routes.go`, `config.go` | Die HTTP-Routen des Plugins und die Einstellungen. |
| `manifest.json` | Plugin-Manifest mit Routen, Einstellungsformular und Beschreibung. |
| `cmd/repository-json` | Erzeugt `repository.json` für ein Release. |

Das Skript hängt an Silos Player-Markup: Es sucht einen `.player-container.hud` mit einem direkten `<video>`-Kind. Ändert Silo diese Struktur, bleibt der Rand einfach schwarz. Am Player selbst geht dabei nichts kaputt.

### Release

Tags von Hand sind nicht nötig:

1. Erhöhe `version` in `manifest.json` auf `main`, z. B. direkt im GitHub-Webeditor.
2. Der Workflow **Release** erkennt die neue Version. Er testet und baut die Binaries für alle Plattformen und legt Tag und GitHub-Release `v<version>` an. Danach aktualisiert er `repository.json` auf `main`. Silo bietet das Update dann von selbst an.
3. Schlägt ein Lauf fehl, startest du ihn unter **Actions → Release → Run workflow** neu. Ein Release, das es schon gibt, wird nicht doppelt gebaut.

Prereleases (`0.2.0-rc.1`) werden gebaut, landen aber nicht in `repository.json`. Die Version `0.0.0` gilt als Entwicklungsstand und wird nie veröffentlicht.

Die Releases sind nicht mit Sigstore signiert. Silo führt das Plugin deshalb als unsigniert. Für Plugins außerhalb von Silos eigenem Katalog ist das der Normalfall.

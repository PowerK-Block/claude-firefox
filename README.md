# Firefox-Konnektor für Claude (inoffiziell)

Claude bedient damit dein echtes Firefox samt deinen Anmeldungen, ähnlich wie „Claude in Chrome“. Kein Produkt von Anthropic oder Mozilla.

```
Claude ── stdio ──> mcp-server.js ── lokaler Socket ──> bridge.js ── Native Messaging ──> Erweiterung ──> Tab
```

Es gibt keinen offenen Netzwerkport. Der Socket ist nur für dein Benutzerkonto gedacht und verlangt ein Token, das bei jedem Firefox-Start neu entsteht.

## Einrichten

Voraussetzungen: Firefox ab 140, Node.js ab 18. Claude Code oder Claude Desktop läuft auf demselben Computer.

1. Ordner an einen festen Ort legen, darin `node install.js` ausführen.
2. In Firefox `about:debugging#/runtime/this-firefox` öffnen, „Temporäres Add-on laden“ wählen und `extension/manifest.json` öffnen.
3. Den Befehl `claude mcp add …` ausführen, den der Installer ausgibt, und Claude Code neu starten.

Im Symbol der Erweiterung steht dann „Verbunden“. Zum Ausprobieren: „Öffne example.org in Firefox und fasse die Seite zusammen.“

### Dauerhaft installieren

Ein temporäres Add-on verschwindet beim Beenden von Firefox. Normales Firefox installiert nur signierte Erweiterungen dauerhaft. Zwei Wege:

- **Signieren lassen:** Kostenloses Konto auf addons.mozilla.org, dort API-Schlüssel erzeugen, dann
  `npx web-ext sign --source-dir extension --channel unlisted --api-key … --api-secret …`. Die Erweiterung wird dabei zu Mozilla hochgeladen, aber nicht öffentlich gelistet.
- **Firefox Developer Edition oder ESR:** in `about:config` `xpinstall.signatures.required` auf `false` setzen und das Paket aus `npm run build` installieren.

## Kontrolle

- Claude sieht nur Tabs, die es selbst geöffnet hat oder die du im Symbolmenü freigibst. Seine Tabs liegen in einem eigenen Fenster.
- Jede neue Website fragt um Erlaubnis: bis Firefox schließt, immer oder ablehnen. Freigaben lassen sich im Menü entfernen.
- „Claude pausieren“ sperrt sofort alle neuen Aufrufe.
- Passwortfelder werden weder ausgelesen noch über die Eingabewerkzeuge ausgefüllt. `confirm()`-Dialoge werden standardmäßig abgelehnt und gemeldet.
- **Restrisiko:** Webseiten können versuchen, Claude mit versteckten Anweisungen zu lenken. Das Werkzeug `javascript` kann auf einer erlaubten Seite alles, was die Seite selbst kann, also auch Passwortfelder lesen. Gib Bank, E-Mail und Ähnliches nur bewusst frei. Eine erlaubte Website schließt ihre eingebetteten iframes ein.

## Werkzeuge

`tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `computer` (Screenshot, Zoom, Maus, Tastatur, Scrollen), `read_page`, `find`, `form_input`, `get_page_text`, `javascript`, `read_console_messages`, `read_network_requests`, `resize_window`

## Unterschiede zu Chrome

- Firefox bietet Erweiterungen keine echten Eingabeereignisse. Klicks und Tasten sind simuliert (`isTrusted: false`); einzelne Seiten ignorieren sie. CSS-`:hover` wird nicht ausgelöst.
- `find` sucht nach Stichwörtern, nicht nach Bedeutung.
- Nicht enthalten: Datei-Uploads, GIF-Aufnahmen, Zwischenablage.
- Firefox-eigene Seiten (`about:`), lokale Dateien und addons.mozilla.org sind gesperrt.
- Es kann immer nur ein Firefox-Profil gleichzeitig verbunden sein.

## Entwickeln

`npm run lint` prüft mit Mozillas Werkzeug. `npm test` startet den kompletten Durchlauf (braucht `geckodriver`, Firefox und `zip`; Pfade über `GECKODRIVER` und `FIREFOX`). Entfernen: `node install.js --uninstall`.

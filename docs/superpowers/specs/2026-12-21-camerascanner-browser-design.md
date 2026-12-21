# Ontwerp: scannen via de camera in de browser

Datum: 2026-12-21. Status: ter goedkeuring.

## Waarom

Tot nu toe werkt med-expiry-guard alleen in de terminal. Met een webpagina kun je een doos scannen met de camera van je telefoon, zoals dat in een praktijk echt zou gaan. Voor het portfolio is het de demo: een werkgever opent de link, scant (of kiest) een doos en ziet direct wat er gebeurt.

## Doelen

- Een webpagina op `voorraad.curavix.nl`, gehost op Netlify, die op telefoon en computer werkt.
- De DataMatrix-code scannen met de camera, ook op iPhone en Windows.
- Alle handelingen uit de vorige stap vanuit de pagina: inboeken, stuks uitnemen, verplaatsen, losse stuks verplaatsen, afboeken, en het overzicht per ruimte met wat binnenkort verloopt.
- De voorraad blijft in de browser van het apparaat. Er gaat niets naar een server.
- De voorraad exporteren als bestand en weer importeren. Dat bestand opent ook met het terminalcommando.
- Een werkgever zonder medicijndoos bij de hand kan de demo toch proberen.

## Bewust niet in deze stap

- Een server, accounts of delen tussen apparaten.
- Offline werken (de pagina mag internet nodig hebben om te laden).
- Meldingen.
- Een losse app in een appstore.
- Een Engelse versie van de pagina.

## Wat het nooit mag worden

- Iets dat voorraadgegevens naar een server stuurt, ook geen analytics of trackers.
- Een tweede versie van de regels: de pagina gebruikt dezelfde Python-code als de terminal.
- Een pagina die zich voordoet als echt praktijksysteem: het is duidelijk een demo.

## Aanpakken die we overwogen

1. **Dezelfde Python-code in de browser met Pyodide** (gekozen). Eén set regels, al getest; het databasebestand is hetzelfde als in de terminal. Nadeel: de eerste keer ongeveer 10 MB laden.
2. **Alles opnieuw in JavaScript.** Licht en snel, maar de regels bestaan dan twee keer met twee sets tests, en ze lopen uit elkaar.
3. **Gedeeld via een server** (Netlify Functions + database + inloggen). Eerst gekozen, daarna teruggedraaid: dan staat praktijkvoorraad op een server, wat botst met "geen gegevens van een werkgever", en het vraagt een tweede versie van de regels in TypeScript.

Luka koos aanpak 1.

## Hoe het werkt

### Wat je ziet

Een pagina in het Nederlands, in de huisstijl en "wij"-vorm van Curavix, met bovenaan duidelijk "Demo · je gegevens blijven op dit apparaat".

```
┌──────────────────────────────────┐
│ Curavix · Voorraadscanner (demo) │
│ [ Scannen ]  [ Voorraad ]        │
├──────────────────────────────────┤
│   ┌──────── camerabeeld ───────┐ │
│   │                            │ │
│   └────────────────────────────┘ │
│   Code overtypen: [__________] ▶ │
├──────────────────────────────────┤
│ Adrenaline 1 mg/ml               │
│ Vervalt 28-02-2027 · nog 69 dgn  │
│ Batch LOT7 · in spoedkast · 8/10 │
│ [Ampullen eruit] [Verplaats]     │
│ [Afboeken]                       │
└──────────────────────────────────┘
```

- **Tabblad Scannen:** camerabeeld met een knop om de camera te starten, en een veld om de code over te typen (de leesbare vorm onder de code werkt). Na een scan verschijnt een kaart met de doos:
  - nog niet ingeboekt: ruimte kiezen en "Inboeken". Onbekend product: eerst naam en stuks per doos.
  - wel ingeboekt: de gegevens plus knoppen "Stuks eruit", "Verplaatsen" en "Afboeken" (gebruikt of weggegooid).
  - al afgeboekt of leeg: dat staat erbij, zonder knoppen.
- **Tabblad Voorraad:** bovenaan "Verloopt binnen 42 dagen" (rood als het al verlopen is), daaronder alles per ruimte, gesorteerd op vervaldatum. Bij losse stuks staan knoppen om ze te verplaatsen of af te boeken. Een knop om een ruimte toe te voegen.
- **Onderaan:** "Exporteren" (download `voorraad.db`), "Importeren" (vervangt de voorraad na bevestiging), "Voorbeeldvoorraad laden" (alleen als de voorraad leeg is) en links naar curavix.nl en de GitHub-repo.
- **Voorbeeldcodes:** onder het overtypveld een paar verzonnen codes om aan te klikken, zodat je zonder doos kunt proberen.

### Hoe het onder de motorkap werkt

- **Python in de browser:** de pagina laadt Pyodide van een CDN, plus het SQLite-pakket van Pyodide. De bestanden `gs1.py` en `inventory.py` komen bij het publiceren mee met de pagina (Netlify kopieert ze uit `src/`, dus er is maar één bron).
- **Een kleine brug:** een nieuwe Python-module die de pagina aanroept. Hij doet niets nieuws aan regels, maar zet de antwoorden van `Inventory` om in eenvoudige gegevens voor de pagina en vertaalt foutmeldingen naar het Nederlands. Die module heeft eigen tests in pytest.
- **Bewaren:** de database staat als bestand in het geheugen van Pyodide. Na elke handeling slaat de pagina dat bestand op in de opslag van de browser (IndexedDB); bij het openen wordt het teruggezet. De pagina vraagt de browser om de opslag blijvend te bewaren.
- **Camera:** een leesbibliotheek voor DataMatrix die op alle browsers werkt (zxing-wasm). Waar de browser zelf codes kan lezen, mag die gebruikt worden.
- **Toevoegen aan beginscherm:** de pagina krijgt een manifest en icoon, zodat je hem als app op je telefoon kunt zetten. Dan wist Safari de gegevens niet na 7 dagen.
- **Netlify:** een nieuwe Netlify-site gekoppeld aan de GitHub-repo; pushen naar `main` publiceert automatisch. Beveiligingsheaders laten alleen de eigen bestanden, de CDN voor Pyodide en de leesbibliotheek, en de camera toe.
- **Subdomein:** `voorraad.curavix.nl` met een CNAME-regel bij TransIP naar de nieuwe Netlify-site. Die regel voegt Luka zelf toe (of ik, als Luka dat vraagt en meekijkt).

## Aan de bouwer overgelaten

- Hoe de pagina precies is opgebouwd (gewone HTML, CSS en JavaScript zonder bouwstap, zoals de Curavix-site).
- Welke Pyodide- en zxing-wasm-versie (vastgepind).
- De vormgeving binnen de Curavix-huisstijl.
- Welke verzonnen producten in de voorbeeldvoorraad zitten.

## Klaar als

- De brugmodule heeft tests die slagen, net als alle bestaande tests.
- Op de lokale testserver werkt de pagina met overtypen en voorbeeldcodes: inboeken, uitnemen, verplaatsen, afboeken, overzicht, export, import, en de voorraad blijft na herladen.
- De pagina staat live op Netlify; scannen met de camera is op een telefoon getest (door Luka, want ik kan geen camera bedienen).
- `voorraad.curavix.nl` wijst naar de pagina, met HTTPS.
- De README-status "Scannen via de camera in de browser" staat aangevinkt, met de link.

# Ontwerp: voorraad per locatie

Datum: 2026-12-21. Status: ter goedkeuring.

## Waarom

De parser leest al uit wat er op een doos staat. Deze stap legt vast wáár die doos ligt en wanneer hij verloopt, zodat een praktijk per ruimte (dokterstas, spoedkast, koelkast) kan zien wat er binnenkort over datum gaat. Het is ook de basis voor de meldingen in een latere stap. Voor het portfolio laat het zien dat de scan iets oplevert in het echte werk van een huisartsenpraktijk.

## Doelen

- Een gescande doos inboeken in een ruimte.
- Een doos verplaatsen naar een andere ruimte.
- Losse ampullen (of andere losse stuks) uit een gescande doos halen en in een ruimte leggen. Ze erven de vervaldatum en het batchnummer van de doos.
- Dozen en losse stuks afboeken als "gebruikt" of "weggegooid".
- Per ruimte zien wat er ligt, gesorteerd op vervaldatum.
- Een lijst van alles wat binnen X dagen verloopt (standaard 42), inclusief wat al verlopen is.
- Een geschiedenis van wat er met elke doos is gebeurd en wanneer.

## Bewust niet in deze stap

- Een scherm of webpagina (komt bij "scannen via de camera").
- Meldingen per mail of Teams.
- Medicijnnamen automatisch opzoeken (de G-Standaard is betaald en hoort bij een werkgever).
- Houdbaarheid na openen (bijvoorbeeld insuline).
- Losse stuks invoeren zonder doos, en dozen zonder serienummer of vervaldatum.
- Gebruikers, inloggen, meerdere praktijken.
- Ruimtes verwijderen of hernoemen.

## Wat het nooit mag worden

- Iets met echte patiënt- of werkgeversgegevens. Alle voorbeelddata is verzonnen.
- Iets waarbij je een vervaldatum met de hand moet typen.
- Iets dat extra pakketten nodig heeft om te draaien.

## Aanpakken die we overwogen

1. **Losse stuks komen uit een gescande doos** (gekozen). Je scant de doos waar je uit pakt; de losse stuks krijgen de datum en batch van die doos, de doos telt verder met wat over is. Geen handmatige datums, batch blijft traceerbaar (terugroepacties). Nadeel: de doos moet ingeboekt zijn.
2. **Losse stuks apart invoeren** met zelf getypte datum. Werkt zonder doos, maar foutgevoelig en de batch raakt zoek.
3. **Alleen aantallen per product, batch en ruimte.** Simpelst, maar het serienummer wordt niet gebruikt en een doos kan dubbel worden ingeboekt.

Luka koos aanpak 1.

## Hoe het werkt

### Gegevens

Eén SQLite-bestand (standaard in Python). Wat erin staat:

- **Ruimtes**: een naam per ruimte. Een nieuwe database begint met `dokterstas`, `spoedkast` en `koelkast`; je kunt er zelf bij maken.
- **Producten**: per productnummer (GTIN) een naam en het aantal stuks per doos. Die typ je één keer, de eerste keer dat het product langskomt.
- **Dozen**: één rij per fysieke doos, herkend aan productnummer + serienummer (samen uniek). Bewaart batch, vervaldatum, ruimte, hoeveel stuks er nog in zitten en de status (op voorraad, leeg, gebruikt, weggegooid).
- **Losse stuks**: een aantal stuks uit één bepaalde doos dat in één ruimte ligt. Uit dezelfde doos naar dezelfde ruimte telt op bij dezelfde rij.
- **Geschiedenis**: elke handeling met tijdstip, wat, welke doos, welke ruimte, hoeveel stuks.

### Handelingen

| Handeling | Wat er gebeurt |
|---|---|
| Inboeken | Scan + ruimte. Onbekend product: eerst naam en stuks per doos opgeven. Code zonder serienummer of vervaldatum wordt geweigerd. Zelfde doos nog een keer: geweigerd. |
| Verplaatsen | Scan + nieuwe ruimte. Ook een geopende doos mag; de rest gaat mee. |
| Stuks uitnemen | Scan + aantal + ruimte. De doos telt af; meer uitnemen dan erin zit wordt geweigerd. Op nul: doos krijgt status "leeg" en verdwijnt uit het overzicht. |
| Losse stuks verplaatsen | Kies een rij losse stuks (ze hebben geen code) + aantal + nieuwe ruimte. |
| Doos afboeken | Scan + reden (gebruikt of weggegooid). Wat er nog in zat gaat mee. |
| Losse stuks afboeken | Kies een rij + aantal + reden. |
| Overzicht | Per ruimte of alles, gesorteerd op vervaldatum, met dagen tot verlopen. Dozen en losse stuks door elkaar. |
| Verloopt binnenkort | Alles wat binnen X dagen verloopt (standaard 42), ook al verlopen spullen. |

Afgeboekte dozen blijven in de database staan (met hun geschiedenis), maar komen niet meer in de overzichten.

### Bediening

- Vanuit Python: een `Inventory`-object dat naar een databasebestand wijst, met een functie per handeling.
- Vanuit de terminal: een commando `med-expiry-guard` met subcommando's per handeling. De terminal accepteert ook de leesbare vorm onder de code (`(01)...(17)...(10)...(21)...`), want het onzichtbare scheidingsteken is lastig te typen.
- "Vandaag" kan in de functies worden meegegeven, zodat de tests niet van de echte datum afhangen.

## Aan de bouwer overgelaten

- Precieze namen van functies, tabellen en subcommando's.
- Waar het databasebestand standaard staat (voorstel: `voorraad.db` in de huidige map, aan te passen met een optie).
- Hoe de terminal-uitvoer eruitziet, zolang hij leesbaar is.
- Of de geschiedenis een eigen terminalcommando krijgt; in Python moet hij in elk geval op te vragen zijn.

## Klaar als

- Alle handelingen hierboven werken vanuit Python en de terminal.
- Er zijn tests voor elke handeling en elke weigering, met verzonnen data.
- De README-status "Voorraad per locatie opslaan" staat aangevinkt, met een kort voorbeeld.

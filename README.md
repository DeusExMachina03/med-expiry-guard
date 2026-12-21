# med-expiry-guard

Scan de code op een medicijndoos en krijg op tijd een seintje voordat de praktijkvoorraad verloopt.

[![Tests](https://github.com/DeusExMachina03/med-expiry-guard/actions/workflows/tests.yml/badge.svg)](https://github.com/DeusExMachina03/med-expiry-guard/actions/workflows/tests.yml)

**Demo:** [curavix-voorraad.netlify.app](https://curavix-voorraad.netlify.app). Werkt op telefoon en computer, met verzonnen voorbeelddata.

![Het overzicht van de voorraadscanner: ruimtes links, verlopen en bijna verlopen medicijnen in het midden, de scanner rechts](docs/screenshot.png)

## Het probleem

In een huisartsenpraktijk liggen medicijnen op meerdere plekken: de dokterstas, de spoedkast, de koelkast. Wat over datum is, wordt meestal met de hand bijgehouden, op papier of in een Excellijst. Dat kost tijd, en er raakt regelmatig iets over datum zonder dat iemand het merkt. Bij spoedmedicatie zoals ampullen is dat precies het moment waarop je het nodig hebt.

## Het idee

Sinds 2019 staat op elke doos met receptgeneesmiddelen in de EU een verplichte 2D-code (GS1 DataMatrix). In die code zitten de productcode, het batchnummer, het serienummer en de vervaldatum. Die gegevens hoeft dus niemand meer over te typen.

med-expiry-guard:

1. leest die code uit met een scanner of de camera van een telefoon
2. slaat per locatie op wat er ligt en wanneer het verloopt
3. stuurt een melding een paar weken voordat iets over datum gaat

## Status

Dit project wordt stap voor stap gebouwd.

- [x] GS1 DataMatrix-tekst uitlezen: productcode (GTIN, met controle van het controlecijfer), vervaldatum, batch- en serienummer
- [x] Voorraad per locatie opslaan: dozen en losse ampullen, verplaatsen, afboeken, overzicht en "verloopt binnenkort"
- [x] Scannen via de camera in de browser: Python draait in de browser, de voorraad blijft op het apparaat ([demo](https://curavix-voorraad.netlify.app))
- [x] Scannen vóór gebruik: de arts scant de doos, kiest waar het stuk vandaan komt en boekt het in één tik af; een verlopen doos wordt geweigerd
- [ ] Meldingen vóór de vervaldatum (mail of Teams)
- [ ] Vervaldatum van een foto lezen als er geen code op de verpakking staat

## Zo werkt de parser

```python
from med_expiry_guard import parse

result = parse("]d2010950600013435217271231" "10ABC123\x1d21XYZ987")
result.gtin                # '09506000134352'
result.expiry              # datetime.date(2027, 12, 31)
result.batch               # 'ABC123'
result.days_until_expiry() # aantal dagen tot de vervaldatum
```

Ook de leesbare vorm die onder de code staat werkt: `(01)09506000134352(17)271231(10)ABC123`.

Een paar details die de parser goed afhandelt:

- velden met een vaste lengte (productcode, datum) en velden met een wisselende lengte (batch, serienummer) die eindigen op een onzichtbaar scheidingsteken
- de voorvoegsels die sommige scanners toevoegen, zoals `]d2`
- dag `00` in een vervaldatum, wat volgens GS1 de laatste dag van die maand betekent
- nationale vergoedingsnummers (AI 710 tot en met 714)

## Zo werkt de voorraad

Elke gescande doos wordt opgeslagen in een klein SQLite-bestand, met de ruimte waar hij ligt (standaard `dokterstas`, `spoedkast` en `koelkast`). Een doos wordt herkend aan productcode plus serienummer, dus dezelfde doos kan niet twee keer worden ingeboekt.

Losse ampullen haal je uit een gescande doos. Ze krijgen automatisch de vervaldatum en het batchnummer van die doos, en de doos telt af. Zo hoeft niemand een datum over te typen en weet je bij een terugroepactie altijd uit welke batch een ampul komt.

```bash
# eerste keer: naam en aantal per doos opgeven
med-expiry-guard check-in "(01)08712345000011(17)270200(10)LOT7(21)SN0001" spoedkast \
    --name "Adrenaline 1 mg/ml" --units-per-pack 10

# 2 ampullen uit die doos naar de dokterstas
med-expiry-guard take "(01)08712345000011(17)270200(10)LOT7(21)SN0001" 2 dokterstas

med-expiry-guard list             # alles, eerst wat het snelst verloopt
med-expiry-guard expiring         # wat binnen 42 dagen verloopt (of al verlopen is)
med-expiry-guard check-out "(01)08712345000011(17)270200(10)LOT7(21)SN0001" --reason used
```

```
        69d left  2027-02-28  Adrenaline 1 mg/ml  8/10  batch LOT7  serial SN0001  spoedkast  pack #1
        69d left  2027-02-28  Adrenaline 1 mg/ml  2 loose  batch LOT7  serial SN0001  dokterstas  loose #1
```

Verder zijn er `move` (doos verplaatsen), `move-loose` en `check-out-loose` (losse ampullen verplaatsen of afboeken), `history` (alles wat er met een doos gebeurd is), `locations` en `add-location`. Elke handeling wordt in één keer opgeslagen of helemaal niet: als iets wordt geweigerd, verandert er niets. De productcodes hierboven zijn verzonnen.

Vanuit Python werkt hetzelfde met `Inventory`:

```python
from med_expiry_guard import Inventory

with Inventory("voorraad.db") as inv:
    for line in inv.expiring(within_days=42):
        print(line.name, line.location, line.expiry, line.days_until_expiry())
```

## Scannen in de browser

Demo: **[curavix-voorraad.netlify.app](https://curavix-voorraad.netlify.app)**.

Open de pagina op je telefoon, scan de code op een doos met de camera en boek hem in, haal ampullen eruit, verplaats of boek af. Het overzicht toont hoeveel er verlopen is en binnen 42 dagen verloopt, een lijst "Aandacht nodig" en de hele voorraad, te filteren per ruimte en te doorzoeken. Klik op een medicijn in de tabel om het meteen te gebruiken of in de scanner te openen. Geen doos bij de hand? Open in de scanner "Code overtypen of voorbeeld proberen" en klik een van de verzonnen voorbeeldcodes aan. Exporteren, importeren en de voorbeeldvoorraad laden zitten in het menu onder de praktijknaam rechtsboven.

**Scannen vóór gebruik.** Zet de scanner op *Gebruiken* en scan de doos vlak voordat je het middel geeft. De pagina laat in kleur zien of het nog goed is (groen, oranje als het binnen 42 dagen verloopt, rood als het verlopen is) en waar stuks van die doos liggen: in de doos zelf of los in bijvoorbeeld de dokterstas. Kies de plek, het aantal en tik op *Gebruikt*; de voorraad telt meteen af en de geschiedenis bewaart wanneer en waar. Een verlopen doos kan niet als gebruikt worden afgeboekt, alleen weggegooid. Die regel zit in de Python-code zelf, dus hij geldt ook in de terminal (`med-expiry-guard use CODE`).

Hoe het werkt:

- De pagina draait **dezelfde Python-code** als de terminal, in de browser, met [Pyodide](https://pyodide.org). De regels bestaan dus maar één keer en zijn al getest.
- De code op de doos wordt gelezen met [zxing-wasm](https://github.com/Sec-ant/zxing-wasm), ook op iPhone en Windows.
- De voorraad staat **alleen op je eigen apparaat**, in de opslag van de browser. Er gaat niets naar een server, en een strenge Content-Security-Policy staat alleen scripts toe van de site zelf en van de CDN waar Pyodide en de codelezer vandaan komen. Met Exporteren download je het databasebestand; dat opent ook met het terminalcommando (`med-expiry-guard --db voorraad-....db list`).
- Tip voor iPhone: zet de pagina op je beginscherm, anders wist Safari de gegevens na 7 dagen zonder bezoek.

Lokaal testen: `python tools/serve.py` en open http://127.0.0.1:8137. Netlify publiceert automatisch bij elke push naar `main`.

## Zelf draaien

```bash
pip install -e ".[dev]"
pytest
```

De tests draaien ook automatisch op GitHub bij elke push, op Python 3.10 tot en met 3.13.

## Privacy

De codes op medicijnverpakkingen bevatten geen patiëntgegevens. Het project werkt alleen met voorraadgegevens van de praktijk. Alle voorbeelddata in deze repo is verzonnen.

## Auteur

Luka Knezevic, MSc-student Medical Informatics (UvA)

## Licentie

[MIT](LICENSE)

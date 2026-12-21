# med-expiry-guard

Scan de code op een medicijndoos en krijg op tijd een seintje voordat de praktijkvoorraad verloopt.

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
- [ ] Voorraad per locatie opslaan
- [ ] Scannen via de camera in de browser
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

## Zelf draaien

```bash
pip install -e ".[dev]"
pytest
```

## Privacy

De codes op medicijnverpakkingen bevatten geen patiëntgegevens. Het project werkt alleen met voorraadgegevens van de praktijk. Alle voorbeelddata in deze repo is verzonnen.

## Auteur

Luka Knezevic, MSc-student Medical Informatics (UvA)

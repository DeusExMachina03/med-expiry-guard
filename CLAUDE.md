# med-expiry-guard

Portfolioproject van Luka Knezevic. Het leest de GS1 DataMatrix-code op medicijnverpakkingen uit en waarschuwt voordat de praktijkvoorraad (huisartsenpraktijk: dokterstas, spoedkast, koelkast) over datum gaat. Doel: werkgevers laten zien dat Luka automatisering, AI en zorgprocessen combineert.

## Werkafspraken

- Luka is de enige contributor. Commits staan op zijn naam en zijn GitHub-noreply-adres. Zet nooit een `Co-Authored-By`-regel of een andere verwijzing naar Claude in commits of pull requests.
- Luka geeft de ideeën en de richting, Claude bouwt mee. Leg bij elke stap in gewone, alledaagse taal uit wat de code doet, zodat Luka het in een sollicitatiegesprek zelf kan uitleggen.
- Communicatie met Luka in het Nederlands. Code, commentaar en commitberichten in het Engels. De README is Nederlands.
- Bouw iteratief: kleine, werkende stappen, elk met tests. Werk de checklist onder "Status" in de README bij als een stap af is.
- Gebruik geen echte patiëntgegevens of gegevens van een werkgever. Alle voorbeelddata is verzonnen.

## Techniek

- Python 3.10 of hoger, code in `src/med_expiry_guard/`, tests in `tests/`.
- Tests draaien: `pip install -e ".[dev]"` en daarna `pytest`.
- `gs1.py` leest de tekst uit een DataMatrix-code: GTIN (met controle van het controlecijfer), vervaldatum (YYMMDD, dag 00 is de laatste dag van de maand), batch- en serienummer.

## Volgende stappen

1. Voorraad per locatie opslaan (kleine database, bijvoorbeeld SQLite).
2. Scannen met de camera in de browser.
3. Meldingen voor de vervaldatum (mail of Teams).
4. Vervaldatum van een foto lezen als er geen code op de verpakking staat.

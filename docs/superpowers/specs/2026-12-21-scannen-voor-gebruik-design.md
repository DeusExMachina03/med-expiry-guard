# Scannen vóór gebruik: ontwerp

## Waarom

Een arts scant een medicijn vlak voordat hij of zij het gebruikt. Twee doelen:

1. **Veiligheid:** op het laatste moment controleren dat het middel niet verlopen of afgeboekt is.
2. **Voorraad die klopt zonder extra werk:** het gebruik gaat met één tik uit de voorraad.

Niet-doel: patiëntgegevens vastleggen (aan wie het is gegeven). Het systeem weet alleen wat, wanneer en waar.

## Aanpak (gekozen door Luka)

Een losse ampul heeft geen eigen code. De arts **scant de doos** waar de ampul uit kwam, en de app laat zien waar stuks van die doos liggen: in de doos zelf en/of los in een ruimte. De arts tikt aan waar het gebruikte stuk vandaan kwam.

Afgewezen: ampullen altijd in hun doos laten (werkt niet voor ampullen die al los liggen).

## Wat de arts ziet

- Bovenaan het tabblad Scannen staat een keuze: **Inboeken en beheren** (zoals nu) of **Gebruiken**. De pagina onthoudt de laatste keuze op het apparaat.
- In de stand Gebruiken toont een scan een kaart met bovenaan een duidelijke melding:
  - **groen**: "Goed te gebruiken · nog 69 dagen houdbaar";
  - **oranje**: verloopt binnen 42 dagen, of verloopt vandaag (gebruiken mag);
  - **rood**: "Niet gebruiken: verlopen sinds 16-12-2026";
  - **grijs**: niet ingeboekt, of niets meer van over.
- Daaronder: naam, batch en de **plekken** waar stuks van deze doos liggen, als keuzerondjes ("In de doos · spoedkast · 8 stuks", "Los · dokterstas · 2 stuks"). Is er één plek, dan is die al gekozen.
- Een aantal (standaard 1) en een grote knop **"Gebruikt"**. Na de tik: melding "1 stuk afgeboekt als gebruikt" en de kaart ververst.
- Is de doos verlopen, dan is er geen knop Gebruikt. Per plek staat er een knop **"Weggooien"** die die stuks afboekt als weggegooid.

## Regels (in de Python-code, met tests)

- Gebruiken van een verlopen doos (vervaldatum vóór vandaag) wordt geweigerd, ook als iemand de pagina omzeilt. Op de vervaldatum zelf mag het nog.
- Een doos waarvan alle stuks los zijn gehaald (status "leeg") kan nog steeds gescand worden om die losse stuks te gebruiken.
- Meer gebruiken dan er op die plek ligt wordt geweigerd. Alles gebeurt in één keer of niet.
- Een doos die op nul komt, wordt "leeg" en verdwijnt uit het overzicht, net als nu.
- Elk gebruik komt in de geschiedenis met tijd, plek, aantal en reden "gebruikt".

## Wat er verandert in de code (keuzes van Claude)

- `inventory.py`: nieuwe methode `places(code)` (alle plekken met stuks van deze doos) en `use(code, count, loose_id=None, today=None)` (de veiligheidscontrole en het afboeken). Weggooien gebruikt de bestaande `check_out` en `check_out_loose`.
- `web.py`: `lookup` geeft ook de plekken terug; nieuwe actie `use`; Nederlandse melding voor "verlopen".
- `web/app.js` en `style.css`: de keuze bovenaan en de gebruikskaart, in de bestaande stijl.
- De terminalversie krijgt een commando `use`.

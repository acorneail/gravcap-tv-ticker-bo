# Recipe Books: sources and what is confirmed

Everything below was read on 2026-11-26. Anything not listed here is not claimed.

## 1. Drink Recipes (bartender book)

- **Source:** the IBA (International Bartenders Association) official cocktail list, https://iba-world.com/cocktails/all-cocktails/ and each drink's own page under https://iba-world.com/iba-cocktail/ . All **102** drinks (The Unforgettables, Contemporary Classics, New Era Drinks) are seeded.
- **What was taken from IBA:** the name, category, ingredients with IBA's measures, the method and the garnish. Each drink's page is linked from its detail view.
- **Ounces:** IBA publishes millilitres. The app shows **ounces first, with the ml underneath**, converted at 30 ml = 1 oz and rounded to the nearest bar-friendly fraction (eighths and thirds, so 45 ml = 1½ oz, 20 ml = ⅔ oz, 15 ml = ½ oz). The IBA ml figure is kept alongside, so nothing is lost. Dashes, bar spoons, drops, "top up" and similar measures are kept as IBA wrote them.
- **Glass:** IBA does not publish glass as a separate field. It is read from the method text ("…into a chilled cocktail glass"). Where the method names no glass it says "Not specified by IBA". A handful of drinks were checked by hand.
- **Known quirk:** the IBA Tiki page lists some amounts without a unit (pineapple and lime juice). They were read as ml, matching the other IBA specs. Please check these against a tasting.
- **Editing:** staff can suggest changes. An approved change makes a new version, and IBA's original stays as version 1.

## 2. Brewing Book (beer, wine and cider)

The six seed recipes are **generic starter recipes, written for this app. They are not GravCap's recipes.** They are there so the book is useful on day one and so the workflow (checklist, edit, approve) can be tried. Replace or edit them with the real recipes.

- **Style targets** (OG, FG, ABV, IBU, SRM) follow the ranges in the BJCP 2021 Beer Style Guidelines, https://www.bjcp.org/beer-style-guidelines/ (American Pale Ale 18B, American IPA 21A, American Amber Ale 19A, Oatmeal Stout 16B) and the BJCP 2025 cider guidelines (Common Cider, C1A). The tart cherry wine has no BJCP style, so its targets are plain home/small-winery practice. All numbers are shown as **targets**.
- **Scaling math** (our own, shown on the Brewing page): 7 US bbl × 31 gal = 217 gal into the fermenter. Pre-boil and post-boil volumes use an assumed 75% brewhouse efficiency and about 10% per hour boil-off. IBU is estimated with the Tinseth formula. Carbonation psi uses the standard CO₂ solubility formula at 34 °F. Replace these with your measured numbers after the first brews.
- **Yeast, nutrient, SO₂, sorbate, enzyme and cleaning doses** are **typical industry ranges**, not GravCap's practice and not a supplier instruction. The CIP steps (caustic, rinse, acid, sanitizer) label their concentrations, temperatures and times as typical. Follow the chemical supplier's label and safety data sheet.

## 3. What is confirmed about GravCap's brewhouse, and what is not

**Confirmed (public sources):**

| Fact | Source |
| --- | --- |
| A **7-barrel** brewing system. 1 US barrel = 31 gal, so about **217 gal** per batch. | Oxford Leader, "Couple to open gravel-themed microbrewery", Apr 10 2019: https://oxfordleader.com/couple-to-open-gravel-themed-microbrewery/ |
| **12 tanks**: 3 for brewing, 6 for fermentation, 3 brite tanks. The system was installed by the previous tenant, Falling Down Beer Co., in Nov 2016. | Same article |
| The process runs mash tun → boil kettle → wort through a heat exchanger into a fermentation vessel; then the beer is cold-crashed, carbonated and kegged. | https://gravcapbrewing.com/about-the-brewing-process |
| GravCap makes beer, wine and cider (the 2019 article says "craft beers, wines and ciders on-site"), and lists in-house wine on its menu. | Oxford Leader (above) and https://gravcapbrewing.com/ |
| The brewery bought the old Falling Down equipment ("the old brewing equipment from the banks") and brewed its first batch, Never Ending IPA. | https://gravcapbrewing.com/ |

**Not confirmed. These are assumptions, labeled as such in the app:**

- The equipment maker, how the kettle is heated (steam, electric or direct fire), and whether the fermenters have glycol jackets.
- The size of each individual fermenter and brite tank. The recipes assume each can take a full 217 gal batch plus headspace.
- Whether there is a separate whirlpool vessel, an inline oxygen stone, a hop-dosing port, a CIP skid or spray balls.
- Brewhouse efficiency, boil-off rate, water chemistry, yeast strains and the actual cleaning chemicals in use.

## 4. Other pages looked at

- https://untappd.com (GravCap's beer list) was used only to see that the real lineup is broader than these starter styles. No Untappd recipe data is used, because Untappd does not publish recipes.
- https://oxfordchamber.net/gravcap-brewing/ names the current owners and head brewer. Nothing from it is used in the app.

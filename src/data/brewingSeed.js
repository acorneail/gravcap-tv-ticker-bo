// Starter brewing recipes for GravCap's 7 bbl system (217 US gal into the fermenter).
// These are GENERIC STARTER recipes built from published style ranges and typical industry practice.
// They are NOT GravCap's own recipes. Brewers refine them through the approval flow. See SOURCES.md.

export const STAGES = [
  "Pre-brew cleaning", "Milling", "Mash", "Lauter & sparge", "Boil & hops", "Whirlpool", "Knockout & chilling",
  "Oxygenation & pitching", "Fermentation", "Dry hop", "Crash", "Transfer", "Carbonation", "Kegging", "Post-brew CIP",
  "Juice & must prep", "Racking & clarifying", "Stabilizing", "Sweetening & blending", "Packaging", "Other"
];

// Shown on the Brewing book. Confirmed = found in a public source; assumed = typical, unconfirmed (brewers please correct).
export const EQUIPMENT_NOTES = {
  confirmed: [
    { text: "7-barrel brewing system (1 US bbl = 31 gal, so about 217 gal per batch).", source: "Oxford Leader, Apr 10 2019" },
    { text: "12 tanks: 3 for brewing, 6 for fermentation, 3 brite tanks. The system was installed by Falling Down Beer Co. in Nov 2016.", source: "Oxford Leader, Apr 10 2019" },
    { text: "Process: mash tun, then boil kettle, then wort through a heat exchanger into a fermentation vessel. Beer is cold-crashed, carbonated and kegged.", source: "gravcapbrewing.com/about-the-brewing-process" },
    { text: "GravCap serves beer, wine, cider and seltzer, and lists in-house wine on its menu page.", source: "gravcapbrewing.com" }
  ],
  assumed: [
    "Equipment maker, kettle heating (steam, electric or direct fire) and glycol-jacketed fermenters are not confirmed.",
    "Individual fermenter and brite sizes are not confirmed. Recipes assume each can take a full 217 gal batch plus headspace.",
    "Whether there is a dedicated whirlpool vessel, an inline oxygen stone, a hop-dosing port, a CIP skid or spray balls is not confirmed.",
    "Brewhouse efficiency 75%, about 10% per hour boil-off, 255 gal pre-boil, 230 gal post-boil, 217 gal into the fermenter. Replace with your measured numbers.",
    "All cleaning chemical strengths, temperatures and times are typical industry ranges. Follow your supplier's label and safety data sheet."
  ]
};

let n = 0;
function S(stage, title, detail, extra = {}) {
  n += 1;
  return { id: `s${String(n).padStart(3, "0")}`, stage, title, detail, temp: extra.temp || "", time: extra.time || "" };
}

function preBrew() {
  return [
    S("Pre-brew cleaning", "Safety gear and brew log", "Put on splash goggles, chemical gloves and boots before any chemical or hot-liquid work. Start the brew log: batch number, date, brewers on shift, recipe version."),
    S("Pre-brew cleaning", "Confirm last brew's CIP was signed off", "Check the last CIP entry for the mash tun, kettle, heat exchanger, hoses and the fermenter you will fill. If it is missing, run a full clean first."),
    S("Pre-brew cleaning", "Inspect gaskets, valves and hoses", "Look for cracked gaskets, product left in valves and damaged hoses. Replace anything doubtful before the brew starts."),
    S("Pre-brew cleaning", "Sanitize the cold side", "Circulate no-rinse sanitizer through the heat exchanger, wort line, hoses and fittings, and fill or spray the fermenter. Typical: peracetic acid at about 100-200 ppm, or an acid-anionic sanitizer mixed to label strength (pH below 3.5), with at least 2 minutes contact. Leave the sanitizer on until just before knockout.", { temp: "ambient", time: "2+ min contact" }),
    S("Pre-brew cleaning", "Prepare the fermenter", "Close all valves, sanitize the sample port, and set the glycol controller to the pitching temperature in the fermentation section. Confirm the fermenter is empty and sanitized.")
  ];
}

function water(p) {
  return [
    S("Pre-brew cleaning", "Heat strike and sparge water", `Heat ${p.strikeGal} gal of strike water to ${p.strikeTemp} and ${p.spargeGal} gal of sparge water to 168°F. Treat per your water report (typical aim: mash pH 5.2-5.6, measured at room temperature).`, { temp: p.strikeTemp, time: "30-60 min" })
  ];
}

function milling(p) {
  return [
    S("Milling", "Check the mill gap", "Confirm the roller gap (typical for a 2-roll mill: 0.035-0.045 in) with feeler gauges. Crush a small sample: husks should be mostly intact and the kernel cracked open."),
    S("Milling", "Weigh and mill the grist", `Weigh the grain bill from the ingredients list (${p.grainLb} lb total) and mill into the mash tun or the hopper. ${p.hulls || ""}`.trim(), { time: "20-30 min" })
  ];
}

function mash(p) {
  return [
    S("Mash", "Mash in (dough in)", `Add strike water to the grist with the recirculation or rakes running to avoid dough balls. Typical liquor-to-grist ratio 1.25-1.5 qt per lb (${p.strikeGal} gal here). Aim for ${p.mashTemp} after mixing.`, { temp: p.mashTemp }),
    S("Mash", "Check mash temperature and pH", `Take a sample after 5 minutes. Adjust temperature with hot or cold water if more than 1°F from ${p.mashTemp}. Check pH (typical target 5.2-5.6). Log both.`),
    S("Mash", "Mash rest", p.mashNote, { temp: p.mashTemp, time: p.mashTime }),
    S("Mash", "Iodine test", "Near the end of the rest, test a wort sample with iodine on a white plate. It should stay amber (no blue-black), which means starch is converted. If not, extend the rest 10 minutes and test again."),
    S("Mash", "Mash out", "Raise the mash to about 168°F by heating or by adding hot water (depending on what the mash tun supports) and hold. This thins the wort and stops enzymes.", { temp: "168°F", time: "10 min" })
  ];
}

function lauter(p) {
  return [
    S("Lauter & sparge", "Recirculate (vorlauf)", "Recirculate wort over the grain bed until it runs clear and free of husk bits.", { time: "10-20 min" }),
    S("Lauter & sparge", "Run off and sparge", `Run off to the kettle at a slow, steady rate. Sparge with 168°F water (about ${p.spargeGal} gal) to keep the bed covered. Collect to about 255 gal in the kettle. Stop early if the runnings fall below about 1.008 SG (2°P) or pH rises above 6.0, to avoid tannins.`, { temp: "168°F sparge" }),
    S("Lauter & sparge", "Measure pre-boil volume and gravity", `Log kettle volume and gravity. Expected pre-boil gravity is about ${p.preBoilSg} at 255 gal.`),
    S("Lauter & sparge", "Remove spent grain", "Empty and rinse the mash tun right away so grain does not bake on. Hand off spent grain to storage or pickup.")
  ];
}

function boil(p) {
  return [
    S("Boil & hops", "Heat to a rolling boil", "Heat the kettle to a full rolling boil. Watch for boil-over as it starts.", { time: "20-40 min" }),
    ...p.hopSteps,
    S("Boil & hops", "Kettle finings", "At about 15 minutes before flame-out, add kettle finings (carrageenan type) at the supplier's dose, typically 2-3 oz for this batch size.", { time: "15 min left" }),
    S("Boil & hops", "End of boil", `Shut off heat at 60 minutes. Take a sample to confirm post-boil gravity (about ${p.postBoilSg} at 230 gal). Log volume and gravity.`, { time: "60 min total" })
  ];
}

function whirlpool(p) {
  return [
    S("Whirlpool", "Start the whirlpool", "Stop heat and start the whirlpool: a tangential pump-around, or a stir with the rakes if the kettle has no tangential inlet. Whirlpool for 10 minutes so trub collects in the middle.", { time: "10 min" }),
    ...(p.wpHops ? [S("Whirlpool", "Whirlpool hops", p.wpHops, { temp: "175-185°F", time: "20 min stand" })] : []),
    S("Whirlpool", "Settle", "Stop the pump and let the trub cone settle before knockout.", { time: "15-20 min" })
  ];
}

function knockout(p) {
  return [
    S("Knockout & chilling", "Confirm sanitary path", "Check that the heat exchanger, hoses and fermenter are still sanitized and all valves are lined up wort kettle, then heat exchanger, then fermenter. Confirm glycol or chill water is running."),
    S("Knockout & chilling", "Knock out through the heat exchanger", `Open the kettle valve slowly, then set the flow so wort leaves the heat exchanger at ${p.pitchTemp}. Fill the fermenter to about 217 gal, leaving trub and hop debris behind.`, { temp: p.pitchTemp, time: "45-75 min" }),
    S("Knockout & chilling", "Measure original gravity and volume", `Sample from the fermenter once full. Log OG (target ${p.og}), volume and temperature. Note any gap from target for the next brew.`)
  ];
}

function pitch(p) {
  return [
    S("Oxygenation & pitching", "Oxygenate the wort", "Inline oxygen during knockout, if you have a stone or inline oxygen port. Typical dissolved oxygen for ales is about 8-12 ppm. If no oxygen is available, use the aeration method your team already uses and note it in the log.", { time: "during knockout" }),
    S("Oxygenation & pitching", "Pitch yeast", p.yeast, { temp: p.pitchTemp }),
    S("Oxygenation & pitching", "Seal and set controls", `Seal the fermenter and set the glycol controller to ${p.fermTemp}. Confirm the blow-off or pressure relief is in place.`, { temp: p.fermTemp })
  ];
}

function ferment(p) {
  return [
    S("Fermentation", "Primary fermentation", `Hold at ${p.fermTemp}. Expect visible activity within 12-24 hours. Check temperature, gravity and pH daily and log them.`, { temp: p.fermTemp, time: "days 1-5" }),
    S("Fermentation", "Diacetyl rest", `When gravity is within about 2-4 points of the target FG (${p.fg}), usually around day 5-7, raise the temperature to ${p.restTemp} and hold. Taste or run a diacetyl test before cooling.`, { temp: p.restTemp, time: "2 days" }),
    S("Fermentation", "Confirm terminal gravity", `Measure gravity on two consecutive days. It is finished when both readings are within 0.001 of each other and near the target FG (${p.fg}).`)
  ];
}

function dryHop(p) {
  if (!p.dryHop) return [];
  return [
    S("Dry hop", "Add dry hops", p.dryHop, { temp: p.restTemp, time: p.dryHopTime }),
    S("Dry hop", "Remove dry hops and yeast", "After contact time, dump hops and yeast from the cone before cooling, so hop material does not carry into the brite. Save yeast only if it will be repitched soon and handled cleanly.")
  ];
}

function crash() {
  return [
    S("Crash", "Cold crash", "Cool the fermenter toward 34°F over 24-48 hours, then hold at least 48 hours to drop yeast and haze. Do not cool faster than your fermenter and glycol system can handle safely.", { temp: "32-34°F", time: "48+ hr hold" }),
    S("Crash", "Check beer before transfer", "Taste, check clarity, FG and pH. Log. Get a lead brewer's OK before moving to the brite.")
  ];
}

function transfer() {
  return [
    S("Transfer", "Prepare the brite tank", "The brite must be cleaned, sanitized and purged with CO2 first. Chill it to 34°F. Hoses and fittings are sanitized.", { temp: "34°F" }),
    S("Transfer", "Transfer to brite", "Transfer cold beer from the fermenter to the brite under CO2 counter-pressure, slow and steady, with no splashing, to avoid oxygen pickup. Stop before yeast and trub reach the line. Log volume.", { time: "1-2 hr" })
  ];
}

function carbonate(p) {
  return [
    S("Carbonation", "Carbonate to target", `Carbonate to about ${p.co2} volumes CO2. At 34°F that is roughly ${p.psi} psi head pressure on a typical chart. Use the carbonation stone or head pressure method your brite supports, then give it 24-48 hours to equilibrate. Verify with a meter or carbonation chart.`, { temp: "34°F", time: "24-48 hr" }),
    S("Carbonation", "Final quality check", "Taste, check clarity, measure FG, ABV and pH. Record results in the brew log and mark the batch ready or hold.")
  ];
}

function kegging() {
  return [
    S("Kegging", "Prepare kegs", "Use kegs that are clean, sanitized and purged with CO2. Check the label and dip tube and replace any worn O-rings."),
    S("Kegging", "Fill kegs", "Fill under counter-pressure from the brite, keep kegs cold, and weigh or count each one. Log how many were filled and the leftover volume.", { time: "1-2 hr" }),
    S("Kegging", "Label and store", "Label each keg with beer name, batch number and date. Move to the cold room and update inventory.")
  ];
}

function postCip() {
  return [
    S("Post-brew CIP", "Pre-rinse", "Rinse warm water through the kettle, mash tun, heat exchanger, hoses and the empty fermenter until runoff is clear. Remove hop and yeast residue by hand first where needed.", { temp: "warm", time: "10 min" }),
    S("Post-brew CIP", "Caustic wash", "Circulate or spray caustic (sodium hydroxide, or a caustic detergent blend) at about 1-2% (check by titration or test strips), at about 140-160°F, for 20-30 minutes. Caution: caustic burns skin and eyes. Wear goggles, gloves and an apron, and never mix with acid.", { temp: "140-160°F", time: "20-30 min" }),
    S("Post-brew CIP", "Intermediate rinse", "Rinse with clean water until rinse-water pH is close to the supply water (typical test: pH strips or phenolphthalein shows no remaining caustic).", { time: "5-10 min" }),
    S("Post-brew CIP", "Acid wash", "Circulate acid cleaner (typical phosphoric or nitric/phosphoric blend) at about 0.5-1.5%, pH roughly 2-3, ambient to about 120°F, for 10-15 minutes. This neutralizes caustic and helps remove beerstone.", { temp: "ambient-120°F", time: "10-15 min" }),
    S("Post-brew CIP", "Final rinse", "Rinse with clean water until pH matches the supply. Drain the equipment and leave valves open so it can dry."),
    S("Post-brew CIP", "Do not sanitize now", "Sanitize each vessel just before its next use (see the pre-brew cleaning section). Sanitizer is not left on idle equipment."),
    S("Post-brew CIP", "CIP log", "Log what was cleaned, chemical type and concentration, temperature, time, who did it and who inspected it. Inspect gaskets, valves and sight glasses and replace damaged ones.")
  ];
}

function beerSteps(p) {
  n = 0;
  return [
    ...preBrew(), ...water(p), ...milling(p), ...mash(p), ...lauter(p), ...boil(p), ...whirlpool(p), ...knockout(p),
    ...pitch(p), ...ferment(p), ...dryHop(p), ...crash(), ...transfer(), ...carbonate(p), ...kegging(), ...postCip()
  ].map((step, i) => ({ ...step, id: `s${String(i + 1).padStart(3, "0")}` }));
}

const hop = (title, detail, extra) => S("Boil & hops", title, detail, extra);

function beerRecipes() {
  const common = { strikeGal: 140, spargeGal: 135, strikeTemp: "164°F" };
  const apaP = {
    ...common, grainLb: 426, mashTemp: "152°F", mashTime: "60 min", og: "1.054", fg: "1.012", preBoilSg: "1.049", postBoilSg: "1.055",
    mashNote: "Hold the mash at about 152°F. Stir or recirculate gently once at the half-way point and re-check the temperature.",
    pitchTemp: "66°F", fermTemp: "66°F", restTemp: "69°F", co2: "2.5", psi: "9",
    yeast: "Pitch a clean American ale yeast at about 0.75 million cells per mL per °P. For this batch that is typically 2-3 gal of healthy, thick slurry, or the equivalent dry or liquid pitch. Confirm with a cell count if you can. Log yeast strain, generation and amount.",
    wpHops: "Add 3 lb Centennial once the wort falls below 185°F. Stand 20 minutes.",
    dryHop: "Add 3 lb Cascade and 3 lb Centennial (about 0.85 lb per bbl) through a sanitized hop port, purging with CO2 to keep oxygen out.",
    dryHopTime: "48 hr",
    hopSteps: [
      hop("Bittering hops", "At the start of the boil add 1.2 lb Magnum (about 14% alpha). Log the alpha acid on the bag.", { time: "60 min" }),
      hop("Flavor hops", "With 10 minutes left add 2 lb Cascade (about 6% alpha).", { time: "10 min" })
    ]
  };
  const ipaP = {
    ...common, grainLb: 500, mashTemp: "150°F", mashTime: "60 min", og: "1.064", fg: "1.012", preBoilSg: "1.058", postBoilSg: "1.066",
    mashNote: "Hold the mash at about 150°F for a drier, fermentable wort. Re-check the temperature at the half-way point.",
    pitchTemp: "66°F", fermTemp: "66°F", restTemp: "69°F", co2: "2.4", psi: "8",
    yeast: "Pitch a clean American ale yeast at about 0.75-1.0 million cells per mL per °P (an IPA at this gravity needs more yeast than the pale ale: typically 3-4 gal of healthy, thick slurry). Confirm with a cell count if you can. Log yeast strain, generation and amount.",
    wpHops: "Add 6 lb of the whirlpool hop blend (3 lb Citra and 3 lb Simcoe) once the wort falls below 185°F. Stand 20 minutes.",
    dryHop: "Add 8 lb Citra and 6 lb Centennial (about 2 lb per bbl) through a sanitized hop port, purging with CO2 to keep oxygen out. Add in two doses 24 hours apart if the fermenter allows.",
    dryHopTime: "72 hr",
    hopSteps: [
      hop("Add dextrose", "Dissolve 20 lb dextrose in hot wort and add it to the kettle early in the boil. It lightens the body for a drier finish.", { time: "early in boil" }),
      hop("Bittering hops", "At the start of the boil add 1.8 lb Magnum (about 14% alpha). Log the alpha acid on the bag.", { time: "60 min" }),
      hop("Flavor hops", "With 10 minutes left add 3 lb Centennial (about 9.5% alpha).", { time: "10 min" })
    ]
  };
  const amberP = {
    ...common, grainLb: 430, mashTemp: "154°F", mashTime: "60 min", og: "1.054", fg: "1.013", preBoilSg: "1.049", postBoilSg: "1.055",
    mashNote: "Hold the mash at about 154°F for a little extra body. Re-check the temperature at the half-way point.",
    pitchTemp: "66°F", fermTemp: "66°F", restTemp: "68°F", co2: "2.5", psi: "9",
    yeast: "Pitch a clean American ale yeast at about 0.75 million cells per mL per °P (typically 2-3 gal of healthy thick slurry). Confirm with a cell count if you can. Log yeast strain, generation and amount.",
    wpHops: "",
    dryHop: "",
    hopSteps: [
      hop("Bittering hops", "At the start of the boil add 1.4 lb Magnum (about 14% alpha). Log the alpha acid on the bag.", { time: "60 min" }),
      hop("Flavor hops", "With 10 minutes left add 1.5 lb Cascade (about 6% alpha).", { time: "10 min" })
    ]
  };
  const stoutP = {
    ...common, grainLb: 460, mashTemp: "154°F", mashTime: "60 min", og: "1.056", fg: "1.016", preBoilSg: "1.050", postBoilSg: "1.057",
    hulls: "Add about 15 lb of rice hulls to keep the oat-heavy bed from sticking.",
    mashNote: "Hold the mash at about 154°F for a full, smooth body. Re-check the temperature at the half-way point.",
    pitchTemp: "66°F", fermTemp: "66°F", restTemp: "68°F", co2: "2.2", psi: "6",
    yeast: "Pitch a clean ale yeast at about 0.75 million cells per mL per °P (typically 2-3 gal of healthy thick slurry). Confirm with a cell count if you can. Log yeast strain, generation and amount.",
    wpHops: "",
    dryHop: "",
    hopSteps: [
      hop("Bittering hops", "At the start of the boil add 1.4 lb Magnum (about 14% alpha). Log the alpha acid on the bag.", { time: "60 min" }),
      hop("Late hops", "With 15 minutes left add 1.0 lb East Kent Goldings or similar (about 5% alpha).", { time: "15 min" })
    ]
  };
  const commonAssume = [
    "Starter recipe: values are typical for the style and scaled to 217 gal into the fermenter. It is not GravCap's own recipe.",
    "Grain amounts assume 75% brewhouse efficiency and standard malt extract values. Adjust after your first brew.",
    "Hop weights are calculated estimates (Tinseth) using the alpha acids shown. Re-check against the alpha acids on your actual hop bags.",
    "Yeast strain and pitching amounts are generic. Choose your house strain."
  ];
  return [
    {
      slug: "starter-american-pale-ale", kind: "beer", title: "Starter American Pale Ale", style: "American Pale Ale (BJCP 18B)",
      summary: "Clean, hoppy and balanced. A starting point for a house pale ale.",
      targets: { og: "1.054", fg: "1.012", abv: "5.5%", ibu: "36", srm: "6", co2: "2.5 vol" },
      ingredients: [
        { group: "Grain", name: "2-row pale malt", amount: "376 lb", note: "" },
        { group: "Grain", name: "Dextrin malt (Carapils type)", amount: "20 lb", note: "" },
        { group: "Grain", name: "Crystal 40L", amount: "30 lb", note: "" },
        { group: "Hops", name: "Magnum (14% AA)", amount: "1.2 lb", note: "60 min" },
        { group: "Hops", name: "Cascade (6% AA)", amount: "2 lb", note: "10 min" },
        { group: "Hops", name: "Centennial (9.5% AA)", amount: "3 lb", note: "whirlpool" },
        { group: "Hops", name: "Cascade", amount: "3 lb", note: "dry hop" },
        { group: "Hops", name: "Centennial", amount: "3 lb", note: "dry hop" },
        { group: "Yeast", name: "Clean American ale yeast", amount: "2-3 gal slurry", note: "typical" },
        { group: "Other", name: "Kettle finings", amount: "2-3 oz", note: "15 min" }
      ],
      steps: beerSteps(apaP), assumptions: [...commonAssume, "Targets: IBU and SRM are calculated estimates. Style ranges (BJCP 2021): OG 1.045-1.060, FG 1.010-1.015, ABV 4.5-6.2%, IBU 30-50, SRM 5-10."]
    },
    {
      slug: "starter-american-ipa", kind: "beer", title: "Starter American IPA", style: "American IPA (BJCP 21A)",
      summary: "A bright, citrus and pine IPA with a clean bitterness. A starting point for a house IPA.",
      targets: { og: "1.064", fg: "1.012", abv: "6.8%", ibu: "59", srm: "7", co2: "2.4 vol" },
      ingredients: [
        { group: "Grain", name: "2-row pale malt", amount: "430 lb", note: "" },
        { group: "Grain", name: "Light crystal (20L)", amount: "30 lb", note: "" },
        { group: "Grain", name: "Dextrin malt (Carapils type)", amount: "20 lb", note: "" },
        { group: "Other", name: "Dextrose (brewing sugar)", amount: "20 lb", note: "added to the kettle for a drier finish" },
        { group: "Hops", name: "Magnum (14% AA)", amount: "1.8 lb", note: "60 min" },
        { group: "Hops", name: "Centennial (9.5% AA)", amount: "3 lb", note: "10 min" },
        { group: "Hops", name: "Citra", amount: "3 lb", note: "whirlpool" },
        { group: "Hops", name: "Simcoe", amount: "3 lb", note: "whirlpool" },
        { group: "Hops", name: "Citra", amount: "8 lb", note: "dry hop" },
        { group: "Hops", name: "Centennial", amount: "6 lb", note: "dry hop" },
        { group: "Yeast", name: "Clean American ale yeast", amount: "3-4 gal slurry", note: "typical" },
        { group: "Other", name: "Kettle finings", amount: "2-3 oz", note: "15 min" }
      ],
      steps: beerSteps({ ...{} , ...{
        strikeGal: 140, spargeGal: 135, strikeTemp: "162°F", grainLb: 500, mashTemp: "150°F", mashTime: "60 min", og: "1.064", fg: "1.012", preBoilSg: "1.058", postBoilSg: "1.066",
        mashNote: ipaMash(), pitchTemp: "66°F", fermTemp: "66°F", restTemp: "69°F", co2: "2.4", psi: "8", yeast: ipaP.yeast, wpHops: ipaP.wpHops, dryHop: ipaP.dryHop, dryHopTime: "72 hr", hopSteps: ipaP.hopSteps
      } }),
      assumptions: [...commonAssume, "Dextrose is added to the kettle after the boil starts. IBU is a calculated estimate for the boil and whirlpool additions only; dry hops add aroma but little bitterness. Style ranges (BJCP 2021): OG 1.056-1.070, FG 1.008-1.014, ABV 5.5-7.5%, IBU 40-70, SRM 6-14."]
    },
    {
      slug: "starter-american-amber-ale", kind: "beer", title: "Starter American Amber Ale", style: "American Amber Ale (BJCP 19A)",
      summary: "Caramel malt and toasty sweetness, balanced by a clean hop bite.",
      targets: { og: "1.054", fg: "1.013", abv: "5.4%", ibu: "30", srm: "13", co2: "2.5 vol" },
      ingredients: [
        { group: "Grain", name: "2-row pale malt", amount: "352 lb", note: "" },
        { group: "Grain", name: "Munich malt (10L)", amount: "34 lb", note: "" },
        { group: "Grain", name: "Crystal 60L", amount: "34 lb", note: "" },
        { group: "Grain", name: "Chocolate malt", amount: "8 lb", note: "" },
        { group: "Hops", name: "Magnum (14% AA)", amount: "1.4 lb", note: "60 min" },
        { group: "Hops", name: "Cascade (6% AA)", amount: "1.5 lb", note: "10 min" },
        { group: "Yeast", name: "Clean American ale yeast", amount: "2-3 gal slurry", note: "typical" },
        { group: "Other", name: "Kettle finings", amount: "2-3 oz", note: "15 min" }
      ],
      steps: beerSteps(amberP), assumptions: [...commonAssume, "Style ranges (BJCP 2021): OG 1.045-1.060, FG 1.010-1.015, ABV 4.5-6.2%, IBU 25-40, SRM 10-17."]
    },
    {
      slug: "starter-oatmeal-stout", kind: "beer", title: "Starter Oatmeal Stout", style: "Oatmeal Stout (BJCP 16B)",
      summary: "Dark, smooth and roasty with a silky oat body.",
      targets: { og: "1.056", fg: "1.016", abv: "5.2%", ibu: "28", srm: "30", co2: "2.2 vol" },
      ingredients: [
        { group: "Grain", name: "2-row pale malt", amount: "331 lb", note: "" },
        { group: "Grain", name: "Flaked oats", amount: "46 lb", note: "" },
        { group: "Grain", name: "Crystal 80L", amount: "28 lb", note: "" },
        { group: "Grain", name: "Roasted barley", amount: "28 lb", note: "" },
        { group: "Grain", name: "Chocolate malt", amount: "18 lb", note: "" },
        { group: "Grain", name: "Brown malt", amount: "9 lb", note: "" },
        { group: "Other", name: "Rice hulls", amount: "15 lb", note: "mash tun" },
        { group: "Hops", name: "Magnum (14% AA)", amount: "1.4 lb", note: "60 min" },
        { group: "Hops", name: "East Kent Goldings or similar (5% AA)", amount: "1.0 lb", note: "15 min" },
        { group: "Yeast", name: "Clean ale yeast", amount: "2-3 gal slurry", note: "typical" },
        { group: "Other", name: "Kettle finings", amount: "2-3 oz", note: "15 min" }
      ],
      steps: beerSteps(stoutP), assumptions: [...commonAssume, "Style ranges (BJCP 2021): OG 1.045-1.065, FG 1.010-1.018, ABV 4.2-5.9%, IBU 25-40, SRM 22-40."]
    }
  ];
}

function ipaMash() { return "Hold the mash at about 150°F for a drier, fermentable wort. Re-check the temperature at the half-way point."; }

// ---------------- wine & cider ----------------
let w = 0;
function W(stage, title, detail, extra = {}) {
  w += 1;
  return { id: `w${String(w).padStart(3, "0")}`, stage, title, detail, temp: extra.temp || "", time: extra.time || "" };
}

function wineCommonStart() {
  return [
    W("Pre-brew cleaning", "Safety gear and cellar log", "Wear splash goggles and chemical gloves for all chemical work. Start the cellar log: batch number, date, who is working, recipe version."),
    W("Pre-brew cleaning", "Confirm the tank's last CIP was signed off", "Check that the fermenter and every hose and pump you will use were cleaned and logged after their last use."),
    W("Pre-brew cleaning", "Sanitize tank, hoses and fittings", "Fill or spray the fermenter and flush the hoses and pump with no-rinse sanitizer. Typical: peracetic acid at about 100-200 ppm, or an acid-anionic sanitizer mixed to label strength, with at least 2 minutes contact.", { time: "2+ min contact" })
  ];
}

function wineCommonEnd(p) {
  return [
    W("Packaging", "Prepare the brite or kegs", "Brite tank or kegs must be clean, sanitized and purged with CO2. Chill the brite to 34°F.", { temp: "34°F" }),
    W("Packaging", "Transfer or package", p.packaging, { time: "1-2 hr" }),
    W("Packaging", "Final quality check and labeling", "Taste, check clarity, measure ABV, residual sugar, pH, TA and free SO2. Log results. Label kegs with name, batch and date, then store cold and update inventory."),
    W("Post-brew CIP", "Pre-rinse", "Rinse the empty tank, hoses and pump with warm water until runoff is clear. Hand-clean fruit or sediment residue first.", { temp: "warm", time: "10 min" }),
    W("Post-brew CIP", "Caustic wash", "Circulate or spray caustic (sodium hydroxide, or a caustic detergent blend) at about 1-2%, at about 140-160°F, for 20-30 minutes. Caution: caustic burns skin and eyes. Wear goggles, gloves and an apron, and never mix with acid.", { temp: "140-160°F", time: "20-30 min" }),
    W("Post-brew CIP", "Intermediate rinse", "Rinse with clean water until rinse-water pH is close to the supply water.", { time: "5-10 min" }),
    W("Post-brew CIP", "Acid wash", "Circulate acid cleaner (typical phosphoric or nitric/phosphoric blend) at about 0.5-1.5%, pH roughly 2-3, ambient to about 120°F, for 10-15 minutes. This neutralizes caustic and helps remove tartrate and other deposits.", { temp: "ambient-120°F", time: "10-15 min" }),
    W("Post-brew CIP", "Final rinse and drain", "Rinse with clean water until pH matches the supply. Drain and leave valves open to dry. Sanitize each vessel just before its next use, not now."),
    W("Post-brew CIP", "CIP log", "Log what was cleaned, chemical type and concentration, temperature, time, who did it and who inspected it.")
  ];
}

function wineRecipes() {
  w = 0;
  const cider = [
    ...wineCommonStart(),
    W("Juice & must prep", "Receive and check juice", "Take about 225 gal of fresh-pressed apple juice, UV-treated or pasteurized, from your supplier into the sanitized fermenter. Check temperature and log supplier lot. Measure SG, pH and titratable acidity (TA). Typical apple juice: SG 1.045-1.055, pH 3.3-3.8, TA 4-7 g/L (as malic).", { temp: "under 60°F" }),
    W("Juice & must prep", "Add SO2", "Add potassium metabisulfite (about 75 g or 2.6 oz) to reach about 50 ppm SO2 in 225 gal. Mix well and wait 12-24 hours before pitching so the SO2 binds. Adjust the dose to the juice pH and your supplier's guidance.", { time: "12-24 hr wait" }),
    W("Juice & must prep", "Pectic enzyme and sugar adjustment", "Add pectic enzyme at the supplier's dose (typical 1-2 mL per gal) to clear the juice. If SG is below 1.052, dissolve sugar in a little juice and add to reach OG 1.052. Log amounts."),
    W("Oxygenation & pitching", "Prepare and pitch yeast", "Rehydrate about 200 g (0.45 lb) of wine or cider yeast (typical 20-25 g per hL) in warm water per the supplier's directions, then pitch. Log yeast strain and lot.", { temp: "55-60°F" }),
    W("Oxygenation & pitching", "Nutrients", "Add yeast nutrient (organic type, about 210 g) in two stages: at pitching and 48 hours later. Low-nitrogen apple juice usually needs it. Follow the supplier's dose.", { time: "2 additions" }),
    W("Fermentation", "Cool, slow fermentation", "Hold at about 55-60°F. Cider ferments slowly, usually 2-4 weeks. Check SG and temperature daily and log them. Smell for sulfur and add air by splash racking if needed.", { temp: "55-60°F", time: "2-4 weeks" }),
    W("Fermentation", "Confirm dryness", "When SG is below about 1.000, check on two consecutive days. FG target is 0.998 (a dry cider is below 1.002).", { temp: "55-60°F" }),
    W("Racking & clarifying", "Rack off lees", "Rack or transfer cleanly off the yeast lees into a sanitized, CO2-purged tank. Taste and log.", { time: "1 day" }),
    W("Stabilizing", "SO2 and settle", "Add SO2 to reach about 30-40 ppm free SO2 (check by titration). Cold-settle at about 34°F for 1-2 weeks until clear.", { temp: "34°F", time: "1-2 weeks" }),
    W("Sweetening & blending", "Optional blend or sweetening", "This starter is dry. If the team wants a semi-dry cider, back-sweeten with juice or sugar syrup only after stabilizing, to a measured FG (BJCP guide: semi-dry FG 1.002-1.004, medium 1.004-1.009). Log the amount and final gravity."),
    W("Carbonation", "Carbonate", "Carbonate cold in the brite to about 2.8 volumes CO2, roughly 12 psi at 34°F on a typical chart (verify with a carbonation chart or meter).", { temp: "34°F", time: "24-48 hr" }),
    ...wineCommonEnd({ packaging: "Transfer clear, cold, carbonated cider under CO2 counter-pressure and fill kegs from the brite. Count the kegs and log leftover volume." })
  ];
  w = 0;
  const cherry = [
    ...wineCommonStart(),
    W("Juice & must prep", "Receive and check concentrate", "Take tart cherry juice concentrate (about 68 Brix, supplier's certificate shows actual Brix and acidity) into the sanitized fermenter. Log supplier and lot. Typical starting amount: about 300 lb (27 gal).", { temp: "ambient" }),
    W("Juice & must prep", "Dilute and add sugar", "Add clean, treated water and dissolved sugar to bring the must to about 225 gal at OG 1.090 (about 21.6 Brix). Typical starting estimate: about 235 lb sugar. Check with a refractometer or hydrometer and adjust.", { time: "1-2 hr" }),
    W("Juice & must prep", "Adjust acid and pH", "Measure pH and TA. Typical targets: pH 3.3-3.5 and TA 6.5-7.5 g/L (as malic). Adjust with water, acid blend or calcium carbonate as needed. Log values before and after."),
    W("Juice & must prep", "Add SO2 and pectic enzyme", "Add about 30 ppm SO2 (potassium metabisulfite, about 45 g or 1.6 oz) and pectic enzyme at the supplier's dose. Wait 12-24 hours before pitching.", { time: "12-24 hr wait" }),
    W("Oxygenation & pitching", "Prepare and pitch yeast", "Rehydrate about 205 g (0.45 lb) of fruit-friendly wine yeast (typical 20-30 g per hL, follow the supplier's rehydration directions), then pitch at about 65°F. Log yeast strain and lot.", { temp: "65°F" }),
    W("Oxygenation & pitching", "Staged nutrients", "Add yeast nutrient in three equal parts (typical): at pitching, at 48 hours and when about one third of the sugar has fermented. Use the supplier's total dose for the must's nitrogen level.", { time: "3 additions" }),
    W("Fermentation", "Cool fermentation", "Hold at about 60-65°F to keep fruit aromatics. Check Brix or SG, temperature and smell daily. Typical fermentation takes 2-4 weeks. Log readings.", { temp: "60-65°F", time: "2-4 weeks" }),
    W("Fermentation", "Confirm dryness", "When SG is about 0.996-1.000, check on two consecutive days. Fermentation is done when readings are stable.", { temp: "60-65°F" }),
    W("Racking & clarifying", "Rack off lees", "Rack off the heavy lees into a sanitized, CO2-purged tank and add SO2 to about 30-40 ppm free SO2. Taste and log.", { time: "1 day" }),
    W("Racking & clarifying", "Fine and cold-settle", "If needed, fine with a supplier-approved fining agent at a bench-tested dose. Cold-settle at about 28-32°F for 2-3 weeks to drop tartrates and clear.", { temp: "28-32°F", time: "2-3 weeks" }),
    W("Stabilizing", "Stabilize before sweetening", "Add potassium sorbate (typical 150-200 ppm) with enough SO2, to keep yeast from restarting in sweetened wine. Mix well and log doses."),
    W("Sweetening & blending", "Back-sweeten to target", "Sweeten with cherry juice concentrate or sugar syrup in small steps to reach FG about 1.010 (typically 2-3% residual sugar). Taste after each step and log what was added."),
    W("Racking & clarifying", "Filter", "Filter through a sanitized sheet or cartridge filter to a bright wine, then transfer to the brite. Log filter type and sheet grade."),
    W("Carbonation", "Hold still", "This starter is a still wine. Keep CO2 low (under about 1 volume) when kegging. Check free SO2 and adjust to about 30-40 ppm if needed.", { time: "24 hr" }),
    ...wineCommonEnd({ packaging: "Transfer bright wine from the brite to kegs under CO2 counter-pressure with minimal oxygen exposure. Keep cold and count the kegs." })
  ];
  const baseAssume = [
    "Starter recipe from typical winemaking and cider practice. It is not GravCap's own recipe.",
    "Yeast, nutrient, SO2 and sorbate doses are typical ranges scaled to about 225 gal of must. Follow supplier directions and confirm by bench trials.",
    "Fermenters are assumed to be able to hold the full 225 gal of must plus headspace and to hold 28-34°F for cold settling."
  ];
  return [
    {
      slug: "starter-dry-hard-cider", kind: "wine", title: "Starter Dry Hard Cider", style: "Common Cider, dry (BJCP 2025 C1A)",
      summary: "A crisp, dry, sparkling cider from pressed apple juice.",
      targets: { og: "1.052", fg: "0.998", abv: "7.1%", ph: "3.3-3.8", ta: "4-7 g/L", co2: "2.8 vol" },
      ingredients: [
        { group: "Juice", name: "Fresh-pressed apple juice (UV-treated or pasteurized)", amount: "225 gal", note: "SG about 1.050" },
        { group: "Yeast", name: "Wine or cider yeast", amount: "200 g (0.45 lb)", note: "typical 20-25 g per hL" },
        { group: "Other", name: "Yeast nutrient (organic type)", amount: "210 g", note: "two additions" },
        { group: "Other", name: "Potassium metabisulfite", amount: "75 g (2.6 oz)", note: "about 50 ppm SO2" },
        { group: "Other", name: "Pectic enzyme", amount: "supplier dose", note: "typical 1-2 mL per gal" },
        { group: "Other", name: "Sugar", amount: "as needed", note: "only to reach OG 1.052" }
      ],
      steps: cider, assumptions: [...baseAssume, "Style ranges (BJCP 2025 Common Cider): OG 1.045-1.065, FG 0.995-1.020, ABV 4.5-8%. Dry means FG below 1.002."]
    },
    {
      slug: "starter-tart-cherry-wine", kind: "wine", title: "Starter Michigan Tart Cherry Wine", style: "Fruit wine, semi-sweet",
      summary: "A bright, tart cherry wine made from juice concentrate, finished semi-sweet.",
      targets: { og: "1.090", fg: "1.010", abv: "10.5%", ph: "3.3-3.5", ta: "6.5-7.5 g/L", co2: "under 1 vol" },
      ingredients: [
        { group: "Juice", name: "Tart cherry juice concentrate (about 68 Brix)", amount: "about 300 lb (27 gal)", note: "verify Brix and acid on the supplier certificate" },
        { group: "Other", name: "Sugar", amount: "about 235 lb", note: "to reach OG 1.090" },
        { group: "Other", name: "Treated water", amount: "to 225 gal", note: "" },
        { group: "Yeast", name: "Fruit-friendly wine yeast", amount: "205 g (0.45 lb)", note: "typical 20-30 g per hL" },
        { group: "Other", name: "Yeast nutrient", amount: "supplier dose", note: "three additions" },
        { group: "Other", name: "Potassium metabisulfite", amount: "45 g (1.6 oz)", note: "about 30 ppm SO2 at crush" },
        { group: "Other", name: "Pectic enzyme", amount: "supplier dose", note: "" },
        { group: "Other", name: "Potassium sorbate", amount: "typical 150-200 ppm", note: "for stabilizing" }
      ],
      steps: cherry, assumptions: [...baseAssume, "Concentrate, sugar and water amounts are calculated estimates for OG 1.090 and TA 6.5-7.5 g/L. Measure Brix and acid on the real concentrate and adjust before pitching."]
    }
  ];
}

export const BREWING_RECIPES = [...beerRecipes(), ...wineRecipes()];

// EDITABLE SAMPLE prep recipes for the Prep Station, built from the app's sample menu (cookSeed.js).
// They are generic pub-kitchen prep, not Gravcap's own specs: the owner edits or replaces them in Stations, Prep recipes.
// Food-safety numbers come from the FDA Food Code 2022: cooling 3-501.14 (135°F to 70°F within 2 hours, then to 41°F
// within 4 more), cold holding 3-501.16 (41°F or colder), date marking 3-501.17 (ready-to-eat TCS food: 7 days max at 41°F,
// the day of prep counts as day 1). Shelf lives below are conservative starting points, not legal maximums.
const step = (text, extra = {}) => ({ text, type: "check", timer_min: null, ...extra });
const timer = (text, min) => step(text, { timer_min: min });
const label = (text = "Print labels and put one on every container. Each label has the batch barcode for inventory.") => step(text, { type: "label" });
const cooling = (text = "Cooling log: record the temperature when it comes off the heat, then at least every hour. 135°F → 70°F within 2 hours, then 70°F → 41°F within 4 more hours (FDA Food Code 3-501.14).") => step(text, { type: "cooling" });
const portion = (text) => step(text, { type: "portion" });

export const PREP_SAMPLES = [
  {
    slug: "tomato-basil-soup", name: "Tomato Basil Soup", category: "Soups", kind: "cooling", yield_qty: 3, yield_unit: "gal", par: 3,
    shelf_life_hours: 96, storage: "Walk-in, soup shelf, in 2 in hotel pans until cold", location: "Walk-in cooler", allergens: ["Milk"], label_copies: 3,
    steps: [
      step("Wash hands, sanitize the station, pull the recipe ingredients (canned tomatoes, onion, garlic, stock, cream, basil)."),
      timer("Sweat diced onion and garlic in butter over medium heat until soft, no color.", 8),
      timer("Add tomatoes and stock. Bring to a boil, then simmer, stirring every few minutes.", 25),
      step("Blend smooth with the stick blender. Stir in cream and torn basil. Season and taste."),
      step("Hot hold for service at 135°F or hotter, or move straight to cooling. Portion into 2 in deep hotel pans or use an ice wand; don't cool in the stockpot."),
      cooling(),
      label()
    ]
  },
  {
    slug: "chicken-noodle-soup", name: "Chicken Noodle Soup (base, no noodles)", category: "Soups", kind: "cooling", yield_qty: 3, yield_unit: "gal", par: 2,
    shelf_life_hours: 96, storage: "Walk-in, soup shelf", location: "Walk-in cooler", allergens: ["Celery", "Wheat (noodles, added to order)", "Egg (noodles)"], label_copies: 3,
    steps: [
      step("Wash hands and sanitize. Pull chicken, mirepoix, stock and herbs."),
      timer("Sweat the diced onion, carrot and celery until just soft.", 10),
      timer("Add stock and chicken thighs. Simmer until the chicken reads 165°F in the thickest part.", 30),
      step("Pull and shred the chicken, return it to the pot, season. Cook noodles separately per order so they don't go soft in the base."),
      step("Portion into shallow pans or use an ice wand to start cooling."),
      cooling(),
      label()
    ]
  },
  {
    slug: "burger-patties", name: "Burger Patties, 6 oz", category: "Proteins", kind: "portion", yield_qty: 40, yield_unit: "patties", par: 40,
    portion_target_oz: 6, portion_tolerance_oz: 0.2, shelf_life_hours: 24, storage: "Reach-in under the flat top, bottom shelf (raw meat below ready-to-eat)", location: "Line cooler (grill)", allergens: [], label_copies: 2,
    steps: [
      step("Sanitize the scale and board. Tare the scale with a square of patty paper on it and check it reads 0.0 oz."),
      step("Keep the ground beef (80/20) at 41°F or colder. Work in small amounts so the rest stays in the cooler."),
      portion("Scale check: weigh portions to 6.0 oz (±0.2 oz). Record at least 5 scale readings as you go."),
      step("Press each portion into a patty slightly wider than the bun, with a thumbprint in the center. Stack with paper between patties."),
      step("Count the patties and enter the count. Wrap the sheet trays and store on the bottom shelf, below ready-to-eat food."),
      label()
    ]
  },
  {
    slug: "shredded-lettuce", name: "Lettuce, shredded and leaf", category: "Burger veg", kind: "standard", yield_qty: 4, yield_unit: "qt", par: 4,
    shelf_life_hours: 48, storage: "Line cooler, 1/6 pans with a damp towel", location: "Line cooler (cold rail)", allergens: [], label_copies: 2,
    steps: [step("Wash hands, sanitize the board and knife. Use the green (produce) board."), step("Core and rinse heads under cold running water. Spin dry."), step("Pull whole leaves for burgers, shred the rest for the cold rail."), label()]
  },
  {
    slug: "sliced-tomato", name: "Tomatoes, sliced", category: "Burger veg", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 24, storage: "Line cooler, 1/6 pan, cut tomatoes held at 41°F (they're TCS once cut)", location: "Line cooler (cold rail)", allergens: [], label_copies: 1,
    steps: [step("Wash tomatoes under cold running water. Use the green board."), step("Core and slice 1/4 in thick. Discard the ends."), step("Shingle in a 1/6 pan, cover, and get it into the cooler right away."), label()]
  },
  {
    slug: "sliced-red-onion", name: "Red onion, sliced rings", category: "Burger veg", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 72, storage: "Line cooler, 1/6 pan", location: "Line cooler (cold rail)", allergens: [], label_copies: 1,
    steps: [step("Peel the onions and trim the ends."), step("Slice into 1/8 in rings on the mandoline with the guard."), label()]
  },
  {
    slug: "pickle-chips", name: "Pickle chips, portioned", category: "Burger veg", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 168, storage: "Line cooler, 1/9 pan in brine", location: "Line cooler (cold rail)", allergens: [], label_copies: 1,
    steps: [step("Drain pickle chips from the jar into a 1/9 pan and cover with a little brine."), label()]
  },
  {
    slug: "wings-portioned", name: "Wings, portioned (10 pc)", category: "Wings", kind: "portion", yield_qty: 30, yield_unit: "portions", par: 30,
    portion_target_oz: 16, portion_tolerance_oz: 1, shelf_life_hours: 48, storage: "Reach-in by the fryer, bottom shelf (raw poultry lowest)", location: "Line cooler (fryer)", allergens: [], label_copies: 2,
    steps: [
      step("Sanitize the station. Use the yellow (raw poultry) board and gloves."),
      step("Pat the split wings dry. Pull any feathers or tips."),
      portion("Bag or pan 10 pieces per portion. Weigh a few portions and record them (about 16 oz each)."),
      step("Count the portions, then store on the bottom shelf below everything else."),
      label()
    ]
  },
  {
    slug: "buffalo-sauce", name: "Buffalo sauce", category: "Sauces", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 168, storage: "Line cooler, squeeze bottles", location: "Line cooler (fryer)", allergens: ["Milk (butter)"], label_copies: 2,
    steps: [step("Melt butter over low heat."), timer("Whisk in hot sauce, a little vinegar and garlic powder. Keep at a low simmer.", 5), step("Cool, then funnel into squeeze bottles."), label()]
  },
  {
    slug: "ranch", name: "Ranch dressing", category: "Dressings", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 120, storage: "Walk-in, dressing shelf", location: "Walk-in cooler", allergens: ["Milk", "Egg", "Soy"], label_copies: 2,
    steps: [step("Whisk mayo, buttermilk and sour cream."), step("Add dried herbs, garlic, onion powder, salt and pepper. Taste."), timer("Chill before service so the herbs bloom.", 30), label()]
  },
  {
    slug: "blue-cheese", name: "Blue cheese dressing", category: "Dressings", kind: "standard", yield_qty: 1, yield_unit: "qt", par: 1,
    shelf_life_hours: 120, storage: "Walk-in, dressing shelf", location: "Walk-in cooler", allergens: ["Milk", "Egg", "Soy"], label_copies: 1,
    steps: [step("Whisk mayo, sour cream, buttermilk, lemon and Worcestershire."), step("Fold in crumbled blue cheese. Season."), label()]
  },
  {
    slug: "caesar-dressing", name: "Caesar dressing", category: "Dressings", kind: "standard", yield_qty: 1, yield_unit: "qt", par: 1,
    shelf_life_hours: 96, storage: "Walk-in, dressing shelf", location: "Walk-in cooler", allergens: ["Egg", "Fish (anchovy)", "Milk (parmesan)"], label_copies: 1,
    steps: [step("Use pasteurized egg yolks (raw-egg dressing needs them for a pub menu)."), step("Blend yolks, garlic, anchovy, lemon, Dijon and Worcestershire. Stream in oil to emulsify."), step("Stir in grated parmesan and black pepper."), label()]
  },
  {
    slug: "russian-dressing", name: "Russian dressing (Reuben)", category: "Dressings", kind: "standard", yield_qty: 1, yield_unit: "qt", par: 1,
    shelf_life_hours: 120, storage: "Walk-in, dressing shelf", location: "Walk-in cooler", allergens: ["Egg", "Soy"], label_copies: 1,
    steps: [step("Mix mayo, chili sauce, horseradish, minced onion and Worcestershire."), label()]
  },
  {
    slug: "house-vinaigrette", name: "House vinaigrette", category: "Dressings", kind: "standard", yield_qty: 1, yield_unit: "qt", par: 1,
    shelf_life_hours: 168, storage: "Walk-in, dressing shelf", location: "Walk-in cooler", allergens: ["Mustard"], label_copies: 1,
    steps: [step("Whisk red wine vinegar, Dijon, honey, salt and pepper. Stream in oil."), label()]
  },
  {
    slug: "onion-rings-cut", name: "Onion rings, cut, and beer batter", category: "Fry prep", kind: "standard", yield_qty: 20, yield_unit: "portions", par: 20,
    shelf_life_hours: 24, storage: "Line cooler (fryer); batter in a lidded bain", location: "Line cooler (fryer)", allergens: ["Wheat", "Gluten (beer)"], label_copies: 2,
    steps: [step("Peel yellow onions, slice 1/2 in thick, separate rings. Discard the small centers for the stock."), step("Whisk flour, salt and baking powder, then whisk in cold beer to a pancake-batter thickness."), step("Hold rings and batter at 41°F or colder until service."), label()]
  },
  {
    slug: "cooked-bacon", name: "Bacon, par-cooked (BLT, Club, Cobb)", category: "Proteins", kind: "standard", yield_qty: 60, yield_unit: "strips", par: 60,
    shelf_life_hours: 96, storage: "Line cooler, paper-lined 1/3 pan", location: "Line cooler (grill)", allergens: [], label_copies: 1,
    steps: [step("Lay strips on parchment-lined sheet trays."), timer("Bake at 375°F until about 3/4 done.", 14), step("Drain, cool on racks, then pan with paper between layers."), label()]
  },
  {
    slug: "grilled-chicken", name: "Grilled chicken breast, sliced (Caesar, Cobb)", category: "Proteins", kind: "cooling", yield_qty: 20, yield_unit: "portions (4 oz)", par: 12,
    shelf_life_hours: 72, storage: "Line cooler (cold rail), 1/6 pan", location: "Line cooler (cold rail)", allergens: [], label_copies: 1,
    steps: [step("Season breasts. Use the yellow board for raw chicken."), timer("Grill until the thickest part reads 165°F.", 12), step("Rest, then slice. Spread on a sheet tray to cool fast."), cooling("Cooling log: cooked chicken must go 135°F → 70°F within 2 hours, then to 41°F within 4 more (FDA Food Code 3-501.14)."), label()]
  },
  {
    slug: "hard-boiled-eggs", name: "Hard-boiled eggs (Cobb)", category: "Salad prep", kind: "standard", yield_qty: 24, yield_unit: "eggs", par: 12,
    shelf_life_hours: 120, storage: "Walk-in, peeled, in a lidded container", location: "Walk-in cooler", allergens: ["Egg"], label_copies: 1,
    steps: [timer("Lower eggs into boiling water, simmer.", 11), timer("Shock in an ice bath.", 10), step("Peel and store covered."), label()]
  },
  {
    slug: "croutons", name: "Croutons", category: "Salad prep", kind: "standard", yield_qty: 2, yield_unit: "qt", par: 2,
    shelf_life_hours: 168, storage: "Dry storage, sealed tub", location: "Dry storage", allergens: ["Wheat", "Milk (butter)"], label_copies: 1,
    steps: [step("Cube day-old bread, toss with melted butter, garlic and salt."), timer("Bake at 350°F, tossing halfway, until golden and dry.", 15), step("Cool completely before sealing."), label()]
  },
  {
    slug: "salad-mix", name: "Salad mix and veg (House, Cobb)", category: "Salad prep", kind: "standard", yield_qty: 4, yield_unit: "qt", par: 4,
    shelf_life_hours: 48, storage: "Line cooler (cold rail)", location: "Line cooler (cold rail)", allergens: [], label_copies: 1,
    steps: [step("Wash and spin the greens. Halve cherry tomatoes, slice cucumbers, shred carrots."), step("Keep each in its own 1/6 pan, covered."), label()]
  }
];

export const FOOD_LOCATIONS = ["Walk-in cooler", "Line cooler (cold rail)", "Line cooler (grill)", "Line cooler (fryer)", "Freezer", "Dry storage"];
export const BAR_SAMPLES = {
  locations: ["Liquor shelf A (sample)", "Back bar (sample)", "Walk-in beer cooler (sample)", "Keg cooler (sample)"],
  items: [
    { name: "Bourbon, house (1 L) (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Liquor shelf A (sample)", par: 6 },
    { name: "Vodka, house (1 L) (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Liquor shelf A (sample)", par: 6 },
    { name: "Gin, house (1 L) (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Liquor shelf A (sample)", par: 4 },
    { name: "Tequila blanco (1 L) (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Liquor shelf A (sample)", par: 4 },
    { name: "Angostura bitters (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Back bar (sample)", par: 2 },
    { name: "Sweet vermouth (750 ml) (sample)", category: "Liquor", unit: "bottle", partial: 1, loc: "Back bar (sample)", par: 2 },
    { name: "Gravel Pils, 16 oz cans (case of 24) (sample)", category: "Beer", unit: "case", partial: 0, loc: "Walk-in beer cooler (sample)", par: 4 },
    { name: "House IPA, 16 oz cans (case of 24) (sample)", category: "Beer", unit: "case", partial: 0, loc: "Walk-in beer cooler (sample)", par: 4 },
    { name: "House IPA, 1/2 bbl keg (sample)", category: "Keg", unit: "keg", partial: 1, loc: "Keg cooler (sample)", par: 3 },
    { name: "Gravel Pils, 1/2 bbl keg (sample)", category: "Keg", unit: "keg", partial: 1, loc: "Keg cooler (sample)", par: 3 }
  ]
};

// ---------------- default how-to videos (YouTube) ----------------
// Every seeded step starts with a YouTube video so the Prep Station can be sampled. Each one was checked against
// YouTube's oEmbed endpoint (title and channel below) on 2026-11-26. They are DEFAULTS: the owner replaces them in the
// back office (Stations, Prep recipes) with Gravcap's own clips. Shown in the editor as "Default (YouTube)".
export const DEFAULT_VIDEOS = {
  wash: { id: "0GwpIDnu_gc", title: "Handwashing 101", channel: "National Restaurant Association" },
  sanitize: { id: "RAFMIXPq9BE", title: "Basic Food Safety: Chapter 5 \"Cleaning and Sanitizing\"", channel: "eFoodhandlers Inc." },
  dice: { id: "dCGS067s0zo", title: "Dicing An Onion", channel: "Gordon Ramsay" },
  onions: { id: "5kOUV6srez4", title: "The Best Ways Cut Onions (And The Worst) | Epicurious 101", channel: "Epicurious" },
  knife: { id: "YrHpeEwk_-U", title: "9 Essential Knife Skills To Master | Epicurious 101", channel: "Epicurious" },
  tomatoSoup: { id: "MkULY-TuRz0", title: "The Best TOMATO SOUP RECIPE I Ever Made", channel: "Natashas Kitchen" },
  cooling: { id: "TYvfaz9e6s0", title: "ServSafe 06 2 Cooling", channel: "Matthew Thompson" },
  broth: { id: "rYm2hHaN2i0", title: "Roasted Chicken Broth Recipe - Part 1 of How to Make Chicken Noodle Soup", channel: "Food Wishes" },
  thermometer: { id: "I-0IbCnnjZg", title: "Thermometer Calibration", channel: "Food Industry Solutions" },
  patty: { id: "vVvlgy37-cw", title: "How To Make The Perfect Hamburger Patty - Secrets And Tips", channel: "Kojo Nnamdi" },   // formed patties with a thumbprint (not smashed)
  storage: { id: "wxFj4_TBjeg", title: "Stock Rotation Made Simple: FIFO, FEFO & Safe Food Storage Explained", channel: "Food-Safety App" },
  lettuceWash: { id: "RC3YRjrvHFQ", title: "How to Properly Wash a Head of Lettuce", channel: "Jessica Gavin" },
  lettuceCore: { id: "-l8Dyh0IqzM", title: "How to Keep Lettuce Fresh & Store it for the Week", channel: "MOMables - Laura Fuentes" },
  spinner: { id: "0BnUUEJoeEY", title: "How to Use a Salad Spinner", channel: "wikiHow" },
  tomatoSlice: { id: "PECQgAma4AY", title: "How to Slice a Tomato for Burgers & Sandwiches When Your Knife SUCKS", channel: "MOMables - Laura Fuentes" },
  mandoline: { id: "5wPDVE3HdhM", title: "How To Use A Mandoline Slicer For Onions", channel: "Moe's SmokeStack Grill" },
  wingCut: { id: "gy5fNJTIq4g", title: "How to Cut Whole Chicken Wings into Portions", channel: "Evolving Table" },
  wings: { id: "PVr4J6Rsnx8", title: "The Best Chicken Wings At Home (3 Levels)", channel: "Joshua Weissman" },
  buffalo: { id: "vLcBGs389k4", title: "Homestyle Crispy Buffalo Chicken Wings - Kitchen Conundrums with Thomas Joseph", channel: "Everyday Food" },
  ranch: { id: "Wa1WZqUi8AY", title: "Ranch Dressing Recipe -- Chef John's Ultimate Ranch Dressing", channel: "Food Wishes" },
  blueCheese: { id: "doxLGMvr0Zw", title: "QUICK AND EASY Blue Cheese Dressing At Home", channel: "The Anthony Kitchen" },
  caesar: { id: "NG6-XqMp68M", title: "The Only Caesar Salad Recipe You'll Ever Need", channel: "America's Test Kitchen" },
  dressing: { id: "wUewR4C0I_Y", title: "Never Buy Salad Dressing Again | Samin Nosrat | Cooking 101", channel: "NYT Cooking" },
  onionRings: { id: "taGGpSISlKM", title: "Perfectly Crispy, Crunchy, Airy Onion Ring Recipe | Beer Battered", channel: "Bates kitchen" },
  bacon: { id: "BCf5gsl3C08", title: "Every Way to Cook Bacon (50 Methods)", channel: "Bon Appétit" },
  grilledChicken: { id: "xujtbuO6LOE", title: "How to Grill Chicken Breast - Juicy and Flavorful Results!", channel: "SJ COOKS" },
  eggs: { id: "FTha4zARGN4", title: "How To Cook Perfect Hard-Boiled Eggs", channel: "Tasty" },
  eggsPeel: { id: "kUmIG9IU-Nc", title: "How to Boil an Egg Perfectly Every Time", channel: "Williams Sonoma" },
  croutons: { id: "UgG7RZ7f32c", title: "Basic CROUTONS - How to make CROUTONS Recipe", channel: "Foods 101 With Deronda" }
};

// slug -> one video key per step, in step order.
export const VIDEO_PLAN = {
  "tomato-basil-soup": ["wash", "dice", "tomatoSoup", "tomatoSoup", "cooling", "cooling", "storage"],
  "chicken-noodle-soup": ["wash", "dice", "broth", "broth", "cooling", "cooling", "storage"],
  "burger-patties": ["sanitize", "storage", "patty", "patty", "storage", "storage"],
  "shredded-lettuce": ["sanitize", "lettuceWash", "lettuceCore", "storage"],
  "sliced-tomato": ["lettuceWash", "tomatoSlice", "storage", "storage"],
  "sliced-red-onion": ["onions", "mandoline", "storage"],
  "pickle-chips": ["storage", "storage"],
  "wings-portioned": ["sanitize", "wingCut", "wings", "storage", "storage"],
  "buffalo-sauce": ["buffalo", "buffalo", "buffalo", "storage"],
  "ranch": ["ranch", "ranch", "ranch", "storage"],
  "blue-cheese": ["blueCheese", "blueCheese", "storage"],
  "caesar-dressing": ["caesar", "caesar", "caesar", "storage"],
  "russian-dressing": ["dressing", "storage"],
  "house-vinaigrette": ["dressing", "storage"],
  "onion-rings-cut": ["onions", "onionRings", "storage", "storage"],
  "cooked-bacon": ["bacon", "bacon", "bacon", "storage"],
  "grilled-chicken": ["grilledChicken", "thermometer", "grilledChicken", "cooling", "storage"],
  "hard-boiled-eggs": ["eggs", "eggs", "eggsPeel", "storage"],
  "croutons": ["croutons", "croutons", "croutons", "storage"],
  "salad-mix": ["spinner", "storage", "storage"]
};

export function defaultVideo(key) {
  const v = DEFAULT_VIDEOS[key];
  return v ? { kind: "youtube", youtube_id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title, channel: v.channel, start: null, end: null, is_default: true } : null;
}
for (const p of PREP_SAMPLES) {
  const plan = VIDEO_PLAN[p.slug] || [];
  p.steps.forEach((s, i) => { s.video = defaultVideo(plan[i]); });
}

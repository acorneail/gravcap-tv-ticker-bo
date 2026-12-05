// Generic bar-food starter recipes for the cook book. EXAMPLE DATA: these are standard pub-style builds, not Gravcap's own specs.
// Replace them with the real ones through the approval flow. Food-safety temperatures come from the FDA Food Code (2022 edition).
const FC = "https://www.fda.gov/files/food/published/FDA-FoodCode2022-FullDocument-01182023_0.pdf";
const src = { name: "FDA Food Code 2022 (food-safety temperatures only)", url: FC };

const T = {
  ground: { item: "Ground beef patties", temp: "155°F (68°C) for 17 seconds", note: "FDA Food Code 3-401.11(A)(2). Probe the thickest part of the patty." },
  poultry: { item: "Chicken", temp: "165°F (74°C), instant", note: "FDA Food Code 3-401.11(A)(3). Probe the thickest part." },
  hotHold: { item: "Hot holding", temp: "135°F (57°C) or hotter", note: "FDA Food Code 3-501.16(A)(1). Anything under 135°F for more than 4 hours is thrown out." },
  coldHold: { item: "Cold holding", temp: "41°F (5°C) or colder", note: "FDA Food Code 3-501.16(A)(2). Check the cooler, not just the food." },
  plantHot: { item: "Fried vegetables and potatoes held hot", temp: "135°F (57°C) or hotter", note: "FDA Food Code 3-401.13 and 3-501.16(A)(1)." },
  reheat: { item: "Reheating cooked, then cooled food (soup, chili)", temp: "165°F (74°C) for 15 seconds", note: "FDA Food Code 3-403.11(A). Bring it to 165°F, then hold at 135°F or hotter." },
  cool: { item: "Cooling a big batch", temp: "135°F → 70°F within 2 hours, then to 41°F within 4 more hours (6 total)", note: "FDA Food Code 3-501.14. Use an ice bath, shallow pans or an ice wand; never a stockpot straight into the walk-in." },
  date: { item: "Date marking", temp: "Made in-house and held over 24 hours: use within 7 days at 41°F or colder", note: "FDA Food Code 3-501.17. Write the day it was made or opened on every container." },
  bacon: { item: "Bacon", temp: "Cook until crisp (that is above 145°F / 63°C)", note: "Intact pork needs 145°F for 15 seconds under FDA Food Code 3-401.11(A)(1)." },
  rte: { item: "Pre-cooked sliced corned beef, reheated for hot holding", temp: "135°F (57°C) or hotter", note: "FDA Food Code 3-403.11(B) covers commercially processed ready-to-eat food. If it came from your own cooked-and-cooled batch, use 165°F instead." }
};
const FRY = { item: "Fryer oil", temp: "Follow the fryer maker's setting (usually 350°F / 175°C for fries and rings)", note: "The FDA Food Code gives no frying temperature. Use the setting in the fryer manual and check the oil with a thermometer." };

const ing = (name, amount) => ({ name, amount });
const ALL = "Allergens depend on your suppliers. Check every label before listing this for a guest.";

export const COOK_RECIPES = [
  {
    slug: "starter-classic-burger", title: "Classic Burger", category: "Burgers", portion: "1 burger with fries",
    summary: "Smashed or grilled 6 oz patty on a toasted bun with the usual toppings.",
    ingredients: [ing("Ground beef patty, 6 oz (80/20)", "1"), ing("Burger bun", "1"), ing("Lettuce leaf", "1"), ing("Tomato slices", "2"), ing("Red onion rings", "3"), ing("Dill pickle chips", "4"), ing("Mayonnaise or house sauce", "1 tbsp"), ing("Kosher salt and black pepper", "pinch"), ing("Fries", "1 portion (see Fries)")],
    method: ["Heat the flat top or grill to medium-high. Pull the patty from the cooler only when you are ready to cook it.", "Season both sides with salt and pepper. Cook the patty until a probe in the thickest part reads 155°F (68°C), about 3 to 4 minutes per side on a flat top.", "Toast the cut sides of the bun on the grill until golden.", "Spread sauce on the bottom bun. Add lettuce, tomato and onion, then the patty, then pickles, then the top bun.", "Plate with a portion of fries. Check the ticket for notes and allergies before it goes up."],
    plating: "Burger on the left, fries on the right, pickle spear on the side. Wooden pick through the burger if it's tall.",
    food_safety: [T.ground, T.coldHold, T.hotHold], allergens: ["Typically: wheat (bun), egg and soy (mayo, bun), sesame (some buns)", ALL],
    holding: "Cook to order. Do not hold cooked patties.", notes: ["Starter recipe. Replace with Gravcap's own build.", "Undercooked burgers (anything under 155°F) need the consumer advisory on the menu under FDA Food Code 3-603.11 and a manager's okay."]
  },
  {
    slug: "starter-cheeseburger", title: "Cheeseburger", category: "Burgers", portion: "1 burger with fries",
    summary: "The Classic Burger with a melted slice of American or cheddar.",
    ingredients: [ing("Ground beef patty, 6 oz (80/20)", "1"), ing("Cheese slice (American or cheddar)", "1"), ing("Burger bun", "1"), ing("Lettuce leaf", "1"), ing("Tomato slices", "2"), ing("Red onion rings", "3"), ing("Dill pickle chips", "4"), ing("Mayonnaise or house sauce", "1 tbsp"), ing("Fries", "1 portion (see Fries)")],
    method: ["Cook the patty as in the Classic Burger until it reads 155°F (68°C) in the thickest part.", "In the last 30 seconds, lay the cheese on the patty and cover the grill or add a splash of water and a lid so it melts.", "Toast the bun. Build: sauce, lettuce, tomato, onion, patty with cheese, pickles, top bun.", "Plate with fries. Check for notes and allergies."],
    plating: "Same as the Classic Burger. Cheese should be fully melted and just over the edge of the patty.",
    food_safety: [T.ground, T.coldHold, T.hotHold], allergens: ["Typically: milk (cheese), wheat (bun), egg and soy (mayo, bun)", ALL],
    holding: "Cook to order. Do not hold cooked patties.", notes: ["Starter recipe. Replace with Gravcap's own build.", "Add bacon as a modifier: see the BLT for the bacon temperature."]
  },
  {
    slug: "starter-fries", title: "Fries", category: "Sides", portion: "1 basket (about 6 oz)",
    summary: "Fried, salted, served hot.",
    ingredients: [ing("Frozen shoestring or crinkle fries", "6 oz"), ing("Fine salt", "pinch"), ing("Ketchup", "1 ramekin")],
    method: ["Check the fryer oil is at the setting in the fryer manual and the oil is clean (clear, not dark or foamy).", "Fill the basket no more than half full. Lower it slowly into the oil.", "Fry until golden and crisp, about 3 to 4 minutes, shaking the basket once halfway.", "Lift, hold over the fryer for 5 seconds to drain, tip into a bowl, salt right away and toss.", "Serve within 2 minutes. Discard fries that sit in the warmer longer than 10 minutes."],
    plating: "Paper-lined basket, ketchup on the side.",
    food_safety: [FRY, T.plantHot], allergens: ["Often none, but some coated fries contain wheat. Check the bag.", "Shared fryer oil can carry allergens from other items, such as wheat from onion rings."],
    holding: "Hot hold at 135°F or hotter under a heat lamp for at most 10 minutes for quality.", notes: ["Starter recipe. Replace with Gravcap's own spec."]
  },
  {
    slug: "starter-onion-rings", title: "Onion Rings", category: "Sides", portion: "1 basket (6 to 8 rings)",
    summary: "Beer-battered onion rings with a dipping sauce.",
    ingredients: [ing("Yellow onion, sliced into 1/2 in rings", "1 medium"), ing("All-purpose flour for dredging", "1/2 cup"), ing("Beer batter (flour, beer, salt, baking powder)", "3/4 cup"), ing("Fine salt", "pinch"), ing("Ranch or chipotle dip", "1 ramekin")],
    method: ["Separate the onion slices into rings. Dredge in flour and shake off the extra.", "Dip each ring in the beer batter, let the extra drip off, then lower into the fryer oil away from you.", "Fry in small batches until deep golden, 2 to 3 minutes. Do not crowd the basket.", "Drain 5 seconds, salt, and plate right away with the dip."],
    plating: "Stack in a paper-lined basket. Dip in a ramekin on the side.",
    food_safety: [FRY, T.plantHot, T.coldHold], allergens: ["Typically: wheat (flour and batter), egg or milk (dips). Batter made with beer contains gluten.", ALL],
    holding: "Cook to order. Hot hold at 135°F or hotter for no more than 10 minutes.", notes: ["Starter recipe. Make the batter fresh each day and date-mark it."]
  },
  {
    slug: "starter-chicken-noodle-soup", title: "Chicken Noodle Soup", category: "Soups", portion: "Cup (8 oz) or bowl (12 oz)",
    summary: "Daily-batch soup, held hot and served with crackers.",
    ingredients: [ing("Chicken stock", "1 gallon"), ing("Cooked chicken, diced", "2 lb"), ing("Carrot, celery and onion, diced", "2 cups"), ing("Egg noodles, cooked separately", "1 lb"), ing("Salt, pepper, thyme", "to taste"), ing("Oyster crackers", "1 small bag per bowl")],
    method: ["Sweat the carrot, celery and onion in a little oil for 5 minutes.", "Add stock and bring to a simmer for 20 minutes. Add the chicken and heat until the soup reads 165°F (74°C).", "Season. Cook the noodles separately and add them to each bowl, so they don't go soft in the pot.", "Hold the soup at 135°F (57°C) or hotter in a soup well. Stir and check with a probe every hour.", "At close, cool the leftover soup quickly (ice bath, shallow pans), then date-mark it. Reheat to 165°F before the next service."],
    plating: "Ladle into a warmed bowl or cup over the noodles. Crackers on the side.",
    food_safety: [T.poultry, T.hotHold, T.reheat, T.cool, T.date], allergens: ["Typically: wheat (noodles, crackers), egg (noodles), celery", ALL],
    holding: "Hot hold at 135°F or hotter. Discard at end of day unless properly cooled and date-marked.", notes: ["Starter recipe. Replace with Gravcap's own soup."]
  },
  {
    slug: "starter-tomato-basil-soup", title: "Tomato Basil Soup", category: "Soups", portion: "Cup (8 oz) or bowl (12 oz)",
    summary: "Vegetarian tomato soup, a good partner to the Grilled Cheese.",
    ingredients: [ing("Crushed tomatoes", "1 #10 can"), ing("Vegetable stock", "2 quarts"), ing("Onion and garlic, diced", "2 cups and 4 cloves"), ing("Heavy cream", "1 cup"), ing("Basil, fresh", "1/2 cup"), ing("Salt, pepper, sugar", "to taste")],
    method: ["Sweat the onion and garlic in oil until soft. Add tomatoes and stock and simmer for 30 minutes.", "Blend smooth with an immersion blender. Stir in cream and basil. Season.", "Heat to 165°F (74°C), then hold at 135°F (57°C) or hotter.", "Cool leftovers quickly and date-mark them. Reheat to 165°F before the next service."],
    plating: "Warmed bowl, a swirl of cream and a basil leaf on top.",
    food_safety: [T.hotHold, T.reheat, T.cool, T.date], allergens: ["Typically: milk (cream)", ALL],
    holding: "Hot hold at 135°F or hotter.", notes: ["Starter recipe. Replace with Gravcap's own soup."]
  },
  {
    slug: "starter-club-sandwich", title: "Club Sandwich", category: "Sandwiches", portion: "1 sandwich with fries",
    summary: "Triple-decker with turkey, bacon, lettuce and tomato.",
    ingredients: [ing("Bread, toasted", "3 slices"), ing("Sliced turkey breast", "4 oz"), ing("Bacon", "3 strips"), ing("Lettuce", "2 leaves"), ing("Tomato slices", "3"), ing("Mayonnaise", "1 tbsp"), ing("Fries", "1 portion (see Fries)")],
    method: ["Cook the bacon until crisp. Drain.", "Toast the bread. Spread mayo on one side of each slice.", "Layer: bread, turkey, lettuce, tomato, bread, bacon, lettuce, tomato, bread.", "Hold with four picks, cut into quarters on the diagonal. Plate with fries."],
    plating: "Four triangles standing up with the picks in, fries in the middle.",
    food_safety: [T.bacon, T.coldHold, T.date], allergens: ["Typically: wheat (bread), egg and soy (mayo)", ALL],
    holding: "Build to order. Keep sliced turkey, tomato and lettuce at 41°F or colder until used.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-grilled-cheese", title: "Grilled Cheese", category: "Sandwiches", portion: "1 sandwich with a cup of soup or fries",
    summary: "Golden buttered bread, melted cheese.",
    ingredients: [ing("Bread, thick sliced", "2 slices"), ing("Cheese slices (American, cheddar, or a blend)", "3"), ing("Butter, softened", "1 tbsp"), ing("Tomato Basil Soup or fries", "1 portion")],
    method: ["Butter the outside of both slices of bread.", "Lay one slice butter-side-down on a medium-low griddle. Add the cheese, then the second slice butter-side-up.", "Cook 3 minutes until golden, flip, cook 2 to 3 more minutes until the cheese is fully melted.", "Rest 30 seconds, cut in half on the diagonal, plate with soup or fries."],
    plating: "Two halves leaning against each other, soup cup beside.",
    food_safety: [T.coldHold, T.hotHold], allergens: ["Typically: wheat (bread), milk (cheese, butter)", ALL],
    holding: "Cook to order.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-blt", title: "BLT", category: "Sandwiches", portion: "1 sandwich with fries",
    summary: "Bacon, lettuce and tomato on toasted bread.",
    ingredients: [ing("Bread, toasted", "2 slices"), ing("Bacon", "4 strips"), ing("Lettuce", "2 leaves"), ing("Tomato slices", "3"), ing("Mayonnaise", "1 tbsp"), ing("Fries", "1 portion (see Fries)")],
    method: ["Cook the bacon until crisp and drain it on paper.", "Toast the bread and spread mayo on both slices.", "Layer lettuce, tomato and bacon on one slice. Top with the other slice and cut in half.", "Plate with fries."],
    plating: "Two halves cut on the diagonal, fries beside.",
    food_safety: [T.bacon, T.coldHold], allergens: ["Typically: wheat (bread), egg and soy (mayo)", ALL],
    holding: "Cook bacon fresh through the shift. Do not hold cooked bacon over 4 hours at under 135°F.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-reuben", title: "Reuben", category: "Sandwiches", portion: "1 sandwich with fries",
    summary: "Corned beef, Swiss, sauerkraut and Russian dressing on grilled rye.",
    ingredients: [ing("Rye bread", "2 slices"), ing("Sliced corned beef (pre-cooked)", "5 oz"), ing("Swiss cheese slices", "2"), ing("Sauerkraut, drained", "1/4 cup"), ing("Russian or Thousand Island dressing", "2 tbsp"), ing("Butter, softened", "1 tbsp"), ing("Fries", "1 portion (see Fries)")],
    method: ["Heat the corned beef on the griddle until it reads 135°F (57°C) or hotter all the way through.", "Butter the outsides of the bread. Spread dressing on the inside of both slices.", "Griddle one slice butter-side-down. Add cheese, hot corned beef, sauerkraut, more cheese, then the other slice.", "Cook until the bread is golden and the cheese is melted, 3 to 4 minutes a side. Cut in half and plate with fries."],
    plating: "Two halves, pickle spear, fries.",
    food_safety: [T.rte, T.coldHold], allergens: ["Typically: wheat and sometimes caraway (rye), milk (cheese, butter), egg and soy (dressing)", ALL],
    holding: "Cook to order.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-crispy-chicken-sandwich", title: "Crispy Chicken Sandwich", category: "Sandwiches", portion: "1 sandwich with fries",
    summary: "Breaded and fried chicken breast on a bun.",
    ingredients: [ing("Chicken breast, breaded, 5 oz", "1"), ing("Burger or brioche bun", "1"), ing("Lettuce", "1 leaf"), ing("Dill pickle chips", "4"), ing("Mayonnaise or spicy mayo", "1 tbsp"), ing("Fries", "1 portion (see Fries)")],
    method: ["Fry the breaded chicken until golden and a probe in the thickest part reads 165°F (74°C), about 6 to 7 minutes for a 5 oz piece.", "Drain 10 seconds on a rack. Toast the bun.", "Spread mayo on both halves. Build bun, lettuce, chicken, pickles, bun.", "Plate with fries."],
    plating: "Whole sandwich with a pick, fries and a pickle spear.",
    food_safety: [T.poultry, FRY, T.hotHold], allergens: ["Typically: wheat (breading, bun), egg and soy (mayo, bun)", ALL],
    holding: "Cook to order. Keep fried chicken at 135°F or hotter for no more than 10 minutes.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-house-salad", title: "House Salad", category: "Salads", portion: "1 entrée salad",
    summary: "Mixed greens with simple vegetables and a choice of dressing.",
    ingredients: [ing("Mixed greens", "3 oz"), ing("Cherry tomatoes, halved", "5"), ing("Cucumber slices", "6"), ing("Shredded carrot", "2 tbsp"), ing("Red onion, thin sliced", "1 tbsp"), ing("Croutons", "1/4 cup"), ing("Dressing (ranch, vinaigrette)", "2 oz on the side")],
    method: ["Wash and dry the greens in advance and store them at 41°F (5°C) or colder.", "Build in a chilled bowl: greens first, then the vegetables arranged on top.", "Add croutons and serve the dressing on the side unless the ticket says otherwise."],
    plating: "Chilled bowl, dressing in a ramekin.",
    food_safety: [T.coldHold, T.date], allergens: ["Typically: wheat (croutons), egg, milk and soy (dressings)", ALL],
    holding: "Cut tomatoes and leafy greens are cold-held at 41°F or colder.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-caesar-salad", title: "Caesar Salad", category: "Salads", portion: "1 entrée salad",
    summary: "Romaine, Caesar dressing, parmesan and croutons. Add grilled chicken as an upgrade.",
    ingredients: [ing("Romaine, chopped", "4 oz"), ing("Caesar dressing", "2 oz"), ing("Shaved parmesan", "2 tbsp"), ing("Croutons", "1/4 cup"), ing("Grilled chicken breast, sliced (optional add)", "4 oz"), ing("Lemon wedge", "1")],
    method: ["Toss the romaine with the dressing until lightly coated.", "Top with parmesan and croutons. Add the lemon wedge.", "If adding chicken: cook it to 165°F (74°C) in the thickest part, rest, slice, and lay it on top. Chicken cooked ahead is chilled to 41°F and used cold, or reheated to 165°F."],
    plating: "Chilled bowl or wide plate, chicken fanned on top.",
    food_safety: [T.coldHold, T.poultry, T.date], allergens: ["Typically: milk (parmesan), egg and fish (dressing contains anchovy), wheat (croutons)", ALL],
    holding: "Dressings made in-house are date-marked and kept at 41°F or colder.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-cobb-salad", title: "Cobb Salad", category: "Salads", portion: "1 entrée salad",
    summary: "Greens topped with rows of chicken, bacon, egg, tomato, avocado and blue cheese.",
    ingredients: [ing("Mixed greens", "4 oz"), ing("Grilled chicken, diced", "4 oz"), ing("Bacon, crumbled", "2 strips"), ing("Hard-boiled egg, quartered", "1"), ing("Tomato, diced", "1/4 cup"), ing("Avocado, sliced", "1/4"), ing("Blue cheese crumbles", "2 tbsp"), ing("Ranch or vinaigrette", "2 oz on the side")],
    method: ["Put the greens in a wide chilled bowl.", "Arrange chicken, bacon, egg, tomato, avocado and blue cheese in neat rows across the top.", "Serve the dressing on the side."],
    plating: "Wide bowl, ingredients in stripes, dressing in a ramekin.",
    food_safety: [T.poultry, T.bacon, T.coldHold, T.date], allergens: ["Typically: egg, milk (blue cheese, ranch)", ALL],
    holding: "Grilled chicken, cut tomato, cut avocado, boiled eggs and blue cheese stay at 41°F or colder until the salad is built.", notes: ["Starter recipe. Replace with Gravcap's own build."]
  },
  {
    slug: "starter-buffalo-wings", title: "Buffalo Wings", category: "Appetizers", portion: "10 wings",
    summary: "Fried wings tossed in buffalo sauce with celery and ranch or blue cheese.",
    ingredients: [ing("Chicken wings (split)", "10 pieces"), ing("Buffalo sauce", "2 oz"), ing("Celery sticks", "4"), ing("Carrot sticks", "4"), ing("Ranch or blue cheese dressing", "1 ramekin")],
    method: ["Lower the wings into the fryer oil. Fry about 10 to 12 minutes, until a probe in the thickest wing reads 165°F (74°C) and the skin is crisp.", "Drain 10 seconds, put in a bowl, add the sauce and toss until coated.", "Plate with celery, carrot and dressing."],
    plating: "Pile in a paper-lined basket with celery and dressing at the side.",
    food_safety: [T.poultry, FRY, T.coldHold], allergens: ["Typically: milk and egg (dressings), celery. Buffalo sauce may contain butter (milk).", ALL],
    holding: "Cook to order. If fried ahead, hold at 135°F or hotter and re-crisp in the fryer.", notes: ["Starter recipe. Replace with Gravcap's own spec."]
  }
];

export const COOK_CATEGORIES = ["Burgers", "Sandwiches", "Sides", "Soups", "Salads", "Appetizers", "Specials"];
export { src as COOK_SOURCE };

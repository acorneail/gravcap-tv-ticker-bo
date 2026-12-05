// Sample events for EVENT_TICKETS = "sample". Clearly made up: every title starts with "SAMPLE" and every description
// says it isn't real. Dates are relative to today so the list always has upcoming events.
export const SAMPLE_NOTE = "This is a sample event so you can try the events page. It isn't real: nothing is charged and the tickets don't get anyone in.";

export const SAMPLE_EVENTS = [
  {
    key: "trivia", days: 4, start: "19:00", doors: null, end: "21:30", free: true,
    title: "SAMPLE: Trivia Night",
    description: `${SAMPLE_NOTE}\n\nFree to play, no tickets needed. Teams of up to six; bring your own team name.`
  },
  {
    key: "euchre", days: 8, start: "19:00", doors: null, end: "22:00", free: true,
    title: "SAMPLE: Euchre Night",
    description: `${SAMPLE_NOTE}\n\nFree, no tickets needed. Bring a partner or find one here.`
  },
  {
    key: "music", days: 6, start: "20:00", doors: "19:00", end: "23:00", capacity: 120,
    title: "SAMPLE: Live Music Night",
    description: `${SAMPLE_NOTE}\n\nA made-up band for testing. Standing room plus a few reserved seats.`,
    types: [
      { name: "General admission", price_cents: 1500, qty: 100 },
      { name: "Reserved seat", price_cents: 3000, qty: 20, max_per_order: 4 }
    ]
  },
  {
    key: "class", days: 25, start: "14:00", doors: "13:45", end: "16:00", capacity: 24,
    title: "SAMPLE: Brewing Class",
    description: `${SAMPLE_NOTE}\n\nA pretend two-hour class, 24 seats.`,
    types: [{ name: "Seat", price_cents: 4500, qty: 24, max_per_order: 4 }]
  }
];

/** A fake Square tax the owner can pick in sample mode to see how tax shows at checkout. Not a real rate decision. */
export const SAMPLE_TAXES = [{ id: "SAMPLE-TAX-6", name: "Sample tax", percentage: "6", enabled: true, inclusion: "ADDITIVE" }];

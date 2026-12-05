// Prints a new VAPID key pair for phone alerts (web push). Nothing is saved or sent anywhere.
//   npm run vapid
// Then set the three values as Worker secrets (see SETUP.md, "Phone alerts"). Keep the private key secret.
import { generateVapidKeys } from "../src/push.js";

const { publicKey, privateKey } = await generateVapidKeys();
console.log("VAPID_PUBLIC_KEY=" + publicKey);
console.log("VAPID_PRIVATE_KEY=" + privateKey);
console.log("VAPID_SUBJECT=mailto:you@example.com   # a real contact address; push services may use it to reach you");

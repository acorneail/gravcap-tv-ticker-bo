// Shows the "Recipe books" link on the employee page only when this person has a book (bartender or brewer group).
import { api } from "./common.js";

(async () => {
  try {
    const r = await api("/api/recipes/books");
    if (r.books.length) document.getElementById("recipesLink").hidden = false;
  } catch { /* link stays hidden */ }
})();

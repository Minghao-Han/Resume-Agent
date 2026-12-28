/** Light or dark is the user's choice, kept in localStorage and applied as the `dark` class on <html>. */
export const THEME_STORAGE_KEY = "theme";

/** Runs before first paint (inlined in the root layout) so a dark choice never flashes light. */
export const THEME_INIT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export function setDarkMode(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, dark ? "dark" : "light");
  } catch {
    // Private mode or a full disk: the choice still holds for this page load.
  }
}

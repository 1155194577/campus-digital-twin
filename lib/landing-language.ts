export type LandingLanguage = "en" | "zh";

type LandingStorage = { readonly localStorage: Pick<Storage, "getItem" | "setItem"> };

const STORAGE_KEY = "landing-lang";

export function getLandingLanguage(browser: LandingStorage & { navigator: Pick<Navigator, "language"> }): LandingLanguage {
  try {
    const stored = browser.localStorage.getItem(STORAGE_KEY);
    if (stored === "en" || stored === "zh") return stored;
  } catch {
    // Storage can be blocked by browser settings.
  }

  return browser.navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function applyLandingLanguage(root: Pick<HTMLElement, "lang">, browser: LandingStorage, lang: LandingLanguage) {
  const previousLang = root.lang;
  root.lang = lang === "zh" ? "zh-Hant" : "en";

  try {
    browser.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // The language switch still works without persistence.
  }

  return () => { root.lang = previousLang; };
}

/** The project's public addresses, opened in the system browser. */

/** The ERPLibre website: VITE_WEBSITE_URL of the build's .env, else the public site. */
export const WEBSITE_URL: string = import.meta.env.VITE_WEBSITE_URL ?? "https://erplibre.ca";

/** The app's public source repository. */
export const SOURCE_URL = "https://github.com/TechnoLibre/technolibre_home_mobile";

/** The form of a new issue on SOURCE_URL; a `body` query parameter pre-fills it. */
export const NEW_ISSUE_URL = `${SOURCE_URL}/issues/new`;

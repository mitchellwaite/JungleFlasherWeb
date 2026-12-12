import { version } from '../../package.json';

/** The program's name where the original names itself ("JungleFlasherEx"). */
export const APP_NAME = 'JungleFlasherWeb';

/** Its version where the original names its own ("0.1.97"). */
export const APP_VERSION: string = version;

/**
 * The main window's caption. The original's is Form1's Text, "JungleFlasherEx 0.1.97 Beta"; this is the
 * plan's proposal (docs/PLAN.md, open question 1), still to be confirmed.
 */
export const APP_TITLE = `${APP_NAME} ${APP_VERSION}`;

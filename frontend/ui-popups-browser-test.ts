/** Run with `just test-browser-files ui-popups-browser-test.ts ui-popups-webkit-browser-test.ts`. */
import { chromium } from 'playwright';
import { checkPopups } from './ui-popups-checks';

await checkPopups(chromium);

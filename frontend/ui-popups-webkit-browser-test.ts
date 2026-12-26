/** `ui-popups-browser-test.ts` in WebKit. */
import { webkit } from 'playwright';
import { checkPopups } from './ui-popups-checks';

await checkPopups(webkit);

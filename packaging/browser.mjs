// The browser the screenshot and icon scripts drive without a window: Microsoft
// Edge, which every Windows computer has, or Google Chrome.

import fs from 'node:fs';

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export function findBrowser() {
  const found = BROWSERS.find(p => fs.existsSync(p));
  if (!found) throw new Error('Needs Microsoft Edge or Google Chrome');
  return found;
}

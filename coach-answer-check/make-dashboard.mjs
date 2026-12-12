// Builds test-dashboard.html from dashboard.template.html and the rules in answerCheck.mjs.
// The rules go in as a plain script so the page opens by double-click, with no server and no internet.
// Run after changing the rules:  node make-dashboard.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(join(here, 'answerCheck.mjs'), 'utf8').replace(/^export /gm, '');
if (/<\/script/i.test(rules)) throw new Error('the rules must not contain a closing script tag');
const page = readFileSync(join(here, 'dashboard.template.html'), 'utf8').replace('/*__ANSWERCHECK__*/', () => rules);
writeFileSync(join(here, 'test-dashboard.html'), page);
console.log('wrote test-dashboard.html');

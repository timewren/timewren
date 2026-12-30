// Gemmer kildekortet ved siden af den færdige app, så fejl fra netop det byg kan læses senere.
// Brug: node scripts/save-source-map.mjs <kildekort> <bundle> <mål>
//
// React Natives samlede kort mangler Sentrys debug-id. Det ligger i bundlen og er det, fejlrapporten henviser til.
import { readFileSync, writeFileSync } from 'node:fs';

const DEBUG_ID = /sentry-dbid-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/g;

const [mapPath, bundlePath, outPath] = process.argv.slice(2);
if (!outPath)
  throw new Error('Brug: save-source-map.mjs <kildekort> <bundle> <mål>');

const ids = new Set(Array.from(readFileSync(bundlePath, 'latin1').matchAll(DEBUG_ID), match => match[1]));
if (ids.size !== 1)
  throw new Error(`Ventede ét debug-id i ${bundlePath}, fandt ${ids.size}.`);

const [debugId] = ids;
const map = JSON.parse(readFileSync(mapPath, 'utf8'));
if (!map.mappings || !map.sources?.length)
  throw new Error(`${mapPath} er ikke et kildekort.`);
const mapId = map.debugId ?? map.debug_id;
if (mapId && mapId !== debugId)
  throw new Error('Kildekortet hører til et andet byg.');

writeFileSync(outPath, JSON.stringify({ ...map, debugId, debug_id: debugId }));
console.log(`Kildekort gemt: ${outPath} (debug-id ${debugId})`);

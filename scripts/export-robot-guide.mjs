import { mkdirSync, writeFileSync } from 'node:fs';
import { configurationGuideMarkdown, robotExamplesCsv } from '../shared/robot-guide.ts';

mkdirSync('docs',{recursive:true});
writeFileSync('docs/GUIA_CSV.md',configurationGuideMarkdown(),'utf8');
writeFileSync('docs/robots-normales-ejemplos.csv','\uFEFF'+robotExamplesCsv('single'),'utf8');
writeFileSync('docs/robots-repeticion-ejemplos.csv','\uFEFF'+robotExamplesCsv('repeat'),'utf8');
console.log('Generated the CSV guide and both example files from the same definitions used by the app.');

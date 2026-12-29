import {installed} from './update.mjs';
await import('./app-'+installed(import.meta.dirname)+'/starbridge.mjs');

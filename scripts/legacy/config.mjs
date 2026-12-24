import { mkdirSync } from 'node:fs';
import { fileURLToPath, URL as FileURL } from 'node:url';

export const FIX = fileURLToPath(new FileURL('../../fixtures', import.meta.url));
export const SHOTS = fileURLToPath(new FileURL('../../artifacts/screenshots', import.meta.url));
export const EDGE = process.env.AIER_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
export const URL = process.env.AIER_URL || 'http://127.0.0.1:4174/';

mkdirSync(SHOTS, { recursive: true });

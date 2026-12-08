// everything the game keeps in the browser's localStorage besides the idle save (idle.js) and the
// battle save: settings, commander profile, cheat panel values, quick-win count and "seen" flags.
// every read / write is wrapped: private mode or a full disk just means "not saved"

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not saved */ } };

// settings: uiSize = interface size multiplier (0.85 / 1 / 1.2),
// figures = foglet look (polished = classic default, faces, worn = battle-worn)
const settingsKey = 'frontlines.settings';
export const settings = { uiSize: 1, ...read(settingsKey) };
export function saveSettings() { write(settingsKey, settings); }

// commander profile: your colour, troop style and building style
const profileKey = 'frontlines.profile';
export const profile = { color: 0, troops: 'soldier', buildings: 'classic', ...read(profileKey) };
let onProfile = () => {};
export function onProfileSaved(fn) { onProfile = fn; }   // main.js refreshes the menu bands
export function saveProfile() { write(profileKey, profile); onProfile(); }

// desktop tune panel values
const cheatKey = 'fogtide.cheats';
export const cheats = { power: 1, clock: 1, autoWin: false, ...read(cheatKey) };
export function saveCheats() { write(cheatKey, cheats); }

// quick battle win count
const winsKey = 'frontlines.quickwins';
export function quickWins() { try { return +localStorage.getItem(winsKey) || 0; } catch { return 0; } }
export function addQuickWin() { try { localStorage.setItem(winsKey, quickWins() + 1); } catch { /* storage blocked */ } }

// one-time flags
export const flagKeys = { intro: 'fogtide.introSeen', tutorial: 'frontlines.tutorial', campaignTutorial: 'fogtide.campaignTutorial' };
export function flagGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
export function flagSet(key) { try { localStorage.setItem(key, '1'); } catch { /* not saved */ } }

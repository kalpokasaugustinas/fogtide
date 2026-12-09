// dev / test helpers: the test buttons (fill, win) and the window.__fl hooks that tools/*.py drive
import { rules } from './config.js?v=201';
import { cam, setCam, pinBoost } from './battleinput.js?v=201';
import { campaign, cv, getCmap, cmapGo } from './campaignui.js?v=201';
import { idle, floodSkip, getNextPrep, applyCheats, clearIdleBattle, lightObelisks, saveIdleBattle, startIdle } from './idleui.js?v=201';
import { buyUpgrade } from './shopui.js?v=201';
import { audioState, audioFiles } from './audio.js?v=201';
import { cheats } from './profile.js?v=201';
import { tuneChanges } from './tune.js?v=201';
import { getNextMap, workerInfo } from './mapprep.js?v=201';

const $ = (id) => document.getElementById(id);
let d = null;   // what main.js owns (getters), set by initDevTools

// test: instant win. every bot tile (with its foglets) becomes yours and bot armies vanish; the
// next sim step sees no bots left and ends the battle as won (conquest goes on to the perk card)
export function testWin() {
  const battle = d.battle;
  if (!battle || battle.state !== 'running') return;
  for (const s of battle.segs) if (s.owner > 0) s.owner = 0;
  battle.armies = battle.armies.filter((a) => a.owner === 0);
  for (const f of battle.factions) if (f.id > 0) f.reserve = 0;
  battle.version++;
  battle.updateGrowth();
  battle.step(rules.step);   // ends it now, even while paused
}

export function initDevTools(deps) {
  d = deps;
  // test buttons (fill, win): hidden unless the url has ?test, or on localhost
  if (!/[?&]test(=|&|$)/.test(location.search) && !/^(localhost|127\.)/.test(location.hostname)) for (const id of ['test-fill', 'test-win']) $(id).classList.add('hidden');
  // fill every tile you own to its cap (capital too)
  $('test-fill').onclick = () => {
    if (!d.battle) return;
    for (const s of d.battle.segs) if (s.owner === 0) s.troops = s.cap;
    d.flash('🧪 Your tiles are full');
  };
  $('test-win').onclick = () => testWin();
  window.__fl = {
    pinBoost, setCam, cmapGo, cheats, applyCheats, tuneChanges, lightObelisks, saveIdleBattle, campaign, startIdle, buyUpgrade, audioState, audioFiles, testWin,
    cview: cv,
    startSkirmish: (...a) => d.startSkirmish(...a), startBattle: (...a) => d.startBattle(...a), startExpedition: (...a) => d.startExpedition(...a),
    setSpeed: (...a) => d.setSpeed(...a), endTutor: (...a) => d.endTutor(...a), nextTutor: (...a) => d.nextTutor(...a),
    get cam() { return { ...cam }; },
    get zooming() { return d.zooming; },
    get menuView() { return d.mv; },
    get cmap() { return getCmap(); },
    get nextMap() { return getNextMap(); },
    get mapWorkerInfo() { return workerInfo(); },
    get tutor() { return d.tutor; },
    get expedition() { return d.expedition; },
    get idle() { return idle; },
    get nextPrep() { return getNextPrep(); },
    get battle() { return d.battle; },
    get selected() { return d.selected; },
    get view() { return d.bv; },
    skipFlood: () => floodSkip?.(),
    finishCampaign: () => { clearIdleBattle(); const r = idle.endCampaign(); idle.save(); return r; },
    fogRise: () => d.fogRise(),
    skipCountdown: () => d.skipCountdown(),
  };
}

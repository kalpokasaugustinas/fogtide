// end cards: stats / score / board html, the shared card chrome (stars, count-up numbers), battle end
// (quick, campaign, tutorial) and conquest stage end (perk pick). state comes from main.js through initEndCard
import { rules, buildings } from './config.js?v=195';
import { fmtBig } from './idle.js?v=195';
import { Expedition, stages } from './expedition.js?v=195';
import { track } from './analytics.js?v=195';
import { sfx, setTrack } from './audio.js?v=195';
import { campaign, setPicked } from './campaignui.js?v=195';
import { autoAdvance, endIdleStage } from './idleui.js?v=195';
import { addQuickWin } from './profile.js?v=195';

const $ = (id) => document.getElementById(id);
let d = null;
export function initEndCard(deps) { d = deps; }

// game time shown as real minutes:seconds at speed x1 (the sim runs at rules.timeScale)
export const fmtTime = (g) => { const t = g / rules.timeScale; return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };

// stats grid for end screens: fights, economy, territory, buildings by type
// conquest score box: this stage's points by part, the run total; at the end of a run (saved =
// saveRun result) the rank and the top 5 runs with this one highlighted
export function scoreHtml(gain, saved = null) {
  const part = (label, v) => (v ? `<span>${label} <b>+${v.toLocaleString()}</b></span>` : '');
  let h = `<div class="score-box"><div class="score-total">🏅 <b data-n="${d.expedition.points}">0</b> points`
    + (saved?.rank ? ` · <b>#${saved.rank}</b> of your runs` : '') + `</div><div class="score-parts">`
    + part('clear', gain.clear) + part('★ stars', gain.stars) + part('⏱️ speed', gain.speed) + part('🗡️ kills', gain.kills) + '</div>';
  if (saved) h += boardHtml(saved.runs.slice(0, 5), saved.run.id);
  return h + '</div>';
}
// table of runs (rank, points, stage reached, time, date); mark = id of the row to highlight
export function boardHtml(runs, mark = null) {
  if (!runs.length) return '<p class="hint">No runs yet: play a conquest to get on the board.</p>';
  const rows = runs.map((r, i) => `<tr class="${r.id === mark ? 'me' : ''}"><td>#${i + 1}</td><td><b>${r.points.toLocaleString()}</b></td>`
    + `<td>${r.won ? '🌍 World' : `stage ${r.reached}`}</td><td>${fmtTime(r.secs * rules.timeScale)}</td><td>${r.date}</td></tr>`).join('');
  return `<table class="board"><tr><th></th><th>Points</th><th>Reached</th><th>Time</th><th>Date</th></tr>${rows}</table>`;
}

export function statsHtml(b) {
  const st = b.stats;
  const mine = b.segs.filter((s) => s.owner === 0);
  const blds = Object.entries(buildings).map(([k, v]) => [v.icon, mine.filter((s) => s.building === k).length]).filter(([, c]) => c);
  const cells = [
    ['⏱️', fmtTime(b.time), 'time'], ['🗡️', st.killed, 'killed'], ['💀', st.deaths, 'foglets lost'],
    ['🌱', st.made, 'foglets raised'], ['🏳️', st.captured, 'tiles taken'], ['🏚️', st.lost, 'tiles lost'],
    ['🗺️', `${mine.length} / ${Math.max(st.peak, mine.length)}`, 'tiles held / peak'], ['🏗️', st.built, 'built'], ['📣', st.sent, 'orders'],
  ];
  // numbers count up when the card opens (data-n = final value); tiles pop in one after another
  const val = (v) => (typeof v === 'number' ? `<b data-n="${Math.round(v)}">0</b>` : `<b>${v}</b>`);
  return `<div class="stats">${cells.map(([i, v, l], k) => `<div style="animation-delay:${0.25 + k * 0.05}s"><span>${i}</span>${val(v)}<small>${l}</small></div>`).join('')}</div>`
    + (blds.length ? `<p class="blds">Standing buildings: ${blds.map(([i, c]) => `${i} ${c}`).join(' · ')}</p>` : '');
}

// the whole campaign's stats (lost card, Fog Tide card): run.stats = every year's battle summed
// (idle.addYearStats), foglet counts already at each year's display scale. same tiles as statsHtml
export function campaignStatsHtml(run) {
  const st = run.stats ?? {}, n = (k) => st[k] ?? 0;
  const cells = [
    ['⏱️', fmtTime(run.secs * rules.timeScale), 'time'], ['🏆', run.cleared, 'years won'], ['🗡️', fmtBig(n('killed')), 'killed'],
    ['💀', fmtBig(n('deaths')), 'foglets lost'], ['🌱', fmtBig(n('made')), 'foglets raised'], ['🏳️', n('captured'), 'tiles taken'],
    ['🏚️', n('lost'), 'tiles lost'], ['🏗️', n('built'), 'built'], ['📣', n('sent'), 'orders'],
  ];
  const val = (v) => (typeof v === 'number' ? `<b data-n="${Math.round(v)}">0</b>` : `<b>${v}</b>`);
  return `<div class="stats">${cells.map(([i, v, l], k) => `<div style="animation-delay:${0.25 + k * 0.05}s"><span>${i}</span>${val(v)}<small>${l}</small></div>`).join('')}</div>`;
}

// end card chrome: win/lose look, stars (1 for the win, +1 no tile lost, +1 under 6 minutes),
// then count the stat numbers up
// stars of a won battle: the win, no tile lost, under 6:00 (real time)
export function starsOf(b) { return [true, b.stats.lost === 0, b.time / rules.timeScale < 360]; }

export function showEnd(won, starsFor) {
  autoAdvance();   // full auto: the card moves on by itself
  $('end').classList.toggle('win', won);
  $('end').classList.toggle('lose', !won);
  $('end').classList.remove('fog-lost');   // only the lost-campaign card adds it back (lossCard)
  if (won && starsFor) {
    const got = starsOf(starsFor);
    $('end-stars').innerHTML = got.map((on) => `<span class="${on ? 'on' : ''}">★</span>`).join('');
    $('end-why').textContent = '★ victory · ★ no tile lost · ★ under 6:00';
  } else $('end-stars').innerHTML = $('end-why').textContent = '';
  $('end').classList.remove('hidden');
  const nums = [...$('end').querySelectorAll('[data-n]')], t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0 - 300) / 900), e = k <= 0 ? 0 : 1 - (1 - k) ** 3;
    for (const el of nums) el.textContent = Math.round(+el.dataset.n * e).toLocaleString();
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// the end card's second button is red when it reads 'Withdraw', green otherwise
export function withdrawLook() {
  const w = $('end-continue').textContent === 'Withdraw';
  $('end-continue').classList.toggle('red', w);
  $('end-continue').classList.toggle('green', !w);
}
export function endBattle() {
  const won = d.battle.state === 'won';
  if (d.mode === 'expedition') return endStage(won);
  if (d.mode === 'idle') return endIdleStage(won);
  // regular end card: undo the expedition variants
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = '↻ Retry';
  $('end-continue').classList.remove('hidden');
  if (won && d.mode === 'campaign') { campaign.conquer(d.regionId); setPicked(-1); }
  if (won && d.mode === 'skirmish') addQuickWin();
  track(`${d.mode}-${won ? 'won' : 'lost'}`);
  if (d.mode === 'tutorial') d.markTutorSeen();
  const st = d.battle.stats;
  $('end-title').textContent = won ? (d.mode === 'campaign' ? 'Region conquered!' : d.mode === 'tutorial' ? 'Tutorial complete!' : 'Victory!') : 'Defeated';
  $('end-stats').innerHTML = statsHtml(d.battle);
  // quick battle: always offer a fresh map; campaign: retry only after a loss
  $('end-retry').textContent = d.mode === 'skirmish' ? '▶ Play again' : '↻ Retry';
  $('end-retry').classList.toggle('hidden', won && d.mode !== 'skirmish');
  // quick battle: play again or withdraw to the menu (no 'continue': there is nothing to continue)
  $('end-continue').textContent = d.mode === 'skirmish' ? 'Withdraw' : won ? 'Continue' : 'Menu';
  if (d.mode === 'tutorial') $('end-continue').textContent = d.afterTutor === d.startExpedition ? '▶ Conquest' : d.afterTutor === d.startIdle ? '▶ Campaign' : d.afterTutor ? '▶ Quick battle' : 'Menu';
  withdrawLook();
  showEnd(won, won ? d.battle : null);
  setTrack(won ? 'victory' : 'defeat');
}

// stage over: run lost / world won / collapse into the next capital and pick a perk
export function endStage(won) {
  $('end-perks').innerHTML = '';
  track(`conquest-stage-${d.expedition.stage + 1}-${won ? 'won' : 'lost'}`);
  const last = d.expedition.stage === stages.length - 1;
  const gain = d.expedition.record({ won, stars: won ? starsOf(d.battle).filter(Boolean).length : 0, secs: d.battle.time / rules.timeScale, killed: d.battle.stats.killed });
  if (!won || last) {
    Expedition.clearSave();   // run over
    if (won) d.expedition.collapse(d.battle);
    const reached = won ? stages.length : d.expedition.stage + 1;
    const record = d.expedition.saveBest(reached);
    $('end-title').textContent = won ? 'The world is yours!' : 'Conquest over';
    const total = d.expedition.time + (won ? 0 : d.battle.time), saved = d.expedition.saveRun(reached, won, total / rules.timeScale);
    $('end-stats').innerHTML = `<p class="next-up">Reached stage ${reached} · total time ${fmtTime(total)}${record ? ' · 🏆 new best' : ''}</p>`
      + scoreHtml(gain, saved) + statsHtml(d.battle);
    $('end-retry').textContent = '▶ New conquest';
    $('end-retry').classList.remove('hidden');
    $('end-continue').textContent = 'Withdraw';
    withdrawLook();
    $('end-continue').classList.remove('hidden');
    showEnd(won, won ? d.battle : null);
    setTrack(won ? 'victory' : 'defeat');
    return;
  }
  const from = d.expedition.current, sum = d.expedition.collapse(d.battle), b = sum.bonus, pc = (v) => `+${Math.round(v * 100)}%`;
  const share = (k, label, eff) => (k ? `<li>${label}: ${k}/${sum.segments} → ${eff}</li>` : '');
  $('end-title').textContent = `${from.name} conquered!`;
  $('end-stats').innerHTML = statsHtml(d.battle) + `<div class="carry-box">Your ${sum.segments} tiles become one capital with <b>${sum.troops.toLocaleString()}</b> people.
    <ul class="carry">
      ${share(sum.farms, '🌾 Farms', pc(b.growth) + ' growth')}${share(sum.hosp, '➕ Hospitals', pc(b.hosp) + ' neighbour growth')}
      ${share(sum.labs, '🔬 Labs', pc(b.lab) + ' growth everywhere')}${share(sum.forts, '🛡️ Forts', pc(b.def) + ' defense')}
      ${share(sum.barracks, '⚔️ Barracks', pc(b.atk) + ' attack')}
    </ul></div>${scoreHtml(gain)}<p class="next-up">Next: ${d.expedition.current.name} · pick a perk</p>`;
  for (const p of d.expedition.choices()) {
    const btn = document.createElement('button');
    btn.className = 'perk';
    btn.innerHTML = `<span class="ico">${p.icon}</span><span><b>${p.name}</b><br><small>${p.desc}</small></span>`;
    btn.onclick = () => {
      if ($('end-perks').classList.contains('chosen')) return;   // one pick only
      d.expedition.perks.push(p.id);
      sfx.perk();
      $('end-perks').classList.add('chosen');
      for (const b of $('end-perks').children) b.classList.add(b === btn ? 'picked' : 'dropped');
      // sparks fly out of the picked card in a ring
      for (let i = 0; i < 16; i++) {
        const sp = document.createElement('i');
        sp.className = 'perk-spark';
        sp.style.setProperty('--a', `${(i / 16) * 360 + Math.random() * 12}deg`);
        sp.style.setProperty('--d', `${70 + Math.random() * 50}px`);
        btn.appendChild(sp);
      }
      setTimeout(() => { $('end').classList.add('hidden'); $('end-perks').classList.remove('chosen'); d.zoomOut(); }, 750);
    };
    $('end-perks').appendChild(btn);
  }
  $('end-retry').classList.add('hidden');
  $('end-continue').classList.add('hidden');
  showEnd(true, d.battle);
  setTrack('victory');
  d.preloadMap(d.expedition.setup());
}

'use strict';

// The quiz lives in sums.js (loaded before this file).
const Quiz = (typeof module !== 'undefined' && module.exports) ? require('./sums.js') : window.Sums;

// ===== Tunables (one place to retune the whole game) =====
const MUTE_KEY = 'space-maths-muted';  // localStorage: sound on/off

const BEST_KEY = 'space-maths-best-';   // localStorage: shortest win, + difficulty

const ARENA = { w: 400, h: 640 };  // play field: an upright rectangle, scaled to fit the screen
const MAX_LEVEL = 10;              // the boss level
const MAX_POWER = 3;               // how many times one power can be picked

// Base hero stats. `damage` is seeded from the equipped weapon in freshGame.
const PLAYER_BASE = { maxHp: 100, fireRate: 2, moveSpeed: 180, projectiles: 1, radius: 20 };

const GEM_XP = 1;                  // XP per chip a kill drops
const ENEMY_TOUCH_DAMAGE = 6;      // HP lost when an enemy reaches you
const ENEMY_HIT_COOLDOWN = 1;      // seconds of i-frames after a touch

const PROJECTILE_SPEED = 380;      // px/sec
const PROJECTILE_RADIUS = 6;
const PROJECTILE_LIFE = 1.6;       // seconds before a shot fizzles

const SHAKE_ON_HIT = 0.25;         // seconds of screen shake on a player hit
const POP_TIME = 0.18;             // hero squash/stretch duration

const SPAWN_BASE = 1.3;            // seconds between spawns at t=0
const SPAWN_MIN = 0.55;            // fastest the swarm can spawn
const SPAWN_RAMP = 0.006;          // spawn interval shed per second survived

const PICKUP_CHANCE = { snack: 0.04, magnet: 0.02 }; // for each beaten alien
const SNACK_HEAL = 25;
const MAGNET_SPEED = 700;          // how fast crystals fly to you

const SHIELD = [                   // one row per shield level
  { radius: 50, damage: 8 },       // damage is per second
  { radius: 60, damage: 14 },
  { radius: 70, damage: 20 },
];

const BOSS = {
  hp: 4500, speed: 35, radius: 44, touch: 12, color: '#f0505a',
  chaseTime: 4, flashTime: 0.7, dashTime: 0.5, dashSpeed: 220, // seconds and speed
  helperEvery: 2.5,                // seconds between small aliens in the boss fight
};

// ===== Aliens, weapon and powers (one row for each) =====
// Add a row to add an alien or a power: the game picks it up by itself.

// Enemies. behavior ∈ chase | zigzag | splitter (fromLevel: when it first comes).
const ENEMIES = {
  chaser:   { id: 'chaser',   hp: 20, speed: 60, behavior: 'chase',    color: '#4fc96b', fromLevel: 1 },
  zigzag:   { id: 'zigzag',   hp: 25, speed: 65, behavior: 'zigzag',   color: '#ff6fb1', fromLevel: 3 },
  splitter: { id: 'splitter', hp: 40, speed: 40, behavior: 'splitter', color: '#ffa53d', fromLevel: 6 },
};

// Weapons (auto-fire). pattern ∈ straight | spread | boomerang (engine supports all
// three; this game uses `blaster`, straight). cadence multiplies the hero fireRate.
const WEAPONS = {
  blaster: { id: 'blaster', pattern: 'straight', damage: 10, cadence: 1 },
};

// Powers (level-up cards). `name` and `flavor` are the words on the card; `apply` changes the run.
const UPGRADES = {
  power: { id: 'power', icon: '💥', name: 'Stronger shots', flavor: 'Each shot hurts more.', apply: (s) => { s.player.damage += 5; } },
  rapid: { id: 'rapid', icon: '⚡', name: 'Faster shots',   flavor: 'Shoot more often.',     apply: (s) => { s.player.fireRate += 0.6; } },
  multi: { id: 'multi', icon: '✨', name: 'More shots',     flavor: 'One more shot each time.', apply: (s) => { s.player.projectiles += 1; } },
  boots: { id: 'boots', icon: '🚀', name: 'Rocket boots',   flavor: 'Fly faster.',           apply: (s) => { s.player.moveSpeed += 36; } },
  health: { id: 'health', icon: '💚', name: 'Bigger health', flavor: 'More health, and heal some now.', apply: (s) => { s.player.maxHp += 25; s.player.hp += 25; } },
  shield: { id: 'shield', icon: '🔵', name: 'Energy shield', flavor: 'A ring that hurts aliens near you.', apply: (s) => { s.player.shield += 1; } },
};

// ===== Pure helpers: clamp + collision/distance math =====
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

// Squared distance — cheaper than hypot when you only need to compare.
function dist2(ax, ay, bx, by) {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
}

// Do two circles overlap or touch? (radii sum compared in squared space)
function circleHit(ax, ay, ar, bx, by, br) {
  const r = ar + br;
  return dist2(ax, ay, bx, by) <= r * r;
}

// The enemy closest to (x, y), or null if the swarm is empty. Drives auto-fire aim.
function nearestEnemy(x, y, enemies) {
  let best = null, bestD = Infinity;
  for (const e of enemies) {
    const d = dist2(x, y, e.x, e.y);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

// ===== Progression: XP → level =====
// XP needed to advance FROM `level` to the next. Gentle, predictable ramp.
function xpForLevel(level) {
  return 7 + (level - 1) * 5;
}

// Add XP to `state` (which carries level/xp/xpToNext), rolling over as many
// level-ups as the amount earns. Mutates state; returns the count of levels gained.
function applyXp(state, amount) {
  state.xp += amount;
  let gained = 0;
  while (state.level < MAX_LEVEL && state.xp >= state.xpToNext) {
    state.xp -= state.xpToNext;
    state.level += 1;
    state.xpToNext = xpForLevel(state.level);
    gained += 1;
  }
  if (state.level >= MAX_LEVEL) state.xp = 0; // crystals no longer count at the top level
  return gained;
}

// ===== Difficulty ramp =====
// Seconds between enemy spawns — shrinks the longer you survive, down to a floor.
function spawnInterval(time) {
  return Math.max(SPAWN_MIN, SPAWN_BASE - time * SPAWN_RAMP);
}

// ===== Small formatting helper (pure) =====
function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
}

// ===== Firing & aim (pure) =====
// Unit vector from (x,y) toward (tx,ty), scaled by `speed` → {vx,vy}. (0,0) if identical.
function steer(x, y, tx, ty, speed) {
  const dx = tx - x, dy = ty - y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { vx: 0, vy: 0 };
  return { vx: (dx / len) * speed, vy: (dy / len) * speed };
}

// Build one volley of projectiles from `player` toward (tx,ty) using `weapon`.
// straight = aimed shot(s) (× player.projectiles, lightly fanned); spread = a 3-shot
// fan; boomerang = an aimed shot flagged to return. Pure — the caller pushes them.
function spawnProjectiles(player, weapon, tx, ty) {
  const base = steer(player.x, player.y, tx, ty, PROJECTILE_SPEED);
  const baseAngle = (base.vx === 0 && base.vy === 0) ? 0 : Math.atan2(base.vy, base.vx);
  const mk = (angle, extra) => Object.assign({
    x: player.x, y: player.y,
    vx: Math.cos(angle) * PROJECTILE_SPEED,
    vy: Math.sin(angle) * PROJECTILE_SPEED,
    damage: player.damage, radius: PROJECTILE_RADIUS, life: PROJECTILE_LIFE,
    weaponId: weapon.id,
  }, extra || {});
  const shots = [];
  if (weapon.pattern === 'spread') {
    for (const off of [-0.25, 0, 0.25]) shots.push(mk(baseAngle + off));
  } else if (weapon.pattern === 'boomerang') {
    shots.push(mk(baseAngle, { boomerang: true, age: 0 }));
  } else { // straight (default)
    const n = Math.max(1, player.projectiles | 0);
    for (let i = 0; i < n; i++) {
      const off = (n === 1) ? 0 : (i / (n - 1) - 0.5) * 0.3;
      shots.push(mk(baseAngle + off));
    }
  }
  return shots;
}

// ===== Sum, then power (pure) =====
// Up to 3 different powers that are not full yet.
function offerUpgrades(state, rng) {
  const r = rng || Math.random;
  const pool = Object.keys(UPGRADES).filter((id) => (state.powers[id] || 0) < MAX_POWER);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 3);
}

// Put a new sum on the screen.
function nextSum(state) {
  state.sum = Quiz.makeSum(state.difficulty, Math.random, state.sum && state.sum.text);
  state.sumWrong = false;
  state.status = 'sum';
}

// The run opens with one sum and one power.
function startRun(state) {
  state.pendingLevels = 1;
  nextSum(state);
}

// Right answer: go and pick a power. Wrong answer: stay, show the right one, lose nothing.
function answerSum(state, value) {
  if (state.status !== 'sum' || state.sumWrong) return false;
  if (value !== state.sum.answer) {
    state.sumWrong = true;
    state._wrong = true;
    return false;
  }
  state._right = true;
  state.offered = offerUpgrades(state);
  if (state.offered.length > 0) state.status = 'power';
  else finishLevel(state); // every power is full
  return true;
}

// Apply the chosen power. Returns false if it is not on offer.
function chooseUpgrade(state, id) {
  const up = UPGRADES[id];
  if (!up || state.status !== 'power') return false;
  up.apply(state);
  state.powers[id] = (state.powers[id] || 0) + 1;
  finishLevel(state);
  return true;
}

// One level is paid for: another sum if more are owed, otherwise back to the fight.
function finishLevel(state) {
  state.pendingLevels -= 1;
  if (state.pendingLevels > 0) { nextSum(state); return; }
  state.status = 'playing';
  if (state.level >= MAX_LEVEL && !state.boss) spawnBoss(state);
}

// ===== State factory (ONE game-state object) =====
// A fresh run. The hero's `damage` starts from the weapon, so the power-ups have a base to grow.
function freshGame(difficulty) {
  const weapon = WEAPONS.blaster;
  const player = Object.assign({}, PLAYER_BASE, {
    x: ARENA.w / 2, y: ARENA.h / 2,
    hp: PLAYER_BASE.maxHp, damage: weapon.damage, weaponId: weapon.id,
    pop: 0, invuln: 0, aim: 0, shield: 0,
  });
  return {
    status: 'start', difficulty: difficulty || 'easy', time: 0,
    level: 1, xp: 0, xpToNext: xpForLevel(1),
    player,
    enemies: [], projectiles: [], gems: [], pickups: [], particles: [], floaters: [],
    boss: null, newBest: false,
    shake: 0, spawnTimer: spawnInterval(0), fireTimer: 0,
    powers: {}, offered: [], pendingLevels: 0, sum: null, sumWrong: false,
  };
}

// ===== Engine: spawning, kills, juice data, level-up, game over =====
// Spawn one enemy from the ENEMIES pool just outside a random edge. Pure data push;
// `rng` is injectable for tests. The spawn director (in update) sets the cadence.
function spawnEnemy(state, rng) {
  const r = rng || Math.random;
  const ids = Object.keys(ENEMIES).filter((id) => ENEMIES[id].fromLevel <= state.level);
  const def = ENEMIES[ids[Math.floor(r() * ids.length)]];
  const edge = Math.floor(r() * 4);
  let x, y;
  if (edge === 0) { x = r() * ARENA.w; y = -20; }
  else if (edge === 1) { x = ARENA.w + 20; y = r() * ARENA.h; }
  else if (edge === 2) { x = r() * ARENA.w; y = ARENA.h + 20; }
  else { x = -20; y = r() * ARENA.h; }
  state.enemies.push({
    id: def.id, color: def.color, behavior: def.behavior,
    x, y, hp: def.hp, maxHp: def.hp, speed: def.speed,
    xp: def.xp || GEM_XP, radius: 20, age: 0, split: def.behavior === 'splitter',
  });
}

// A beaten alien drops a crystal, and a splitter
// breaks into two smaller aliens that do not split again. Beating the boss wins.
function killEnemy(state, e) {
  if (e === state.boss) { win(state); return; }
  rollPickup(state, e.x, e.y);
  // crystals only matter until the boss comes
  if (state.level < MAX_LEVEL) state.gems.push({ x: e.x, y: e.y, value: e.xp || GEM_XP, radius: 10, age: 0 });
  spawnBurst(state, e.x, e.y, e.color);
  state._kill = true;
  if (e.split) {
    const childHp = Math.max(1, Math.round(e.maxHp / 2));
    for (let i = 0; i < 2; i++) {
      state.enemies.push({
        id: e.id, color: e.color, behavior: 'chase',
        x: e.x + (i ? 14 : -14), y: e.y, hp: childHp, maxHp: childHp,
        speed: e.speed * 1.2, xp: e.xp, radius: 14, age: 0, split: false,
      });
    }
  }
}

// Sometimes a beaten alien drops a snack or a magnet.
function rollPickup(state, x, y, rng) {
  const roll = (rng || Math.random)();
  let kind = null;
  if (roll < PICKUP_CHANCE.snack) kind = 'snack';
  else if (roll < PICKUP_CHANCE.snack + PICKUP_CHANCE.magnet) kind = 'magnet';
  if (kind) state.pickups.push({ kind, x: clamp(x, 16, ARENA.w - 16), y: clamp(y, 16, ARENA.h - 16), radius: 14 });
}

// The giant alien comes in from the top. Small aliens and crystals leave first.
function spawnBoss(state) {
  for (const e of state.enemies) spawnBurst(state, e.x, e.y, e.color);
  state.enemies = []; state.projectiles = []; state.gems = [];
  state.boss = {
    id: 'boss', color: BOSS.color, behavior: 'boss',
    x: ARENA.w / 2, y: -BOSS.radius, hp: BOSS.hp, maxHp: BOSS.hp, speed: BOSS.speed,
    touch: BOSS.touch, radius: BOSS.radius, age: 0,
    phase: 'chase', phaseLeft: BOSS.chaseTime, dashX: 0, dashY: 0,
  };
  state.enemies.push(state.boss);
  state.spawnTimer = BOSS.helperEvery;
  spawnFloater(state, ARENA.w / 2, ARENA.h * 0.3, 'BOSS!', 'big');
  state._boss = true;
}

// Chase slowly, flash as a warning, then dash. The dash direction is fixed when
// the flash starts, so a player who moves can dodge it.
function moveBoss(state, b, dt) {
  const p = state.player;
  b.phaseLeft -= dt;
  if (b.phaseLeft <= 0) {
    if (b.phase === 'chase') {
      const dash = steer(b.x, b.y, p.x, p.y, BOSS.dashSpeed);
      b.dashX = dash.vx; b.dashY = dash.vy;
      b.phase = 'flash'; b.phaseLeft = BOSS.flashTime;
    } else if (b.phase === 'flash') { b.phase = 'dash'; b.phaseLeft = BOSS.dashTime; }
    else { b.phase = 'chase'; b.phaseLeft = BOSS.chaseTime; }
  }
  if (b.phase === 'chase') {
    const v = steer(b.x, b.y, p.x, p.y, b.speed);
    b.x += v.vx * dt; b.y += v.vy * dt;
  } else if (b.phase === 'dash') {
    b.x = clamp(b.x + b.dashX * dt, b.radius, ARENA.w - b.radius);
    b.y = clamp(b.y + b.dashY * dt, b.radius, ARENA.h - b.radius);
  }
}

// ===== Best time: the shortest win, one for each difficulty =====
function betterBest(prev, time) {
  const t = Math.floor(time);
  return prev === null ? t : Math.min(prev, t);
}
function loadBest(difficulty) {
  try {
    const n = Number(localStorage.getItem(BEST_KEY + difficulty));
    return n > 0 ? n : null;
  } catch (e) { return null; } // nothing can be saved here: play on without it
}
function saveBest(difficulty, time) {
  try { localStorage.setItem(BEST_KEY + difficulty, String(time)); } catch (e) {}
}

function win(state) {
  const before = loadBest(state.difficulty);
  state.best = betterBest(before, state.time);
  state.newBest = state.best !== before;
  if (state.newBest) saveBest(state.difficulty, state.best);
  state.status = 'won';
  state._won = true;
}

// A floating number (real damage or +N XP). Plain data; the renderer draws + ages it.
function spawnFloater(state, x, y, text, kind) {
  state.floaters.push({ x, y, text, kind: kind || 'dmg', age: 0, life: kind === 'big' ? 1.8 : 0.9 });
}

// Little squares that fly out when an alien is beaten. Plain data only.
function spawnBurst(state, x, y, color) {
  for (let i = 0; i < 7; i++) {
    const ang = (Math.PI * 2 * i) / 7 + (Math.random() * 0.5);
    const spd = 60 + Math.random() * 80;
    state.particles.push({
      x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
      color: i % 2 ? color : '#ffffff', age: 0, life: 0.6,
    });
  }
}

// Pause the run for the quiz. Two levels at once mean two sums and two powers.
function levelUp(state, levels) {
  state.pendingLevels = levels;
  state.player.pop = POP_TIME;
  state._levelup = true;
  nextSum(state);
}

function gameOver(state) {
  state.status = 'over';
  state._over = true;
}

// ===== Engine: the simulation step =====
// Advance the whole game by `dt` seconds. `input` is a movement vector {x,y} in
// roughly [-1,1] (the DOM layer builds it from the keys held). Runs only while
// playing. Sets one-shot `_event` flags the audio layer consumes + clears each frame.
function update(state, dt, input) {
  if (state.status !== 'playing') return;
  const p = state.player;
  const mv = input || { x: 0, y: 0 };

  state.time += dt;
  if (p.pop > 0) p.pop = Math.max(0, p.pop - dt);
  if (p.invuln > 0) p.invuln = Math.max(0, p.invuln - dt);
  if (state.shake > 0) state.shake = Math.max(0, state.shake - dt);

  // age + cull the juice layers (plain data; the renderer just reads them)
  for (const f of state.floaters) { f.age += dt; f.y -= 22 * dt; }
  state.floaters = state.floaters.filter((f) => f.age < f.life);
  for (const t of state.particles) { t.age += dt; t.x += t.vx * dt; t.y += t.vy * dt; t.vy += 120 * dt; }
  state.particles = state.particles.filter((t) => t.age < t.life);
  for (const gm of state.gems) gm.age += dt;

  // --- move the hero (normalized so diagonals aren't faster) ---
  if (mv.x || mv.y) {
    const len = Math.hypot(mv.x, mv.y);
    p.x = clamp(p.x + (mv.x / len) * p.moveSpeed * dt, p.radius, ARENA.w - p.radius);
    p.y = clamp(p.y + (mv.y / len) * p.moveSpeed * dt, p.radius, ARENA.h - p.radius);
  }

  // --- spawn director ---
  state.spawnTimer -= dt;
  if (state.spawnTimer <= 0 || state.enemies.length === 0) {
    spawnEnemy(state);
    state.spawnTimer = state.boss ? BOSS.helperEvery : spawnInterval(state.time);
  }

  // --- auto-fire at the nearest enemy ---
  const weapon = WEAPONS[p.weaponId];
  const target = nearestEnemy(p.x, p.y, state.enemies);
  if (target) {
    p.aim = Math.atan2(target.y - p.y, target.x - p.x);
    state.fireTimer -= dt;
    if (state.fireTimer <= 0) {
      for (const shot of spawnProjectiles(p, weapon, target.x, target.y)) state.projectiles.push(shot);
      state.fireTimer = 1 / (p.fireRate * (weapon.cadence || 1));
      p.pop = POP_TIME;
      state._fired = true;
    }
  }

  // --- move enemies by behavior ---
  for (const e of state.enemies) {
    e.age += dt;
    if (e === state.boss) { moveBoss(state, e, dt); continue; }
    const s = steer(e.x, e.y, p.x, p.y, e.speed);
    let vx = s.vx, vy = s.vy;
    if (e.behavior === 'zigzag') {
      const perp = Math.atan2(vy, vx) + Math.PI / 2;
      const wob = Math.sin(e.age * 6) * e.speed * 0.6;
      vx += Math.cos(perp) * wob; vy += Math.sin(perp) * wob;
    }
    e.x += vx * dt; e.y += vy * dt;
  }

  // --- move projectiles (boomerangs reverse once at half-life) ---
  for (const pr of state.projectiles) {
    pr.life -= dt;
    if (pr.boomerang) {
      pr.age += dt;
      if (pr.age > PROJECTILE_LIFE / 2) { pr.vx *= -1; pr.vy *= -1; pr.boomerang = false; }
    }
    pr.x += pr.vx * dt; pr.y += pr.vy * dt;
  }
  state.projectiles = state.projectiles.filter((pr) =>
    pr.life > 0 && pr.x > -40 && pr.x < ARENA.w + 40 && pr.y > -40 && pr.y < ARENA.h + 40);

  // --- projectile → enemy ---
  for (const pr of state.projectiles) {
    for (const e of state.enemies) {
      if (e.hp <= 0) continue;
      if (circleHit(pr.x, pr.y, pr.radius, e.x, e.y, e.radius)) {
        e.hp -= pr.damage;
        pr.life = 0;
        spawnFloater(state, e.x, e.y, String(pr.damage), 'dmg');
        state._hit = true;
        if (e.hp <= 0) killEnemy(state, e);
        if (state.status === 'won') return;
        break;
      }
    }
  }
  state.projectiles = state.projectiles.filter((pr) => pr.life > 0);
  state.enemies = state.enemies.filter((e) => e.hp > 0);

  // --- energy shield → enemies near the hero ---
  if (p.shield > 0) {
    const ring = SHIELD[p.shield - 1];
    for (const e of state.enemies.slice()) {
      if (!circleHit(p.x, p.y, ring.radius, e.x, e.y, e.radius)) continue;
      e.hp -= ring.damage * dt;
      if (e.hp <= 0) killEnemy(state, e);
      if (state.status === 'won') return;
    }
    state.enemies = state.enemies.filter((e) => e.hp > 0);
  }

  // --- enemy → hero (respecting i-frames) ---
  if (p.invuln <= 0) {
    for (const e of state.enemies) {
      if (circleHit(p.x, p.y, p.radius, e.x, e.y, e.radius)) {
        p.hp = clamp(p.hp - (e.touch || ENEMY_TOUCH_DAMAGE), 0, p.maxHp);
        p.invuln = ENEMY_HIT_COOLDOWN;
        state.shake = SHAKE_ON_HIT;
        state._hurt = true;
        if (p.hp <= 0) { gameOver(state); return; }
        break;
      }
    }
  }

  // --- hero → pickups ---
  state.pickups = state.pickups.filter((k) => {
    if (!circleHit(p.x, p.y, p.radius + 8, k.x, k.y, k.radius)) return true;
    if (k.kind === 'snack') {
      p.hp = Math.min(p.maxHp, p.hp + SNACK_HEAL);
      spawnFloater(state, k.x, k.y, '+' + SNACK_HEAL, 'heal');
    } else {
      for (const gm of state.gems) gm.pulled = true;
    }
    state._pickup = true;
    return false;
  });
  for (const gm of state.gems) {
    if (!gm.pulled) continue;
    const v = steer(gm.x, gm.y, p.x, p.y, MAGNET_SPEED);
    gm.x += v.vx * dt; gm.y += v.vy * dt;
  }

  // --- hero → gems (a gentle pickup magnet via a larger collect radius) ---
  let gained = 0;
  const kept = [];
  for (const gm of state.gems) {
    if (circleHit(p.x, p.y, p.radius + 18, gm.x, gm.y, gm.radius)) {
      gained += gm.value;
      spawnFloater(state, gm.x, gm.y, '+' + gm.value, 'xp');
      state._gem = true;
    } else kept.push(gm);
  }
  state.gems = kept;
  if (gained > 0) {
    const levels = applyXp(state, gained);
    if (levels > 0) levelUp(state, levels);
  }
}

// ===== Sound (synthesized Web Audio — NO audio files, ever) =====
// Tiny oscillator blips. Guarded so node never touches AudioContext/localStorage.
// A mute toggle persists separately from the run. The context unlocks on the first
// user gesture (start click), per browser autoplay rules.
const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
let audioCtx = null;
let muted = false;

function loadMute() {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { return false; }
}
function setMute(on) {
  muted = on;
  try { localStorage.setItem(MUTE_KEY, on ? '1' : '0'); } catch (e) {} // storage may be blocked
  const btn = (typeof document !== 'undefined') && document.getElementById('mute');
  if (btn) { btn.textContent = on ? '🔇' : '🔊'; btn.setAttribute('aria-pressed', String(on)); }
}
function ensureAudio() {
  if (muted || !AC) return null;
  if (!audioCtx) audioCtx = new AC();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(ctx, freq, start, dur, type, peak) {
  const o = ctx.createOscillator();
  const gain = ctx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak || 0.14, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(gain); gain.connect(ctx.destination);
  o.start(start); o.stop(start + dur + 0.03);
}
const SFX = {
  fire:    (c, t) => { tone(c, 660, t, 0.07, 'square', 0.08); },
  hit:     (c, t) => { tone(c, 320, t, 0.05, 'triangle', 0.07); },
  kill:    (c, t) => { tone(c, 180, t, 0.12, 'square', 0.12); tone(c, 90, t + 0.06, 0.12, 'square', 0.1); },
  gem:     (c, t) => { tone(c, 880, t, 0.07, 'triangle', 0.1); tone(c, 1320, t + 0.05, 0.08, 'triangle', 0.09); },
  hurt:    (c, t) => { tone(c, 140, t, 0.18, 'sawtooth', 0.12); },
  levelup: (c, t) => { [523, 659, 784, 1047].forEach((f, i) => tone(c, f, t + i * 0.07, 0.18, 'triangle', 0.13)); },
  right:   (c, t) => { tone(c, 784, t, 0.09, 'triangle', 0.12); tone(c, 1175, t + 0.08, 0.14, 'triangle', 0.12); },
  wrong:   (c, t) => { tone(c, 262, t, 0.14, 'sine', 0.12); tone(c, 208, t + 0.12, 0.18, 'sine', 0.12); },
  pickup:  (c, t) => { [587, 784, 988].forEach((f, i) => tone(c, f, t + i * 0.05, 0.1, 'triangle', 0.12)); },
  boss:    (c, t) => { [110, 104, 98].forEach((f, i) => tone(c, f, t + i * 0.22, 0.24, 'sawtooth', 0.12)); },
  won:     (c, t) => { [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(c, f, t + i * 0.12, 0.22, 'triangle', 0.14)); },
  over:    (c, t) => { [440, 330, 247].forEach((f, i) => tone(c, f, t + i * 0.12, 0.26, 'sine', 0.13)); },
};
function sfx(name) {
  const ctx = ensureAudio();
  if (!ctx) return;
  (SFX[name] || SFX.fire)(ctx, ctx.currentTime); // unknown cues fall back to a soft blip
}

// Map the one-shot event flags update() set this frame to sounds, then clear them.
function consumeAudioEvents(state) {
  if (state._fired)   { sfx('fire');    state._fired = false; }
  if (state._hit)     { sfx('hit');     state._hit = false; }
  if (state._kill)    { sfx('kill');    state._kill = false; }
  if (state._gem)     { sfx('gem');     state._gem = false; }
  if (state._hurt)    { sfx('hurt');    state._hurt = false; }
  if (state._levelup) { sfx('levelup'); state._levelup = false; }
  if (state._right)   { sfx('right');   state._right = false; }
  if (state._wrong)   { sfx('wrong');   state._wrong = false; }
  if (state._pickup)  { sfx('pickup');  state._pickup = false; }
  if (state._boss)    { sfx('boss');    state._boss = false; }
  if (state._won)     { sfx('won');     state._won = false; }
  if (state._over)    { sfx('over');    state._over = false; }
}

// ===== Render (canvas 2D, browser only) =====
// Everything is drawn from simple shapes: no picture files.
const COLORS = {
  moon: '#d9cffa', crater: '#c3b5f0', craterEdge: '#b3a3e6',
  outline: '#3b2f63', eye: '#ffffff',
  suit: '#ffffff', suitShade: '#dfe6f5', visor: '#4cb8f5', pack: '#ff8a3d',
  crystal: '#2fb4ff', crystalShine: '#c9f0ff', shot: '#ffd028',
  health: '#3ecf5a', healthLow: '#ff5a5a', healthBack: '#ffffff',
};
const FLOATER_COLORS = { dmg: '#3b2f63', xp: '#0b7fc4', heal: '#1c7f33', big: '#c93636' };

const CRATERS = [
  [70, 90, 34], [310, 60, 22], [200, 190, 16], [345, 230, 40], [55, 300, 20],
  [150, 370, 30], [300, 420, 18], [80, 520, 42], [230, 560, 24], [360, 580, 28],
];

function box(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawMoon(ctx) {
  ctx.fillStyle = COLORS.moon;
  ctx.fillRect(-40, -40, ARENA.w + 80, ARENA.h + 80);
  for (const [x, y, r] of CRATERS) {
    ctx.fillStyle = COLORS.craterEdge;
    ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = COLORS.crater;
    ctx.beginPath(); ctx.ellipse(x, y + 3, r * 0.9, r * 0.68, 0, 0, Math.PI * 2); ctx.fill();
  }
}

function drawShadow(ctx, x, y, r) {
  ctx.fillStyle = 'rgba(59,47,99,.22)';
  ctx.beginPath(); ctx.ellipse(x, y + r + 3, r * 0.95, r * 0.3, 0, 0, Math.PI * 2); ctx.fill();
}

// Two eyes that look towards (lookX, lookY), each from -1 to 1.
function drawEyes(ctx, r, lookX, lookY) {
  for (const side of [-1, 1]) {
    ctx.fillStyle = COLORS.eye;
    ctx.beginPath(); ctx.arc(side * r * 0.38, -r * 0.1, r * 0.3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = COLORS.outline;
    ctx.beginPath(); ctx.arc(side * r * 0.38 + lookX * r * 0.11, -r * 0.1 + lookY * r * 0.11, r * 0.16, 0, Math.PI * 2); ctx.fill();
  }
}

const BODY_CORNER = { zigzag: 1, splitter: 0.25 }; // 1 is a circle; others use 0.4

// An alien: blocky body, two antennae, two feet, big eyes. The boss also has angry brows and teeth.
function drawAlien(ctx, e, hero) {
  const r = e.radius;
  const isBoss = e.id === 'boss';
  const flashing = isBoss && e.phase === 'flash' && Math.floor(e.age * 14) % 2 === 0;
  const color = flashing ? '#ffffff' : e.color;
  const len = Math.hypot(hero.x - e.x, hero.y - e.y) || 1;
  drawShadow(ctx, e.x, e.y, r);
  ctx.save();
  ctx.translate(e.x, e.y + Math.sin(e.age * (isBoss ? 4 : 9)) * Math.min(2, r * 0.08));
  ctx.lineWidth = isBoss ? 4 : 2.5; ctx.strokeStyle = COLORS.outline; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.fillStyle = color;
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(side * r * 0.45, -r * 0.8); ctx.lineTo(side * r * 0.65, -r * 1.3); ctx.stroke();
    ctx.beginPath(); ctx.arc(side * r * 0.65, -r * 1.35, r * 0.17, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    box(ctx, side * r * 0.5 - r * 0.25, r * 0.75, r * 0.5, r * 0.4, r * 0.15); ctx.fill(); ctx.stroke();
  }
  box(ctx, -r, -r, r * 2, r * 2, r * (BODY_CORNER[e.id] || 0.4)); ctx.fill(); ctx.stroke();
  if (e.split) { // a dotted line shows that this one breaks in two
    ctx.setLineDash([4, 5]);
    ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(0, r); ctx.stroke();
    ctx.setLineDash([]);
  }
  drawEyes(ctx, r, (hero.x - e.x) / len, (hero.y - e.y) / len);
  if (isBoss) {
    for (const side of [-1, 1]) { ctx.beginPath(); ctx.moveTo(side * r * 0.72, -r * 0.62); ctx.lineTo(side * r * 0.14, -r * 0.38); ctx.stroke(); }
    ctx.fillStyle = COLORS.outline; box(ctx, -r * 0.45, r * 0.35, r * 0.9, r * 0.34, r * 0.1); ctx.fill();
    ctx.fillStyle = '#ffffff';
    for (const x of [-0.32, -0.08, 0.16]) ctx.fillRect(r * x, r * 0.35, r * 0.16, r * 0.14);
  } else {
    ctx.beginPath(); ctx.arc(0, r * 0.4, r * 0.28, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
  }
  ctx.restore();
}

function drawShield(ctx, p, time) {
  const r = SHIELD[p.shield - 1].radius;
  ctx.fillStyle = 'rgba(47,180,255,.2)'; ctx.strokeStyle = '#2fb4ff'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
  ctx.setLineDash([14, 8]); ctx.lineDashOffset = -time * 40; ctx.stroke(); ctx.setLineDash([]);
}

// Snack: a pink doughnut. Magnet: a red horseshoe with white tips.
function drawPickup(ctx, k) {
  ctx.save(); ctx.translate(k.x, k.y);
  ctx.strokeStyle = COLORS.outline; ctx.lineWidth = 2.5;
  if (k.kind === 'snack') {
    ctx.fillStyle = '#ff8fc4';
    ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = COLORS.moon;
    ctx.beginPath(); ctx.arc(0, 0, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    for (const [x, y, c] of [[-9, -3, '#fff'], [-3, -9, '#ffd028'], [6, -7, '#fff'], [9, 2, '#ffd028'], [3, 9, '#fff'], [-6, 7, '#ffd028']]) {
      ctx.fillStyle = c; ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
  } else {
    const horseshoe = () => { ctx.beginPath(); ctx.moveTo(-9, 12); ctx.lineTo(-9, -2); ctx.arc(0, -2, 9, Math.PI, 0); ctx.lineTo(9, 12); ctx.stroke(); };
    ctx.lineWidth = 12; horseshoe();
    ctx.strokeStyle = '#f0404a'; ctx.lineWidth = 7; horseshoe();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-12.5, 7, 7, 5); ctx.fillRect(5.5, 7, 7, 5);
  }
  ctx.restore();
}

// The astronaut: white blocky helmet, blue visor with eyes, orange backpack.
function drawHero(ctx, p) {
  const r = p.radius + 2;
  const squash = 1 + (p.pop > 0 ? (p.pop / POP_TIME) * 0.12 : 0);
  drawShadow(ctx, p.x, p.y, r);
  ctx.save();
  ctx.translate(p.x, p.y);
  if (p.invuln > 0 && Math.floor(p.invuln * 20) % 2 === 0) ctx.globalAlpha = 0.45; // blink after a hit
  // the blaster points at the nearest alien
  ctx.lineCap = 'round';
  const gx = Math.cos(p.aim) * r * 1.5, gy = Math.sin(p.aim) * r * 1.5;
  ctx.strokeStyle = COLORS.outline; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(gx, gy); ctx.stroke();
  ctx.strokeStyle = COLORS.pack; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(gx, gy); ctx.stroke();

  ctx.scale(squash, 2 - squash);
  ctx.lineWidth = 2.5; ctx.strokeStyle = COLORS.outline;
  ctx.fillStyle = COLORS.pack;
  box(ctx, -r * 1.25, -r * 0.4, r * 2.5, r * 1.1, 5); ctx.fill(); ctx.stroke();
  ctx.fillStyle = COLORS.suitShade;
  for (const side of [-1, 1]) { box(ctx, side * r * 0.5 - r * 0.28, r * 0.7, r * 0.56, r * 0.5, 4); ctx.fill(); ctx.stroke(); }
  ctx.fillStyle = COLORS.suit;
  box(ctx, -r, -r, r * 2, r * 2, r * 0.45); ctx.fill(); ctx.stroke();
  ctx.fillStyle = COLORS.visor;
  box(ctx, -r * 0.78, -r * 0.68, r * 1.56, r * 1.15, r * 0.35); ctx.fill(); ctx.stroke();
  drawEyes(ctx, r * 0.9, Math.cos(p.aim), Math.sin(p.aim));
  ctx.restore();

  // health bar under the hero
  const w = 48, h = 8, x = p.x - w / 2, y = p.y + r + 11;
  const part = clamp(p.hp / p.maxHp, 0, 1);
  ctx.fillStyle = COLORS.outline; box(ctx, x - 2, y - 2, w + 4, h + 4, 6); ctx.fill();
  ctx.fillStyle = COLORS.healthBack; box(ctx, x, y, w, h, 4); ctx.fill();
  if (part > 0) {
    ctx.fillStyle = part > 0.3 ? COLORS.health : COLORS.healthLow;
    box(ctx, x, y, Math.max(6, w * part), h, 4); ctx.fill();
  }
}

function drawCrystal(ctx, gm) {
  const r = gm.radius, bob = Math.sin(gm.age * 4) * 1.5;
  ctx.save(); ctx.translate(gm.x, gm.y + bob);
  ctx.fillStyle = COLORS.crystal; ctx.strokeStyle = COLORS.outline; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(0, -r * 1.2); ctx.lineTo(r * 0.8, 0); ctx.lineTo(0, r * 1.2); ctx.lineTo(-r * 0.8, 0);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = COLORS.crystalShine;
  ctx.beginPath(); ctx.moveTo(0, -r * 0.75); ctx.lineTo(r * 0.1, 0); ctx.lineTo(-r * 0.45, 0); ctx.closePath(); ctx.fill();
  ctx.restore();
}

function render(ctx, state) {
  const shaking = state.status === 'playing' && state.shake > 0;
  ctx.save();
  if (shaking) ctx.translate((Math.random() - 0.5) * state.shake * 30, (Math.random() - 0.5) * state.shake * 30);

  drawMoon(ctx);
  if (state.player.shield > 0) drawShield(ctx, state.player, state.time);
  for (const gm of state.gems) drawCrystal(ctx, gm);
  for (const k of state.pickups) drawPickup(ctx, k);

  ctx.fillStyle = COLORS.shot; ctx.strokeStyle = COLORS.outline; ctx.lineWidth = 2;
  for (const pr of state.projectiles) {
    ctx.beginPath(); ctx.arc(pr.x, pr.y, pr.radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  // lower things are drawn last, so they look nearer
  for (const e of state.enemies.slice().sort((a, b) => a.y - b.y)) drawAlien(ctx, e, state.player);
  drawHero(ctx, state.player);

  for (const t of state.particles) {
    ctx.globalAlpha = Math.max(0, 1 - t.age / t.life);
    ctx.fillStyle = t.color;
    ctx.fillRect(t.x - 4, t.y - 4, 8, 8);
  }

  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const f of state.floaters) {
    ctx.globalAlpha = Math.max(0, 1 - f.age / f.life);
    ctx.font = (f.kind === 'big' ? '900 64px ' : '800 17px ') + FONT;
    ctx.fillStyle = FLOATER_COLORS[f.kind];
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.restore();
}

// ===== Screens around the game (DOM, browser only) =====
const FONT = 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif';
const TAP_GUARD_MS = 350; // ignore taps just after a screen opens, so a moving finger cannot answer by accident

const byId = (id) => document.getElementById(id);

let state = null;
let screenOpenedAt = 0;
let shownStatus = null;

function tooSoon() {
  return performance.now() - screenOpenedAt < TAP_GUARD_MS;
}

function makeButton(className, onTap) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.addEventListener('click', onTap);
  return b;
}

function addText(parent, className, text) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  parent.appendChild(el);
}

function showSum() {
  byId('sum-text').textContent = state.sum.text + ' = ?';
  byId('sum-help').textContent = state.sumWrong
    ? 'Good try! The answer is ' + state.sum.answer + '.'
    : 'Get it right to pick a power';
  byId('next-btn').hidden = !state.sumWrong;
  const row = byId('answers');
  row.replaceChildren();
  for (const value of state.sum.choices) {
    const b = makeButton('answer', () => {
      if (tooSoon()) return;
      if (!answerSum(state, value)) state.picked = value;
      showScreen();
    });
    b.textContent = value;
    if (state.sumWrong) {
      b.disabled = true;
      if (value === state.sum.answer) b.classList.add('is-right');
      else if (value === state.picked) b.classList.add('is-wrong');
    }
    row.appendChild(b);
  }
}

function showPowers() {
  const row = byId('cards');
  row.replaceChildren();
  for (const id of state.offered) {
    const up = UPGRADES[id];
    const card = makeButton('card', () => {
      if (tooSoon()) return;
      chooseUpgrade(state, id);
      showScreen();
    });
    addText(card, 'card-icon', up.icon);
    const words = document.createElement('span');
    words.className = 'card-words';
    addText(words, 'card-name', up.name);
    addText(words, 'card-flavor', up.flavor);
    addText(words, 'card-level', 'Level ' + ((state.powers[id] || 0) + 1) + ' of ' + MAX_POWER);
    card.appendChild(words);
    row.appendChild(card);
  }
}

// Show the one screen that matches state.status.
function showScreen() {
  for (const el of document.querySelectorAll('.overlay')) el.hidden = el.dataset.status !== state.status;
  if (state.status !== shownStatus) {
    screenOpenedAt = performance.now();
    shownStatus = state.status;
  }
  if (state.status !== 'playing') letGo();
  if (state.status === 'sum') showSum();
  if (state.status === 'power') showPowers();
  if (state.status === 'over') byId('over-text').textContent = 'You lasted ' + formatTime(state.time) + ' and reached Level ' + state.level + '.';
  if (state.status === 'won') {
    byId('won-text').textContent = 'You beat the boss in ' + formatTime(state.time) + '.';
    byId('won-best').textContent = state.newBest ? 'New best time!' : 'Best time: ' + formatTime(state.best);
  }
  if (state.status === 'start') {
    for (const el of document.querySelectorAll('[data-best]')) {
      const best = loadBest(el.dataset.best);
      el.textContent = best === null ? '' : 'Best time ' + formatTime(best);
    }
  }
  byId('pause').disabled = state.status !== 'playing';

  const list = byId('powers');
  list.replaceChildren();
  for (const id of Object.keys(state.powers)) {
    const item = document.createElement('span');
    item.className = 'power';
    item.title = UPGRADES[id].name;
    addText(item, 'power-icon', UPGRADES[id].icon);
    addText(item, 'power-level', String(state.powers[id]));
    list.appendChild(item);
  }
}

function updateHud() {
  byId('timer').textContent = formatTime(state.time);
  byId('level').textContent = state.boss ? 'BOSS' : 'Level ' + state.level;
  const part = state.boss ? clamp(state.boss.hp / state.boss.maxHp, 0, 1) : clamp(state.xp / state.xpToNext, 0, 1);
  byId('xp-fill').classList.toggle('is-boss', Boolean(state.boss));
  byId('xp-fill').style.width = (part * 100) + '%';
}

// ===== Input: hold and drag, or arrow keys / WASD =====
const KEYS = {
  ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0],
  ArrowUp: [0, -1], w: [0, -1], ArrowDown: [0, 1], s: [0, 1],
};
const STOP_DISTANCE = 6; // close enough to the finger to stand still
const held = new Set();
let finger = null;       // { id, x, y } in play-field units

const keyName = (e) => (e.key.length === 1 ? e.key.toLowerCase() : e.key);

function letGo() {
  held.clear();
  finger = null;
}

function inputVector() {
  let x = 0, y = 0;
  for (const k of held) { x += KEYS[k][0]; y += KEYS[k][1]; }
  if (!x && !y && finger) {
    x = finger.x - state.player.x;
    y = finger.y - state.player.y;
    if (Math.hypot(x, y) < STOP_DISTANCE) return { x: 0, y: 0 };
  }
  return { x, y };
}

function wireInput(canvas) {
  const place = (e) => {
    const r = canvas.getBoundingClientRect();
    finger = { id: e.pointerId, x: (e.clientX - r.left) * ARENA.w / r.width, y: (e.clientY - r.top) * ARENA.h / r.height };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (state.status !== 'playing' || finger) return;
    canvas.setPointerCapture(e.pointerId); // keep following when the finger leaves the field
    place(e);
  });
  canvas.addEventListener('pointermove', (e) => { if (finger && finger.id === e.pointerId) place(e); });
  const lift = (e) => { if (finger && finger.id === e.pointerId) finger = null; };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('keydown', (e) => {
    if (state.status !== 'playing' || !KEYS[keyName(e)]) return;
    e.preventDefault();
    held.add(keyName(e));
  });
  window.addEventListener('keyup', (e) => held.delete(keyName(e)));
}

// ===== Start-up and game loop (browser only) =====
function pause() {
  if (state.status !== 'playing') return;
  state.status = 'paused';
  showScreen();
}

function newRun(difficulty) {
  state = freshGame(difficulty);
  startRun(state);
  ensureAudio(); // sound may only start after a tap
  showScreen();
}

function goHome() {
  state = freshGame();
  showScreen();
}

function init() {
  const canvas = byId('arena');
  const ctx = canvas.getContext('2d');
  state = freshGame();
  setMute(loadMute());
  wireInput(canvas);

  for (const b of document.querySelectorAll('[data-difficulty]')) b.addEventListener('click', () => newRun(b.dataset.difficulty));
  for (const b of document.querySelectorAll('[data-home]')) b.addEventListener('click', goHome);
  for (const b of document.querySelectorAll('[data-again]')) b.addEventListener('click', () => newRun(state.difficulty));
  byId('next-btn').addEventListener('click', () => { nextSum(state); showScreen(); });
  byId('continue-btn').addEventListener('click', () => { state.status = 'playing'; showScreen(); });
  byId('pause').addEventListener('click', pause);
  byId('mute').addEventListener('click', () => setMute(!muted));
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('blur', letGo);

  // Draw at the screen's real sharpness, whatever size the field is shown at.
  let scale = 1;
  const fit = () => {
    const shown = canvas.getBoundingClientRect().width;
    scale = (shown * Math.min(window.devicePixelRatio || 1, 3)) / ARENA.w || 1;
    canvas.width = Math.round(ARENA.w * scale);
    canvas.height = Math.round(ARENA.h * scale);
  };
  new ResizeObserver(fit).observe(canvas);
  fit();

  showScreen();
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); // a slow frame must not make aliens jump
    last = now;
    update(state, dt, inputVector());
    consumeAudioEvents(state);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    render(ctx, state);
    updateHud();
    if (state.status !== shownStatus) showScreen();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', init);

// ===== Node export guard (the browser ignores this; the tests read it) =====
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ARENA, MAX_LEVEL, MAX_POWER, ENEMIES, UPGRADES,
    xpForLevel, applyXp, formatTime,
    freshGame, startRun, nextSum, answerSum, offerUpgrades, chooseUpgrade,
    spawnEnemy, killEnemy, rollPickup, spawnBoss, betterBest, loadBest, update,
    SPAWN_BASE, BOSS,
  };
}

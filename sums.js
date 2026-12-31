'use strict';

// Makes the maths sums. Knows nothing about the game.
// makeSum('easy' | 'medium' | 'hard') gives { text, answer, choices }.

// A whole number from lo to hi, both included.
function wholeNumber(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function oneOf(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

const FRACTIONS = [
  { sign: '½', top: 1, bottom: 2 },
  { sign: '⅓', top: 1, bottom: 3 },
  { sign: '¼', top: 1, bottom: 4 },
  { sign: '⅕', top: 1, bottom: 5 },
  { sign: '¾', top: 3, bottom: 4 },
];

// `step`: the number must be a multiple of this for a whole answer.
const PERCENTS = [
  { percent: 10, step: 10 },
  { percent: 20, step: 5 },
  { percent: 25, step: 4 },
  { percent: 50, step: 2 },
  { percent: 75, step: 4 },
];

const HARD_BIGGEST = 200;

// Each maker returns { text, answer, near }. `near` helps make believable wrong answers.
const SUM_MAKERS = {
  easy: [
    (rng) => {
      const total = wholeNumber(rng, 2, 100);
      const a = wholeNumber(rng, 1, total - 1);
      return { text: a + ' + ' + (total - a), answer: total, near: 10 };
    },
    (rng) => {
      const a = wholeNumber(rng, 2, 100);
      const b = wholeNumber(rng, 1, a);
      return { text: a + ' − ' + b, answer: a - b, near: 10 };
    },
  ],
  medium: [
    (rng) => {
      const a = wholeNumber(rng, 2, 10), b = wholeNumber(rng, 2, 10);
      return { text: a + ' × ' + b, answer: a * b, near: a };
    },
    (rng) => {
      const a = wholeNumber(rng, 2, 10), b = wholeNumber(rng, 2, 10);
      return { text: (a * b) + ' ÷ ' + a, answer: b, near: 3 };
    },
    (rng) => {
      const total = wholeNumber(rng, 100, 1000);
      const a = wholeNumber(rng, 20, total - 20);
      return { text: a + ' + ' + (total - a), answer: total, near: 100 };
    },
  ],
  hard: [
    (rng) => {
      const f = oneOf(rng, FRACTIONS);
      const part = wholeNumber(rng, 2, Math.floor(HARD_BIGGEST / f.bottom));
      return { text: f.sign + ' of ' + (part * f.bottom), answer: part * f.top, near: 5 };
    },
    (rng) => {
      const p = oneOf(rng, PERCENTS);
      const n = p.step * wholeNumber(rng, 2, Math.floor(HARD_BIGGEST / p.step));
      return { text: p.percent + '% of ' + n, answer: (p.percent * n) / 100, near: 5 };
    },
    (rng) => {
      const a = wholeNumber(rng, 2, 12), b = wholeNumber(rng, 2, 12);
      const c = wholeNumber(rng, 1, 20);
      const minus = a * b >= c && rng() < 0.5;
      return {
        text: a + ' × ' + b + (minus ? ' − ' : ' + ') + c,
        answer: minus ? a * b - c : a * b + c,
        near: a,
      };
    },
  ],
};

function shuffled(rng, list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// The right answer plus 3 different wrong ones close to it, in a mixed order.
function makeChoices(rng, answer, near) {
  const offsets = [1, -1, 2, -2, 10, -10, near, -near];
  const wrong = new Set();
  for (const off of shuffled(rng, offsets)) {
    const n = answer + off;
    if (n >= 0 && n !== answer && wrong.size < 3) wrong.add(n);
  }
  for (let n = answer + 3; wrong.size < 3; n++) wrong.add(n);
  return shuffled(rng, [answer, ...wrong]);
}

function makeSum(difficulty, rng, lastText) {
  const r = rng || Math.random;
  const makers = SUM_MAKERS[difficulty] || SUM_MAKERS.easy;
  let sum;
  do { sum = oneOf(r, makers)(r); } while (sum.text === lastText);
  return { text: sum.text, answer: sum.answer, choices: makeChoices(r, sum.answer, sum.near) };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeSum };
else window.Sums = { makeSum };

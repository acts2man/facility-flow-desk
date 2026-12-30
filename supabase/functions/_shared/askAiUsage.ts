// Cost estimate for one Ask AI question. Counts only: no question or answer text is ever kept.
export type Usage = { turns: number; input: number; output: number; cacheRead: number; cacheWrite: number };

// US dollars per million tokens: [input, output, cache read, cache write (5 min)].
const PRICES: Array<[RegExp, [number, number, number, number]]> = [
  [/sonnet-4/, [3, 15, 0.3, 3.75]],
  [/sonnet-5/, [2, 10, 0.1, 2.5]],
  [/haiku-5/, [0.1, 0.5, 0.01, 0.125]],
  [/opus-5/, [4, 20, 0.4, 5]],
];

export function estimateCostUsd(model: string, u: Usage): number | null {
  const hit = PRICES.find(([re]) => re.test(model));
  if (!hit) return null;
  const [pi, po, pr, pw] = hit[1];
  const usd = (u.input * pi + u.output * po + u.cacheRead * pr + u.cacheWrite * pw) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

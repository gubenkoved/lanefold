import type { ActivityScale } from '../../../shared/stats';

/** One zero and one unit on either side. Log(1 + magnitude) keeps zero and single edits visible. */
export function activityAxis(positive: number, negative: number, scale: ActivityScale, height: number) {
  const log = scale === 'log';
  const transform = log ? Math.log1p : (n: number) => n;
  function ceiling(n: number) {
    if (n <= 0) return 0;
    const power = 10 ** Math.floor(Math.log10(n));
    for (const step of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10])
      if (step * power >= n) return Math.ceil(step * power);
    return power * 10;
  }
  const above = ceiling(positive),
    below = ceiling(negative);
  const extent = transform(above) + transform(below);
  const share = (value: number) => (extent ? transform(value) / extent : 0);
  const baseline = extent ? share(above) : 0.5;
  const ticks = [{ value: 0, at: baseline }];
  function side(max: number, sign: number) {
    if (!max) return;
    const candidates = [max];
    if (log) {
      for (let value = 10 ** Math.floor(Math.log10(max)); value >= 1; value /= 10)
        if (value < max) candidates.push(value);
    } else {
      const steps = [4, 3, 2].find((n) => max % n === 0 && (height * share(max)) / n >= 25) ?? 1;
      for (let i = 1; i < steps; i++) candidates.push((max * i) / steps);
    }
    let previous = Infinity;
    for (const value of candidates) {
      const pixels = height * share(value);
      if (pixels < 18 || previous - pixels < 20) continue;
      previous = pixels;
      ticks.push({ value: sign * value, at: baseline - sign * share(value) });
    }
  }
  side(above, 1);
  side(below, -1);
  return { baseline, ticks, share };
}

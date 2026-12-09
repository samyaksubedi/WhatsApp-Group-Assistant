export type StaggerOptions = { sendWindowMinutes: number; minGapSeconds: number; maxGapSeconds: number; batchMin: number; batchMax: number };

/**
 * When to send each of `n` DMs, in ms from now: small random batches with random gaps and a longer
 * pause between batches, stretched to fill the window so a big list is never sent in a burst.
 */
export function planStagger(n: number, o: StaggerOptions, random: () => number = Math.random): number[] {
  const between = (a: number, b: number) => a + random() * (b - a);
  const times: number[] = [];
  let t = between(1, o.minGapSeconds);
  let left = Math.round(between(o.batchMin, o.batchMax));
  for (let i = 0; i < n; i++) {
    times.push(t);
    t += between(o.minGapSeconds, o.maxGapSeconds);
    if (--left <= 0) {
      t += between(o.maxGapSeconds, o.maxGapSeconds * 2);
      left = Math.round(between(o.batchMin, o.batchMax));
    }
  }
  const last = times.at(-1) ?? 0;
  const target = o.sendWindowMinutes * 60 * 0.6;
  // Only ever stretch: squeezing to fit the window would break the minimum gap.
  const scale = n > 3 && last > 0 && last < target ? target / last : 1;
  return times.map((s) => Math.round(s * scale * 1000));
}

// No "today": a recap made after midnight covers the day before.
const GREETINGS = ["Here's your recap", "Your daily recap is ready", "Recap time", "What happened in the group", "Daily catch-up", "Your recap is here"];
export const greeting = (random: () => number = Math.random) => GREETINGS[Math.floor(random() * GREETINGS.length)]!;

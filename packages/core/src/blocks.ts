export type Segment = { kind: "block" | "raw"; from: number; to: number };

/** Splits a range into cached-size blocks in the middle and raw messages at the edges. */
export function planRange(from: number, to: number, blockSize: number): Segment[] {
  // A short range fits in one prompt, and raw messages beat summaries of summaries.
  if (to - from + 1 <= blockSize * 2) return [{ kind: "raw", from, to }];
  const out: Segment[] = [];
  let at = from;
  while (at <= to) {
    const start = Math.floor((at - 1) / blockSize) * blockSize + 1;
    const end = start + blockSize - 1;
    const upTo = Math.min(end, to);
    out.push({ kind: at === start && upTo === end ? "block" : "raw", from: at, to: upTo });
    at = upTo + 1;
  }
  return out;
}

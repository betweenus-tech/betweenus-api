export function toBasisPoints(value: string) {
  if (
    typeof value !== "string" ||
    !/^\d{1,3}(?:\.\d{1,2})?$/.test(value.trim())
  )
    throw new Error(
      "Enter a percentage for each person (up to two decimal places).",
    );
  const [whole, fraction = ""] = value.trim().split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

// Percentages use basis points. Stable largest remainders keep every minor unit.
export function percentageShares(
  total: number,
  basisPoints: number[],
): number[] {
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total > 1_000_000_000 ||
    basisPoints.some((p) => !Number.isInteger(p) || p < 0 || p > 10000) ||
    basisPoints.reduce((sum, p) => sum + p, 0) !== 10000
  )
    throw new Error("Percentages must add up to 100%.");
  const shares = basisPoints.map((p) => Math.floor((total * p) / 10000));
  const remainder = total - shares.reduce((sum, n) => sum + n, 0);
  const order = basisPoints
    .map((p, index) => ({ index, fraction: (total * p) % 10000 }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order.slice(0, remainder)) shares[index]++;
  return shares;
}

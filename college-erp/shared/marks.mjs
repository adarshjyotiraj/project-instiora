function decimalParts(value) {
  const [coefficient, power = '0'] = String(Number.isFinite(value) && value > 0 ? value : 0).split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  return { digits: BigInt(whole + fraction), exponent: Number(power) - fraction.length };
}

export function marksPercentage(marks) {
  const scores = marks.map(({ obtained, max }) => ({ obtained: decimalParts(obtained), max: decimalParts(max) }));
  const exponent = scores.reduce((least, score) => Math.min(least, score.obtained.exponent, score.max.exponent), 0);
  // Use a common decimal unit so binary floating-point cannot move a value across the rounding midpoint.
  const units = (score) => score.digits * 10n ** BigInt(score.exponent - exponent);
  let obtainedUnits = 0n;
  let maxUnits = 0n;
  for (const score of scores) {
    obtainedUnits += units(score.obtained);
    maxUnits += units(score.max);
  }
  if (maxUnits === 0n) return 0;
  return Number((obtainedUnits * 2000n + maxUnits) / (2n * maxUnits)) / 10;
}

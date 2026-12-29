export function entropyBits(probabilities: number[]) {
  return probabilities.reduce((bits, probability) => probability > 0 ? bits - probability * Math.log2(probability) : bits, 0);
}

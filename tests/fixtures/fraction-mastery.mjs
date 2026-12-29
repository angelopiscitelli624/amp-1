export function fractionMasteryFactors({ parent, construct, transfer, assessmentId, magnitudeCheckId, controlId }) {
  return [
    { kind: "potential", scope: [parent], weights: [0.75, 0.25] },
    { kind: "potential", scope: [parent, construct], weights: [0.9, 0.1, 0.5, 0.5] },
    { kind: "potential", scope: [construct, parent, transfer], weights: [0.8, 0.2, 0.4, 0.6, 0.6, 0.4, 0.2, 0.8] },
    { kind: "observation", scope: [construct], operationalizationId: assessmentId, positiveLikelihood: [0.1, 0.8] },
    { kind: "observation", scope: [construct, parent], operationalizationId: magnitudeCheckId,
      positiveLikelihood: [0.1, 0.9, 0.1, 0.9] },
    { kind: "observation", scope: [construct], operationalizationId: controlId, positiveLikelihood: [1, 1] },
  ];
}

export function higherMagnitudeFactors(factors) {
  return [{ ...factors[0], weights: [2.5, 7.5] }, ...factors.slice(1)];
}

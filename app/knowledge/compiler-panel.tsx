import { useState } from "react";
import type { CompiledLinearGaussian } from "@/src/knowledge/compiler-types";
import { equationVariableKey, structuralVariableKey } from "@/src/knowledge/linear-gaussian";
import { BinaryFactorTable } from "./binary-factor-table";
import { GaussianPoissonResults } from "./gaussian-poisson-results";
import { CompositionTracePanel } from "./composition-trace-panel";
import { compileRelease, type RecordRef } from "./graph-model";
import { InterventionForecastPanel } from "./intervention-forecast-panel";
import { OrdinalResponsePanel } from "./ordinal-response-panel";
import { PoissonResults } from "./poisson-results";
import styles from "./workspace.module.css";

export function CompilerPanel({ releaseId, structural, composed, poisson, gaussianPoisson, onInspect }: {
  releaseId: string; structural: boolean; composed?: boolean; poisson?: boolean; gaussianPoisson?: boolean; onInspect: (record: RecordRef) => void;
}) {
  const [compiled, setResult] = useState<Awaited<ReturnType<typeof compileRelease>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const gaussian = compiled && "structuralModel" in compiled ? compiled : undefined;
  const composition = compiled && "composition" in compiled ? compiled : undefined;
  const countModel = compiled && "measurementSource" in compiled ? compiled : undefined;
  const result = compiled && "factors" in compiled && !("composition" in compiled) ? compiled : undefined;
  const modelLabel = gaussianPoisson ? "Gaussian-to-Poisson prediction" : poisson ? "Bayesian Poisson model" : composed ? "Composed linear-Gaussian model" :
    structural ? "Linear-Gaussian structural model" : "Factor graph";
  const variablesById = new Map(result?.variables.map((variable) => [variable.id, variable]));
  const labels = new Map(result?.variables.map(({ id, label }) => [id, label]));

  async function compile() {
    setBusy(true);
    setError("");
    try {
      setResult(await compileRelease(releaseId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The release could not be compiled.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.compilerPanel} aria-labelledby="compiler-heading">
      <div className={styles.panelHeading}>
        <div>
          <h2 id="compiler-heading">{modelLabel}</h2>
          {!structural && !composed && !poisson && <p>Inspect the released variables and factors.</p>}
        </div>
        {compiled
          ? <a className={styles.secondaryButton} href={`/api/knowledge/releases/${releaseId}/compile`}
              target="_blank" rel="noreferrer">{structural || composed || poisson ? "Compiled model JSON" : "Factor graph JSON"} ↗</a>
          : <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void compile()}>
              {busy ? "Compiling…" : poisson ? "Compile Poisson model" : composed ? "Compile composed model" : structural ? "Compile structural model" : "Compile factor graph"}
            </button>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {gaussian && <GaussianResults result={gaussian} onInspect={onInspect} />}
      {composition && <CompositionResults result={composition} />}
      {compiled && "predictionContract" in compiled && <GaussianPoissonResults key={compiled.release.id} model={compiled} />}
      {countModel && <PoissonResults key={releaseId} model={countModel} />}
      {gaussian?.structuralModel.specification.causalAssumptions && <InterventionForecastPanel
        release={gaussian.release} variables={gaussian.variables}
        causalAssumptions={gaussian.structuralModel.specification.causalAssumptions} />}
      {result && <>
      {result.binaryFactorGraph && <section className={styles.inferenceBody} aria-labelledby="executable-factors-heading">
        <h3 id="executable-factors-heading">Executable factors</h3>
        {result.binaryFactorGraph.factors.map((factor) =>
          <BinaryFactorTable key={factor.source.snapshotPointer} factor={factor} labels={labels} />)}
      </section>}
      <div className={styles.compilerColumns}>
        <section aria-label="Variable nodes">
          <h3>Variables · {result.variables.length}</h3>
          <ul className={styles.connections}>
            {result.variables.map((variable) => (
              <li key={variable.id}>
                <button type="button" onClick={() => onInspect({ type: "entity", id: variable.source.entityId })}>
                  <strong>{variable.label}</strong>
                  <span>Definition r{variable.source.revision} · {variable.states.join(" / ")}</span>
                  <code>{variable.source.snapshotPointer}</code>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="Claim factors">
          <h3>Neutral claim factors · {result.factors.length}</h3>
          <ul className={styles.connections}>
            {result.factors.map((factor) => (
              <li key={factor.id}>
                <button type="button" onClick={() => onInspect({ type: "claim", id: factor.source.claimId })}>
                  <strong>{factor.label}</strong>
                  <span>Claim r{factor.source.revision} · Constant potential {factor.potential.value}</span>
                  <code>{factor.source.snapshotPointer}</code>
                </button>
                <ul className={styles.factorParticipants}>
                  {factor.participants.map(({ variableId, source }) => (
                    <li key={variableId}>
                      {variablesById.get(variableId)?.label} <code>{source.snapshotPointer}</code>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      </div>
      </>}
    </section>
  );
}

const structuralNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });

function CompositionResults({ result }: { result: Extract<Awaited<ReturnType<typeof compileRelease>>, { composition: unknown }> }) {
  const { components, factors, joint, variables, evidence, release } = result;
  const hasCoefficientMixture = factors.some(({ coefficientUncertainty }) => coefficientUncertainty);
  const traceDiagnostic = result.composition.version === 4 ? "indexed-affine-gaussian-v1" :
    hasCoefficientMixture ? "calibrated-affine-gaussian-v1" :
      result.composition.version === 2 || result.composition.version === 3 ? "affine-gaussian-v1" : undefined;
  const labels = new Map(variables.map(({ label, source, variableId, referencePeriod }) => [variableId ?? source.entityId,
    referencePeriod ? `${label} · ${referencePeriod.start} – ${referencePeriod.end}` : label]));
  const sourceTitles = new Map(components.map(({ release }) => [release.id, release.title]));
  const indexing = result.composition.version === 4 ? { timeIndexed: true as const } : {};
  const equations = new Map(factors.map((factor) => [equationVariableKey(factor.equation, indexing), factor]));
  const inferencePath = `/api/knowledge/releases/${release.id}/inference`;
  const scopeMappings = result.composition.version === 3
    ? result.composition.mappings.filter(({ compatibility }) => compatibility.geographyMapping || compatibility.temporalMapping)
    : [];
  return <section className={styles.inferenceBody} aria-label="Compiled composition">
    <h3>Constituent releases</h3>
    <ul>{components.map(({ release }) => <li key={release.id}>
      <a href={`/api/knowledge/releases/${release.id}`}>{release.title} · v{release.version}</a>
    </li>)}</ul>
    {scopeMappings.length > 0 && <>
      <h3>Scope mappings</h3>
      <ul className={styles.connections}>{scopeMappings.map(({ source, target, compatibility }) => {
        const { sourceScope, targetScope, geographyMapping, temporalMapping } = compatibility;
        return <li key={target.entityId}>
          <strong>{labels.get(source.entityId)} → {labels.get(target.entityId)}</strong>
          <p>{sourceScope.geography.namespace}/{sourceScope.geography.code} · {sourceScope.temporalResolution}
            {" → "}{targetScope.geography.namespace}/{targetScope.geography.code} · {targetScope.temporalResolution}</p>
          {geographyMapping && <p>Geographic mapping · {geographyMapping.rationale} <strong>Source</strong> {geographyMapping.source}</p>}
          {temporalMapping && <p>Temporal mapping · {temporalMapping.rationale} <strong>Source</strong> {temporalMapping.source}</p>}
        </li>;
      })}</ul>
    </>}
    <h3>Joint prior</h3>
    <ul className={styles.connections}>
      {joint.entityIds.map((id, index) => {
        const factor = equations.get(id)!;
        const diagnostics = factor.calibration?.diagnostics;
        return <li key={id}>
          <strong>{labels.get(id)}</strong>
          <p>Mean {structuralNumber.format(joint.mean[index])} · Variance {structuralNumber.format(joint.covariance[index][index])}</p>
          <p>Source {sourceTitles.get(factor.source.releaseId)} · <code>{factor.source.snapshotPointer}</code></p>
          {factor.mappingSource && <p>Mapping <code>{factor.mappingSource.snapshotPointer}</code></p>}
          {factor.coefficientUncertainty && <p>Joint prior includes fitted offset and slope uncertainty.</p>}
          {factor.calibration && <>
            <p><a href={`/api/knowledge/mapping-calibrations/${factor.calibration.id}?version=${factor.calibration.version}`}>
              Affine fit · v{factor.calibration.version}
            </a> · Held-out RMSE {structuralNumber.format(factor.calibration.diagnostics.validationRmse)}</p>
            <p><a href={`/knowledge/comparison-reports?calibrationId=${factor.calibration.id}&version=${factor.calibration.version}`}>Calibration report</a></p>
            <p>Standard errors · Offset {structuralNumber.format(factor.calibration.standardErrors.offset)}
              {" · Scale "}{structuralNumber.format(factor.calibration.standardErrors.scale)}</p>
            {diagnostics && "validationPrediction95" in diagnostics && <p>
              95% prediction interval coverage · {diagnostics.validationPrediction95.coveredCount} of {diagnostics.validationPrediction95.totalCount}
            </p>}
          </>}
        </li>;
      })}
    </ul>
    <a href={inferencePath}>Joint inference JSON</a>
    {traceDiagnostic && <CompositionTracePanel key={release.id} model={result} labels={labels} diagnostic={traceDiagnostic} />}
    {components.some(({ ordinalMeasurements }) => ordinalMeasurements?.length) &&
      <CompositionTracePanel key={`mixed-${release.id}`} model={result} labels={labels} diagnostic="mixed-composition-conditioning-v1" />}
    {evidence.length > 0 && <>
      <h3>Pinned observations</h3>
      <ul>{evidence.map(({ id, transformation, observation }) => <li key={id}>
        <a href={`${inferencePath}?evidenceId=${id}`}>Condition on {transformation.label} · {observation.rowKey}</a>
      </li>)}</ul>
    </>}
  </section>;
}

function GaussianResults({ result, onInspect }: {
  result: CompiledLinearGaussian; onInspect: (record: RecordRef) => void;
}) {
  const { structuralModel, joint, variables } = result;
  const { specification } = structuralModel;
  const { equations, assumptions, timeIndexed, populationIndexed } = specification;
  const byVariable = new Map(equations.map((equation) => [equationVariableKey(equation, specification), equation]));
  const labels = new Map(variables.map(({ label, source, variableId, referencePeriod, population }) => {
    const period = referencePeriod && `${referencePeriod.start} to ${referencePeriod.end}`;
    return [variableId ?? source.entityId, [label, population?.label, period].filter(Boolean).join(" · ")];
  }));
  const populationLabels = new Map(variables.flatMap(({ population }) =>
    population ? [[population.source.entityId, population.label]] : []));
  const aggregations = new Map(result.aggregations?.map((aggregation) => [aggregation.variableId, aggregation]));
  return <section className={styles.inferenceBody} aria-label="Compiled structural model">
    <h3>{structuralModel.label} · Revision {structuralModel.revision}</h3>
    {result.population && <p>Model population {result.population.label}</p>}
    <p>{assumptions}</p>
    <ul className={styles.connections}>
      {variables.map(({ source, variableId }, index) => {
        const id = variableId ?? source.entityId;
        const equation = byVariable.get(id)!;
        const aggregation = aggregations.get(id);
        return <li key={id}>
          <button type="button" onClick={() => onInspect({ type: "entity", id: source.entityId })}>
            <strong>{labels.get(id)}</strong>
            <span>Mean {structuralNumber.format(joint.mean[index])} · Variance {structuralNumber.format(joint.covariance[index][index])}</span>
            {!aggregation && <span>Intercept {structuralNumber.format(equation.intercept)} · Residual variance {structuralNumber.format(equation.noiseVariance)}</span>}
            {!aggregation && equation.parents.length > 0 && <span>Parents {equation.parents.map((parent) =>
              `${labels.get(structuralVariableKey(parent))} (${structuralNumber.format(parent.coefficient)})`).join(", ")}</span>}
          </button>
          {aggregation && <>
            <p>Subgroup weights · {aggregation.definition.weightBasis}</p>
            <ul>{aggregation.contributions.map(({ variableId, weight, subgroupMean, weightedMean }) => (
              <li key={variableId}>
                {labels.get(variableId)} · {structuralNumber.format(weight)} × {structuralNumber.format(subgroupMean)} = {structuralNumber.format(weightedMean)}
              </li>
            ))}</ul>
            <p>{aggregation.definition.rationale}</p>
            <p>Weight source {aggregation.definition.source}</p>
          </>}
        </li>;
      })}
    </ul>
    {(timeIndexed || populationIndexed) && !!result.structuralEvidence?.length && <>
      <h3>Pinned observations</h3>
      <ul className={styles.connections}>
        {result.structuralEvidence.map(({ id, dataset, observation, transformation }) => {
          const { collectionPeriod, coverage } = observation;
          const referencePeriod = coverage?.referencePeriod;
          const population = coverage && populationLabels.get(coverage.population.entityId);
          return <li key={id}>
            <a href={`/api/knowledge/dataset-evidence/${id}`}>
              {transformation.label} · {structuralNumber.format(observation.value)} {observation.unit}
            </a>
            {population && <p>Population {population}</p>}
            {referencePeriod && <p>Reference period {referencePeriod.start} to {referencePeriod.end}</p>}
            <p>Collection period {collectionPeriod ? `${collectionPeriod.start} to ${collectionPeriod.end}` : dataset.collectionPeriod}</p>
          </li>;
        })}
      </ul>
    </>}
    {(result.ordinalMeasurement || result.ordinalMeasurements?.length) &&
      !result.gaussianMeasurement && !result.gaussianMeasurements?.length &&
      <OrdinalResponsePanel key={result.release.id} model={result} labels={labels} />}
  </section>;
}

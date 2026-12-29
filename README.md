# Cognition Architecture

Cognition Architecture is a local research and policy prototype for building, comparing, and revising scientific models. It links scientific claims and measurements to versioned evidence and executable models so researchers can inspect the assumptions behind a result and replay the computation that produced it.

## What you can do

- Explore scientific frameworks, claims, evidence, and measurement models in the Knowledge Workspace.
- Compile and run supported binary, linear-Gaussian, and Poisson models from immutable releases with explicit assumptions, priors, parameters, and uncertainty.
- Compare competing models on held-out evidence, inspect diagnostics, and record findings and review decisions. Successor releases preserve the original results and their provenance.
- Use the Policy Lab to explore interventions and inspect forecasts, implementation records, and observed outcomes. Predictive scores and causal assessments follow separate evaluation protocols.

The civic Policy Lab is the motivating application, with cases in Massachusetts ADU permitting and NYC congestion pricing. A synthetic fraction-equivalence study exercises shared comparison and review workflows in education.

## Quickstart

The app uses Next.js, React, TypeScript, and PostgreSQL. Use **Node.js 22.13.1**, **npm 11.7.0**, and a platform and account that can run embedded PostgreSQL.

In the repository root, install dependencies and start the development database.

~~~sh
npm ci
npm run db:dev
~~~

The database command applies migrations and the development seed and writes the local connection settings. Keep it running and start the app in a second terminal.

~~~sh
npm run dev
~~~

Open [the local app](http://localhost:3000). See the [development runbook](docs/DEVELOPMENT.md) for database setup, fixture preparation, and test commands.

## Project documentation

- Current capabilities, demonstrated scope, and limits. [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
- Outstanding milestones, dependencies, and closeout criteria. [ROADMAP.md](ROADMAP.md)
- Test evidence, verification scope, and acceptance history. [VERIFICATION.md](docs/VERIFICATION.md)
- Long-term aims and system design. [VISION.md](VISION.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

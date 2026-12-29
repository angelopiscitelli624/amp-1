export class KnowledgeWriteError extends Error {
  constructor(public readonly status: number, message: string, public readonly code?: string) {
    super(message);
  }
}

type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new KnowledgeWriteError(400, "Expected a JSON object.");
  }
  return value as JsonObject;
}

export function checkFields(input: JsonObject, allowed: readonly string[], label: string) {
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new KnowledgeWriteError(400, `${label} fields must be among ${allowed.join(", ")}.`);
  }
}

export function finiteNumber(input: JsonObject, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new KnowledgeWriteError(400, `${key} must be a finite number.`);
  }
  return value;
}

export function string(input: JsonObject, key: string, max = 8_000) {
  const value = input[key];
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\u0000")) {
    throw new KnowledgeWriteError(400, `${key} must be nonempty text of at most ${max} characters.`);
  }
  return value.trim();
}

export function slug(input: JsonObject, key = "slug") {
  const value = string(input, key, 100);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)) {
    throw new KnowledgeWriteError(400, `${key} must use lowercase letters, numbers, and single hyphens.`);
  }
  return value;
}

export function uuid(input: JsonObject, key: string) {
  const value = string(input, key, 36);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new KnowledgeWriteError(400, `${key} must be a UUID.`);
  }
  return value.toLowerCase();
}

export function sha256Fingerprint(input: JsonObject, key: string) {
  const hash = string(input, key, 64);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new KnowledgeWriteError(400, `${key} must be a SHA-256 fingerprint.`);
  return hash;
}

export function revision(input: JsonObject, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new KnowledgeWriteError(400, `${key} must be a positive PostgreSQL integer.`);
  }
  return value;
}

export function choice<T extends string>(input: JsonObject, key: string, values: readonly T[]): T {
  const value = values.find((candidate) => candidate === input[key]);
  if (value === undefined) {
    throw new KnowledgeWriteError(400, `${key} must be one of ${values.join(", ")}.`);
  }
  return value;
}

export function list<T>(input: JsonObject, key: string, parse: (entry: JsonObject) => T) {
  const items = input[key];
  if (!Array.isArray(items) || items.length > 500) {
    throw new KnowledgeWriteError(400, `${key} must be an array of at most 500 objects.`);
  }
  return items.map((item) => parse(object(item)));
}

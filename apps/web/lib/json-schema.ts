/**
 * Minimal JSON Schema validator (optional feature): workflows may declare their
 * input contract in `data/input.schema.json` (see the meta-agent system prompt).
 * The web UI validates run input against it client-side before launching.
 *
 * Supported subset: type (string or array of strings), enum, required,
 * properties, items, additionalProperties (boolean), minLength, maxLength,
 * minimum, maximum. Unknown keywords are ignored, so fuller JSON Schemas still
 * load — they just validate loosely in the UI.
 */

export type JsonSchema = boolean | JsonSchemaObject;
export interface JsonSchemaObject {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export function isJsonSchemaObject(v: unknown): v is JsonSchemaObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeMatches(value: unknown, t: string): boolean {
  switch (t) {
    case "object": return isJsonSchemaObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return true; // unknown type names are ignored
  }
}

/** Returns a list of human-readable errors; empty means the value is valid. */
export function validateJsonSchema(value: unknown, schema: JsonSchema, path = "input"): string[] {
  if (schema === true) return [];
  if (schema === false) return [`${path}: is not allowed by the schema`];
  const errors: string[] = [];
  const types = schema.type === undefined ? null : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types && !types.some((t) => typeMatches(value, t))) {
    return [`${path}: must be of type ${types.join(" | ")}`];
  }
  if (schema.enum && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    errors.push(`${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      errors.push(`${path}: must be at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      errors.push(`${path}: must be at most ${schema.maxLength} characters`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: must be ≥ ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: must be ≤ ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    const items = schema.items;
    if (items !== undefined) {
      for (let i = 0; i < value.length; i++) errors.push(...validateJsonSchema(value[i], items, `${path}[${i}]`));
    }
  } else if (isJsonSchemaObject(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(record, key)) errors.push(`${path}: missing required property "${key}"`);
    }
    if (schema.properties) {
      for (const [key, prop] of Object.entries(schema.properties)) {
        if (Object.hasOwn(record, key)) errors.push(...validateJsonSchema(record[key], prop, `${path}.${key}`));
      }
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(schema.properties, key)) errors.push(`${path}: property "${key}" is not allowed`);
      }
    }
  }
  return errors;
}

/** Builds a compact sample object from a schema's properties, for placeholders. */
export function sampleFromSchema(schema: JsonSchemaObject): Record<string, unknown> | null {
  const props = schema.properties;
  if (!props) return null;
  const out: Record<string, unknown> = {};
  for (const key of schema.required ?? Object.keys(props).slice(0, 3)) {
    const p = props[key];
    if (p === false || p === true || p === undefined || !isJsonSchemaObject(p)) continue;
    const t = Array.isArray(p.type) ? p.type[0] : p.type;
    if (p.enum?.length) out[key] = p.enum[0];
    else if (t === "string") out[key] = "…";
    else if (t === "number" || t === "integer") out[key] = 0;
    else if (t === "boolean") out[key] = true;
    else if (t === "array") out[key] = [];
    else if (t === "object") out[key] = {};
  }
  return Object.keys(out).length ? out : null;
}

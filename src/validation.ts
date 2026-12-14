/** Attribute validation (C#: DataAnnotations plus [SafeText]); messages follow the C# library's wording closely. */
import type { ValidationRule } from "./decorators.js";
import type { PropertyMetadata } from "./metadata.js";

const SAFE_TEXT = /^[^<>]*$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const SAFE_TEXT_PATTERN = "^[^<>]*$";

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

function check(rule: ValidationRule, value: unknown, label: string): string | null {
  const fail = (text: string) => rule.message ?? text;
  switch (rule.kind) {
    case "required":
      return isEmpty(value) ? fail(`${label} is required.`) : null;
    case "maxLength": {
      const [max] = rule.args as [number];
      return typeof value === "string" && value.length > max ? fail(`${label} must be at most ${max} characters.`) : null;
    }
    case "minLength": {
      const [min] = rule.args as [number];
      return typeof value === "string" && value.length < min ? fail(`${label} must be at least ${min} characters.`) : null;
    }
    case "range": {
      const [min, max] = rule.args as [number, number];
      return typeof value === "number" && (value < min || value > max) ? fail(`${label} must be between ${min} and ${max}.`) : null;
    }
    case "safeText": {
      const [max] = rule.args as [number];
      return typeof value === "string" && (value.length > max || !SAFE_TEXT.test(value))
        ? fail(`${label} must be at most ${max} characters and must not contain angle brackets.`) : null;
    }
    case "pattern": {
      const [regex] = rule.args as [RegExp];
      return typeof value === "string" && value !== "" && !new RegExp(regex.source, regex.flags.replace("g", "")).test(value)
        ? fail(`${label} isn't in the right format.`) : null;
    }
    case "email":
      return typeof value === "string" && value !== "" && !EMAIL.test(value) ? fail(`${label} isn't a valid email address.`) : null;
  }
}

/** Runs a property's rules; returns its error messages. */
export function validateProperty(property: PropertyMetadata, value: unknown): string[] {
  const errors: string[] = [];
  for (const rule of property.rules) {
    const error = check(rule, value, property.label);
    if (error) errors.push(error);
  }
  return errors;
}

export function isRequired(property: PropertyMetadata): boolean {
  return property.rules.some(r => r.kind === "required");
}

export function maxLengthOf(property: PropertyMetadata): number | undefined {
  const rule = property.rules.find(r => r.kind === "maxLength" || r.kind === "safeText");
  return rule ? (rule.args[0] as number) : undefined;
}

export function patternOf(property: PropertyMetadata): string | undefined {
  if (property.rules.some(r => r.kind === "safeText")) return SAFE_TEXT_PATTERN;
  const rule = property.rules.find(r => r.kind === "pattern");
  return rule ? (rule.args[0] as RegExp).source : undefined;
}

import type { z } from "zod";

type Schema = z.core.$ZodTypes;
type Shape = Record<string, Schema>;

const uncapitalized = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);
const capitalized = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
/** `step.finished`, `write-tests` and `Shift` become `stepFinished`, `writeTests` and `shift`. */
const camelCase = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+/)
    .map((part, index) => (index === 0 ? uncapitalized(part) : capitalized(part)))
    .join("");
const indent = (text: string) => text.replace(/^(?=.)/gm, "    ");

function signature(parameters: string[]): string {
  const line = `public init(${parameters.join(", ")})`;
  return line.length <= 80 ? line : `public init(\n${indent(parameters.join(",\n"))}\n)`;
}

/**
 * Translates the message formats into Swift types. The app may talk to a newer engine, which can
 * send kinds and values that didn't exist before, so those are kept as unknown and not refused.
 * Only the `sent` formats can also be written.
 */
export function swiftTypes(schemas: Record<string, unknown>, sent: unknown[]): string {
  const named = new Map<unknown, string>();
  for (const name of Object.keys(schemas).sort()) named.set(schemas[name], name);

  /** The Swift type of a field. Types without a name of their own are added to `nested`. */
  function typeOf(schema: Schema, suggestion: string, nested: string[]): string {
    const name = named.get(schema);
    if (name) return name;
    const { def } = schema._zod;
    switch (def.type) {
      case "string":
        return "format" in def && def.format === "datetime" ? "Date" : "String";
      case "number":
        return "format" in def && def.format === "safeint" ? "Int" : "Double";
      case "boolean":
        return "Bool";
      case "array":
        return `[${typeOf(def.element as Schema, suggestion.replace(/s$/, ""), nested)}]`;
      case "optional":
        return `${typeOf(def.innerType as Schema, suggestion, nested)}?`;
      // The engine always fills in the default before it sends something.
      case "default":
        return typeOf(def.innerType as Schema, suggestion, nested);
      case "object":
      case "enum":
      case "union":
        nested.push(declare(suggestion, schema));
        return suggestion;
      default:
        throw new Error(`No Swift type for ${def.type} (${suggestion})`);
    }
  }

  function declare(name: string, schema: Schema): string {
    const { def } = schema._zod;
    const coding = sent.includes(schema) ? "Codable" : "Decodable";
    if (def.type === "object") return struct(name, def.shape as Shape, coding);
    if (def.type === "enum") return stringEnum(name, Object.values(def.entries).map(String));
    if (def.type === "union" && "discriminator" in def) {
      return taggedEnum(name, def.discriminator as string, def.options as Schema[], coding);
    }
    throw new Error(`No Swift type for ${name}`);
  }

  function struct(name: string, shape: Shape, coding = "Decodable"): string {
    const nested: string[] = [];
    const fields = Object.entries(shape).map(([field, schema]) => ({
      field,
      type: typeOf(schema, capitalized(field), nested),
    }));
    const parameters = fields.map(
      ({ field, type }) => `${field}: ${type}${type.endsWith("?") ? " = nil" : ""}`,
    );
    const members = [
      fields.map(({ field, type }) => `public var ${field}: ${type}`).join("\n"),
      `${signature(parameters)} {\n${indent(
        fields.map(({ field }) => `self.${field} = ${field}`).join("\n"),
      )}\n}`,
      ...nested,
    ];
    return `public struct ${name}: ${coding}, Hashable, Sendable {\n${indent(members.join("\n\n"))}\n}`;
  }

  function stringEnum(name: string, values: string[]): string {
    const each = (line: (value: string) => string) => values.map(line).join("\n");
    return `public enum ${name}: RawRepresentable, Codable, Hashable, Sendable {
${indent(each((value) => `case ${camelCase(value)}`))}
    /// A value this version doesn't know.
    case unknown(String)

    public init(rawValue: String) {
        switch rawValue {
${indent(indent(each((value) => `case "${value}": self = .${camelCase(value)}`)))}
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
${indent(indent(each((value) => `case .${camelCase(value)}: "${value}"`)))}
        case .unknown(let value): value
        }
    }
}`;
  }

  /** A union told apart by one field. Each kind with other fields gets a struct for them. */
  function taggedEnum(name: string, tag: string, options: Schema[], coding: string): string {
    const nested: string[] = [];
    let tagType = "String";
    const kinds = options.map((option) => {
      if (option._zod.def.type !== "object") throw new Error(`${name} has a kind without fields`);
      const { [tag]: literal, ...fields } = option._zod.def.shape as Shape;
      const value = literal?._zod.def.type === "literal" ? literal._zod.def.values[0] : undefined;
      if (typeof value === "boolean") tagType = "Bool";
      else if (typeof value !== "string") throw new Error(`${name} has a kind without a name`);
      const kind =
        typeof value === "string" ? camelCase(value) : value ? tag : `not${capitalized(tag)}`;
      const type = Object.keys(fields).length > 0 ? capitalized(kind) : undefined;
      if (type) nested.push(struct(type, fields, coding));
      return { kind, type, literal: JSON.stringify(value) };
    });
    const isOpen = tagType === "String";
    const cases = kinds.map(({ kind, type }) => `case ${kind}${type ? `(${type})` : ""}`);
    const reads = kinds.map(({ kind, type, literal }) =>
      type
        ? `case ${literal}: self = .${kind}(try ${type}(from: decoder))`
        : `case ${literal}: self = .${kind}`,
    );
    if (isOpen) {
      cases.push("/// A kind this version doesn't know.", "case unknown(String)");
      reads.push("default: self = .unknown(kind)");
    }
    const writes = kinds.map(({ kind, type, literal }) =>
      type
        ? `case .${kind}(let value):\n    try container.encode(${literal}, forKey: .${tag})\n    try value.encode(to: encoder)`
        : `case .${kind}: try container.encode(${literal}, forKey: .${tag})`,
    );
    if (isOpen) {
      writes.push(`case .unknown(let kind): try container.encode(kind, forKey: .${tag})`);
    }
    const encode = `public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: Tag.self)
    switch self {
${indent(writes.join("\n"))}
    }
}`;
    const members = coding === "Codable" ? [encode, ...nested] : nested;
    return `public enum ${name}: ${coding}, Hashable, Sendable {
${indent(cases.join("\n"))}

    private enum Tag: String, CodingKey { case ${tag} }

    public init(from decoder: any Decoder) throws {
        let kind = try decoder.container(keyedBy: Tag.self).decode(${tagType}.self, forKey: .${tag})
        switch kind {
${indent(indent(reads.join("\n")))}
        }
    }

${indent(members.join("\n\n"))}
}`;
  }

  const declarations = [...named].map(([schema, name]) => declare(name, schema as Schema));
  return `// Generated from packages/protocol by "npm run swift-types". Don't edit it by hand.

import Foundation

${declarations.join("\n\n")}
`.replace(/[ \t]+$/gm, "");
}

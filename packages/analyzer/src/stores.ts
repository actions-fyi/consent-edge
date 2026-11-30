/**
 * Reads a store definition from source: `table`, `kv`, `r2` or `queue` with literal arguments.
 */
import ts from "typescript";
import { SDK_COLUMNS, type StoreKind } from "./sdk-api.ts";
import type { StoreDef } from "./value.ts";

/** The text of a string literal, or `undefined`. */
export function literal(node: ts.Node | undefined): string | undefined {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

/** The name of a member of an object literal, when it is written out. */
export function memberName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function property(node: ts.Node | undefined, name: string): ts.Expression | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
  for (const member of node.properties) {
    if (ts.isPropertyAssignment(member) && memberName(member.name) === name) {
      return member.initializer;
    }
  }
  return undefined;
}

function columnsOf(
  node: ts.Expression | undefined,
  sdkName: (callee: ts.Expression) => string | undefined,
): { columns: Map<string, string | undefined>; complete: boolean } {
  const columns = new Map<string, string | undefined>();
  if (!node || !ts.isObjectLiteralExpression(node)) return { columns, complete: false };
  let complete = true;
  for (const member of node.properties) {
    const name = ts.isPropertyAssignment(member) ? memberName(member.name) : undefined;
    if (!ts.isPropertyAssignment(member) || name === undefined) {
      complete = false;
      continue;
    }
    const call = member.initializer;
    const helper = ts.isCallExpression(call) ? sdkName(call.expression) : undefined;
    const known = (SDK_COLUMNS as readonly string[]).includes(helper ?? "");
    columns.set(name, known && ts.isCallExpression(call) ? literal(call.arguments[0]) : undefined);
  }
  return { columns, complete };
}

/**
 * The store a call defines. What is not a literal is left `undefined`; data of such a store has
 * no label and is reported.
 */
export function readStore(
  kind: StoreKind,
  call: ts.CallExpression,
  sdkName: (callee: ts.Expression) => string | undefined,
): StoreDef {
  const binding = literal(call.arguments[0]);
  if (kind === "table") {
    const name = literal(call.arguments[1]);
    const { columns, complete } = columnsOf(property(call.arguments[2], "columns"), sdkName);
    return {
      kind,
      target: `d1:${binding ?? "?"}.${name ?? "?"}`,
      columns,
      complete: complete && binding !== undefined && name !== undefined,
    };
  }
  const definition = call.arguments[1];
  const declaration = literal(property(definition, "declaration"));
  const prefix = literal(property(definition, "prefix")) ?? "";
  return {
    kind,
    target: kind === "queue" ? `queue:${binding ?? "?"}` : `${kind}:${binding ?? "?"}/${prefix}`,
    declaration,
    complete: binding !== undefined && declaration !== undefined,
  };
}

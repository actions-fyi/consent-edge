/**
 * Reads a literal value back from a TypeScript module: what `export const build = { … } as const`
 * holds, without running the module. The CLI uses it to tell whether an emitted module is stale,
 * however a formatter has laid it out.
 */
import ts from "typescript";

/** Thrown inside {@link toValue} for an expression that is not a literal. */
class NotLiteral extends Error {}

function toValue(node: ts.Expression): unknown {
  if (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    return toValue(node.expression);
  }
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return -Number(node.operand.text);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(toValue);
  if (ts.isObjectLiteralExpression(node)) {
    const entries = node.properties.map((member): [string, unknown] => {
      if (!ts.isPropertyAssignment(member)) throw new NotLiteral();
      const name = member.name;
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name) && !ts.isNumericLiteral(name)) {
        throw new NotLiteral();
      }
      return [name.text, toValue(member.initializer)];
    });
    return Object.fromEntries(entries);
  }
  throw new NotLiteral();
}

/**
 * The JSON value of the exported constant `name` in the module text, or `undefined` when the
 * module has no such export or its value is not a literal.
 */
export function readExportedLiteral(source: string, name: string): unknown {
  const file = ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, false);
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      if (!declaration.initializer) return undefined;
      try {
        return toValue(declaration.initializer);
      } catch (error) {
        if (error instanceof NotLiteral) return undefined;
        throw error;
      }
    }
  }
  return undefined;
}

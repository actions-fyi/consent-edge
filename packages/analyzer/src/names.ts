/**
 * Names for places in the code: a file and a symbol, without line numbers, so that moving code
 * inside a file is no difference (protocol §13, `at`).
 */
import path from "node:path";
import ts from "typescript";

/** Replaces everything that is not printable ASCII, and spaces, so that a name fits a graph. */
export function printable(text: string): string {
  return text.replace(/[^!-~]+/g, "_");
}

/** The first argument of a call when it is a string literal. */
export function firstLiteral(call: ts.CallExpression): string | undefined {
  const first = call.arguments[0];
  return first && ts.isStringLiteralLike(first) ? first.text : undefined;
}

function propertyName(name: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

/**
 * The name of a function: its own, that of the variable or member it is the value of, or, for a
 * function passed to a call, the call (`app.post(/signup)`).
 */
export function functionName(fn: ts.FunctionLikeDeclaration): string {
  if (ts.isConstructorDeclaration(fn)) return className(fn.parent) + ".constructor";
  const own = propertyName(fn.name);
  if (own !== undefined) {
    return ts.isClassLike(fn.parent) ? `${className(fn.parent)}.${own}` : own;
  }
  let call: ts.CallExpression | undefined;
  let parent: ts.Node = fn.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isCallExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isAwaitExpression(parent)
  ) {
    if (ts.isCallExpression(parent)) {
      call ??= parent;
      // Only a function wrapped by a curried call, as in declaration("id")(fn), takes the name of
      // what the call's result is assigned to. Any other argument is named by its call.
      if (!ts.isCallExpression(parent.expression)) break;
    }
    parent = parent.parent;
  }
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent)
  ) {
    const name = propertyName(parent.name);
    if (name !== undefined) return name;
  }
  if (ts.isExportAssignment(parent) && !call) return "default";
  if (call) {
    const callee = call.expression.getText().replace(/\s+/g, "");
    return `${callee.slice(0, 64)}(${firstLiteral(call) ?? ""})`;
  }
  return "<anonymous>";
}

function className(node: ts.ClassLikeDeclaration): string {
  return node.name?.text ?? "<class>";
}

/** The function that directly contains a node, if any. */
export function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current) && "body" in current) {
      return current as ts.FunctionLikeDeclaration;
    }
  }
  return undefined;
}

/** A file's path relative to the project root, with forward slashes. */
export function relativeFile(root: string, file: ts.SourceFile): string {
  return path.relative(root, file.fileName).split(path.sep).join("/");
}

/**
 * Where a node is: `<file>#<symbol>`. The symbol is the chain of the functions around it, outer
 * first; `<module>` at the top level.
 */
export function placeOf(root: string, node: ts.Node): string {
  const chain: string[] = [];
  const self = ts.isFunctionLike(node) && "body" in node ? node : undefined;
  for (
    let fn = (self as ts.FunctionLikeDeclaration | undefined) ?? enclosingFunction(node);
    fn;
    fn = enclosingFunction(fn)
  ) {
    chain.unshift(functionName(fn));
  }
  const symbol = chain.length === 0 ? "<module>" : chain.join(".");
  return printable(`${relativeFile(root, node.getSourceFile())}#${symbol}`).slice(0, 200);
}

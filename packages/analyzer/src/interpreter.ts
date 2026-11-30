/**
 * Follows the code of a project and records its data paths.
 *
 * It is an abstract interpreter: every expression has a {@link Value} that says which graph
 * nodes' data it may carry. Calls into functions of the project are followed with the values of
 * their arguments, across modules. The SDK's calls make the nodes (`sdk-api.ts`); reads of the
 * request, of `env` and the global `fetch` make inputs that are read around the SDK. A call the
 * analysis cannot follow makes a node without a label, so that it is reported and not guessed.
 */
import ts from "typescript";
import { GraphBuilder, type NodeSpec } from "./builder.ts";
import { enclosingFunction, printable, relativeFile } from "./names.ts";
import type { Project } from "./project.ts";
import {
  ROUTER_METHODS,
  ROUTER_MODULE,
  SDK_INPUTS,
  SDK_MODULE,
  SDK_STORES,
  STORE_READS,
  STORE_WRITES,
  type InputSource,
  type StoreKind,
} from "./sdk-api.ts";
import { literal, memberName, readStore } from "./stores.ts";
import {
  dataOf,
  EMPTY,
  fingerprint,
  ofNodes,
  union,
  value,
  type FnRef,
  type RawKind,
  type Route,
  type Router,
  type StoreDef,
  type Value,
} from "./value.ts";

type Fn = ts.FunctionLikeDeclaration;

/** What following a handler found. */
export interface Effects {
  /** The handles of the input nodes that were read. */
  inputs: Set<string>;
  /** The handles of every node the code makes: inputs, steps and outputs. */
  nodes: Set<string>;
  /** Whether the code answers with HTML. */
  page: boolean;
}

/** No effects yet. */
export function noEffects(): Effects {
  return { inputs: new Set(), nodes: new Set(), page: false };
}

/** Adds what `from` found to `into`. */
export function mergeEffects(into: Effects, from: Effects): void {
  for (const input of from.inputs) into.inputs.add(input);
  for (const node of from.nodes) into.nodes.add(node);
  into.page ||= from.page;
}

/** Something in the project the analysis cannot work with. */
export interface AnalyzerProblem {
  code: "route_not_literal" | "unsupported_route" | "no_entry";
  /** Path relative to the project root, with forward slashes. */
  file: string;
  line: number;
  column: number;
  message: string;
}

/** The handlers an app hands to `withConsentedge`. */
export interface WrappedHandlers {
  fetch?: Value;
  queue?: Value;
  scheduled?: Value;
  site: ts.Node;
}

interface Step {
  handle: string;
  declaration: string | undefined;
}

interface Frame {
  id: number;
  /** The function being followed; `undefined` at the top level of a module or of an entry. */
  fn: Fn | undefined;
  env: Map<ts.Node, Value>;
  step: Step | undefined;
  returns: Value;
  effects: Effects;
}

const EXTERNAL = value({ external: true });
const rawValue = (kind: RawKind): Value => value({ raw: new Set([kind]) });
/** How deep calls are followed before the analysis stops going further. */
const MAX_DEPTH = 150;
/** How many re-exports an import is followed through. */
const MAX_HOPS = 16;
/** How much of a callee's text goes into a node's key. */
const MAX_CALLEE = 64;
/** A loop is read twice, so that what a later statement binds reaches an earlier one. */
const LOOP_PASSES = 2;

const REQUEST_BODY = new Set(["json", "text", "formData", "arrayBuffer", "blob", "bytes", "body"]);
const ROUTER_REQUEST: Readonly<Record<string, InputSource>> = {
  json: "body",
  text: "body",
  formData: "body",
  arrayBuffer: "body",
  blob: "body",
  parseBody: "body",
  valid: "body",
  query: "query",
  queries: "query",
  header: "headers",
  param: "params",
};

function skip(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** Whether a node is the name of a member: an identifier or a private one (`#name`). */
function isName(node: ts.Node): boolean {
  return ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
}

function hostOf(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined;
  return new URL(url).hostname || undefined;
}

function strings(node: ts.Expression | undefined): string[] | undefined {
  if (!node) return undefined;
  const one = literal(node);
  if (one !== undefined) return [one];
  if (!ts.isArrayLiteralExpression(node)) return undefined;
  const all = node.elements.map((element) => literal(element));
  return all.every((entry) => entry !== undefined) ? all : undefined;
}

/** The interpreter of one project. */
export class Interpreter {
  readonly builder: GraphBuilder;
  /** Every router the project makes, in the order found. */
  readonly routers: Router[] = [];
  /** Every call of `withConsentedge`. */
  readonly wrapped: WrappedHandlers[] = [];
  readonly problems: AnalyzerProblem[] = [];

  readonly #project: Project;
  readonly #checker: ts.TypeChecker;
  readonly #reach: (declaration: string) => string[];
  readonly #stack: Frame[] = [];
  readonly #module = new Map<ts.Node, Value>();
  readonly #moduleDone = new Set<ts.Node>();
  readonly #escaped = new Map<ts.Node, Value>();
  readonly #returns = new Map<Fn, Value>();
  readonly #cache = new Map<string, { returns: Value; effects: Effects }>();
  #frames = 0;

  /** `reach` gives a declaration and everything it depends on, directly or through others. */
  constructor(project: Project, reach: (declaration: string) => string[]) {
    this.#project = project;
    this.#checker = project.checker;
    this.#reach = reach;
    this.builder = new GraphBuilder(project.root);
  }

  /** Reads the top level of every module: stores, routers, routes and `withConsentedge`. */
  runModules(): void {
    for (const file of this.#project.files) {
      this.#push(undefined, this.#module, undefined);
      for (const statement of file.statements) this.#walk(statement);
      this.#stack.pop();
    }
  }

  /**
   * Follows the functions of `handler` as one entry, with the given arguments; parameters beyond
   * them get `fill`. Returns what was found.
   */
  run(handler: Value, args: readonly Value[], fill: Value = EMPTY): Effects {
    const frame = this.#push(undefined, new Map(), undefined);
    for (const fn of handler.fns) this.#invoke(fn, args, fill);
    this.#stack.pop();
    return frame.effects;
  }

  // ---------------------------------------------------------------------------------------------
  // Frames and bindings
  // ---------------------------------------------------------------------------------------------

  #push(fn: Fn | undefined, env: Map<ts.Node, Value>, step: Step | undefined): Frame {
    const frame: Frame = {
      id: ++this.#frames,
      fn,
      env,
      step,
      returns: EMPTY,
      effects: noEffects(),
    };
    this.#stack.push(frame);
    return frame;
  }

  /** Adds a node to the graph, or finds it again, and notes that the current code makes it. */
  #node(site: ts.Node, spec: NodeSpec): string {
    const handle = this.builder.node(site, spec);
    this.#frame().effects.nodes.add(handle);
    return handle;
  }

  #frame(): Frame {
    const frame = this.#stack.at(-1);
    if (!frame) throw new Error("The interpreter has no frame");
    return frame;
  }

  #problem(site: ts.Node, code: AnalyzerProblem["code"], message: string): void {
    const file = site.getSourceFile();
    const position = file.getLineAndCharacterOfPosition(site.getStart());
    this.problems.push({
      code,
      file: relativeFile(this.#project.root, file),
      line: position.line + 1,
      column: position.character + 1,
      message,
    });
  }

  /** The symbol a name stands for, through imports. `undefined` when it cannot be resolved. */
  #symbol(node: ts.Node): ts.Symbol | undefined {
    const symbol = this.#checker.getSymbolAtLocation(node);
    return symbol ? this.#resolve(symbol) : undefined;
  }

  #resolve(symbol: ts.Symbol): ts.Symbol | undefined {
    if (!(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
    const target = this.#checker.getAliasedSymbol(symbol);
    return target.declarations?.length ? target : undefined;
  }

  /** The declaration of a name when it is in a file of the project. */
  #declarationOf(node: ts.Node): ts.Declaration | undefined {
    const symbol = this.#symbol(node);
    const declarations = symbol?.declarations ?? [];
    const declaration =
      declarations.find((entry) => ts.isFunctionLike(entry) && "body" in entry && entry.body) ??
      symbol?.valueDeclaration ??
      declarations[0];
    return declaration && this.#project.isProjectFile(declaration.getSourceFile())
      ? declaration
      : undefined;
  }

  /** The module and exported name an identifier is imported as, for the SDK and the router. */
  #imported(node: ts.Expression): { module: string; name: string } | undefined {
    const expression = skip(node);
    if (!ts.isIdentifier(expression)) return undefined;
    let symbol = this.#checker.getSymbolAtLocation(expression);
    for (let hops = 0; symbol && hops < MAX_HOPS; hops++) {
      const declaration = symbol.declarations?.[0];
      if (!declaration) return undefined;
      let from: ts.Expression | undefined;
      if (ts.isImportSpecifier(declaration)) {
        from = declaration.parent.parent.parent.moduleSpecifier;
      } else if (ts.isExportSpecifier(declaration)) {
        from = declaration.parent.parent.moduleSpecifier;
      } else {
        return undefined;
      }
      if (from && ts.isStringLiteral(from) && [SDK_MODULE, ROUTER_MODULE].includes(from.text)) {
        return { module: from.text, name: (declaration.propertyName ?? declaration.name).text };
      }
      if (!(symbol.flags & ts.SymbolFlags.Alias)) return undefined;
      symbol = this.#checker.getImmediateAliasedSymbol(symbol);
    }
    return undefined;
  }

  /** The SDK export a callee is, by its import. */
  #sdkName = (callee: ts.Expression): string | undefined => {
    const imported = this.#imported(callee);
    return imported?.module === SDK_MODULE ? imported.name : undefined;
  };

  #lookup(node: ts.Identifier): Value {
    if (node.text === "undefined") return EMPTY;
    const symbol = this.#symbol(node);
    return symbol ? this.#symbolValue(symbol) : EXTERNAL;
  }

  #symbolValue(symbol: ts.Symbol): Value {
    const declarations = symbol.declarations ?? [];
    const declaration =
      declarations.find((entry) => ts.isFunctionDeclaration(entry) && entry.body) ??
      symbol.valueDeclaration ??
      declarations[0];
    if (!declaration || !this.#project.isProjectFile(declaration.getSourceFile())) return EXTERNAL;
    if (ts.isFunctionDeclaration(declaration)) {
      return declaration.body ? value({ fns: [{ node: declaration }] }) : EXTERNAL;
    }
    if (
      ts.isParameter(declaration) ||
      ts.isVariableDeclaration(declaration) ||
      ts.isBindingElement(declaration)
    ) {
      return this.#bound(declaration);
    }
    return EMPTY;
  }

  /** The value bound to a parameter, a variable or an element of a destructuring. */
  #bound(declaration: ts.Node): Value {
    const owner = enclosingFunction(declaration);
    if (!owner) {
      this.#ensureModule(declaration);
      return this.#module.get(declaration) ?? EMPTY;
    }
    for (let index = this.#stack.length - 1; index >= 0; index--) {
      const frame = this.#stack[index];
      if (frame?.fn === owner) {
        return frame.env.get(declaration) ?? this.#escaped.get(declaration) ?? EMPTY;
      }
    }
    return this.#escaped.get(declaration) ?? EMPTY;
  }

  /** Evaluates the module-level variable a declaration belongs to, once. */
  #ensureModule(declaration: ts.Node): void {
    let root = declaration;
    while (ts.isBindingElement(root)) root = root.parent.parent;
    if (!ts.isVariableDeclaration(root) || this.#moduleDone.has(root)) return;
    this.#moduleDone.add(root);
    if (!root.initializer) return;
    this.#push(undefined, this.#module, undefined);
    const initial = this.#eval(root.initializer);
    this.#stack.pop();
    this.#bind(root.name, initial, this.#module);
  }

  #bind(name: ts.BindingName, bound: Value, env: Map<ts.Node, Value>): void {
    if (ts.isIdentifier(name)) {
      env.set(name.parent, union(env.get(name.parent) ?? EMPTY, bound));
      return;
    }
    const whole: Value = { ...bound, fns: [] };
    delete (whole as { props?: unknown }).props;
    for (const element of name.elements) {
      if (ts.isOmittedExpression(element)) continue;
      let inner = whole;
      if (ts.isObjectBindingPattern(name) && !element.dotDotDotToken) {
        const key = element.propertyName ?? element.name;
        const text = ts.isBindingName(key) && !ts.isIdentifier(key) ? undefined : memberName(key);
        if (text !== undefined) {
          const member = bound.props?.get(text);
          inner = union(
            member ?? value({ nodes: bound.nodes, external: bound.external }),
            bound.raw.size > 0 ? this.#rawMember(bound.raw, text, element) : EMPTY,
          );
        }
      }
      if (element.initializer) inner = union(inner, this.#eval(element.initializer));
      this.#bind(element.name, inner, env);
    }
  }

  #assign(target: ts.Expression, assigned: Value): void {
    const left = skip(target);
    if (!ts.isIdentifier(left)) return;
    const declaration = this.#declarationOf(left);
    if (
      !declaration ||
      !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration)) ||
      !ts.isIdentifier(declaration.name)
    ) {
      return;
    }
    const owner = enclosingFunction(declaration);
    if (!owner) {
      this.#ensureModule(declaration);
      this.#bind(declaration.name, assigned, this.#module);
      return;
    }
    const frame = this.#stack.findLast((entry) => entry.fn === owner);
    this.#bind(declaration.name, assigned, frame?.env ?? this.#escaped);
  }

  // ---------------------------------------------------------------------------------------------
  // Statements
  // ---------------------------------------------------------------------------------------------

  #walk(node: ts.Node): void {
    if (
      ts.isFunctionLike(node) ||
      ts.isClassLike(node) ||
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isModuleDeclaration(node)
    ) {
      return;
    }
    if (ts.isExpression(node)) {
      this.#eval(node);
      return;
    }
    const frame = this.#frame();
    if (ts.isVariableDeclaration(node)) {
      if (!frame.fn && !enclosingFunction(node)) {
        this.#ensureModule(node);
      } else {
        this.#bind(node.name, node.initializer ? this.#eval(node.initializer) : EMPTY, frame.env);
      }
      return;
    }
    if (ts.isReturnStatement(node)) {
      if (node.expression) frame.returns = union(frame.returns, this.#eval(node.expression));
      return;
    }
    if (ts.isExportAssignment(node)) {
      this.#eval(node.expression);
      return;
    }
    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const iterated = this.#eval(node.expression);
      if (ts.isVariableDeclarationList(node.initializer)) {
        const each = ts.isForOfStatement(node) ? iterated : EMPTY;
        for (const declaration of node.initializer.declarations) {
          this.#bind(declaration.name, each, frame.env);
        }
      }
      for (let pass = 0; pass < LOOP_PASSES; pass++) this.#walk(node.statement);
      return;
    }
    const passes = ts.isIterationStatement(node, false) ? LOOP_PASSES : 1;
    for (let pass = 0; pass < passes; pass++) ts.forEachChild(node, (child) => this.#walk(child));
  }

  // ---------------------------------------------------------------------------------------------
  // Expressions
  // ---------------------------------------------------------------------------------------------

  #eval(node: ts.Expression): Value {
    if (ts.isIdentifier(node)) return this.#lookup(node);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      return value({ fns: [{ node }] });
    }
    if (ts.isClassExpression(node)) return EMPTY;
    if (ts.isCallExpression(node)) return this.#call(node);
    if (ts.isNewExpression(node)) return this.#construct(node);
    if (ts.isPropertyAccessExpression(node)) {
      return this.#member(this.#eval(node.expression), node.name.text, node, node.name);
    }
    if (ts.isElementAccessExpression(node)) {
      const receiver = this.#eval(node.expression);
      const key = literal(node.argumentExpression);
      if (key !== undefined) return this.#member(receiver, key, node, node.argumentExpression);
      this.#eval(node.argumentExpression);
      return union(
        receiver.raw.has("env") ? this.#rawMember(new Set(["env"]), "*", node) : EMPTY,
        value({ nodes: receiver.nodes, raw: receiver.raw, external: receiver.external }),
      );
    }
    if (ts.isObjectLiteralExpression(node)) return this.#object(node);
    if (ts.isStringLiteralLike(node)) {
      // A media type of HTML, as in "text/html; charset=utf-8"; not "text/plain".
      if (/^text\/html\b/i.test(node.text)) this.#frame().effects.page = true;
      return EMPTY;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const assigned = this.#eval(node.right);
      if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) this.#eval(node.left);
      this.#assign(node.left, assigned);
      return assigned;
    }
    let out = EMPTY;
    this.#children(node, (child) => {
      out = union(out, this.#eval(child));
    });
    return out;
  }

  /** Calls `visit` for the expressions directly inside a node, through what is not one. */
  #children(node: ts.Node, visit: (child: ts.Expression) => void): void {
    ts.forEachChild(node, (child) => {
      if (ts.isTypeNode(child) || ts.isBlock(child) || ts.isDecorator(child)) return;
      if (ts.isExpression(child)) visit(child);
      else if (!ts.isFunctionLike(child)) this.#children(child, visit);
    });
  }

  #object(node: ts.ObjectLiteralExpression): Value {
    const props = new Map<string, Value>();
    let all = EMPTY;
    for (const member of node.properties) {
      let name: string | undefined;
      let entry = EMPTY;
      if (ts.isPropertyAssignment(member)) {
        name = memberName(member.name);
        if (ts.isComputedPropertyName(member.name)) this.#eval(member.name.expression);
        entry = this.#eval(member.initializer);
      } else if (ts.isShorthandPropertyAssignment(member)) {
        name = member.name.text;
        const symbol = this.#checker.getShorthandAssignmentValueSymbol(member);
        const resolved = symbol ? this.#resolve(symbol) : undefined;
        entry = resolved ? this.#symbolValue(resolved) : EXTERNAL;
      } else if (ts.isSpreadAssignment(member)) {
        entry = this.#eval(member.expression);
        for (const [key, spread] of entry.props ?? []) props.set(key, spread);
      } else if (ts.isMethodDeclaration(member)) {
        name = memberName(member.name);
        entry = value({ fns: [this.#functionRef(member)] });
      }
      if (name !== undefined) props.set(name, entry);
      all = union(all, entry);
    }
    return { ...value({ nodes: all.nodes }), props };
  }

  /** A function of the project, with its marker when a decorator ties it to a declaration. */
  #functionRef(node: Fn): FnRef {
    const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
    for (const decorator of decorators) {
      const expression = skip(decorator.expression);
      if (
        ts.isCallExpression(expression) &&
        this.#sdkName(expression.expression) === "declaration"
      ) {
        return { node, marker: { id: literal(expression.arguments[0]) }, form: "decorator" };
      }
    }
    return { node };
  }

  #member(receiver: Value, name: string, site: ts.Node, nameNode: ts.Node): Value {
    const raw = receiver.raw.size > 0 ? this.#rawMember(receiver.raw, name, site) : EMPTY;
    const known = receiver.props?.get(name);
    if (known) return union(raw, known);
    const declaration = isName(nameNode) ? this.#declarationOf(nameNode) : undefined;
    if (declaration) {
      if (ts.isMethodDeclaration(declaration) && declaration.body) {
        return union(raw, value({ fns: [this.#functionRef(declaration)] }));
      }
      const initial = ts.isPropertyDeclaration(declaration) ? declaration.initializer : undefined;
      if (initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial))) {
        return union(raw, value({ fns: [{ node: initial }] }));
      }
    }
    return union(
      raw,
      value({ nodes: receiver.nodes, routers: receiver.routers, external: receiver.external }),
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Reads around the SDK
  // ---------------------------------------------------------------------------------------------

  #rawInput(site: ts.Node, source: InputSource, name?: string): Value {
    const handle = this.#node(site, {
      kind: "input",
      key: ["raw", source, ...(name === undefined ? [] : [name])].join(":"),
      labels: [],
      source,
      name,
      sdk: false,
      opaque: "Read around the SDK: the data has no label",
    });
    this.#frame().effects.inputs.add(handle);
    return ofNodes(handle);
  }

  #rawMember(kinds: ReadonlySet<RawKind>, name: string, site: ts.Node): Value {
    let out = EMPTY;
    for (const kind of kinds) {
      if (kind === "request") {
        if (REQUEST_BODY.has(name)) out = union(out, this.#rawInput(site, "body"));
        else if (name === "headers") out = union(out, this.#rawInput(site, "headers"));
        else if (name === "url") out = union(out, rawValue("url"));
        else if (name === "clone") out = union(out, rawValue("request"));
      } else if (kind === "context") {
        if (name === "req") out = union(out, rawValue("router-request"));
        else if (name === "env") out = union(out, rawValue("env"));
        else if (name === "html") this.#frame().effects.page = true;
      } else if (kind === "router-request") {
        const source = Object.hasOwn(ROUTER_REQUEST, name) ? ROUTER_REQUEST[name] : undefined;
        if (source) out = union(out, this.#rawInput(site, source));
        else if (name === "raw") out = union(out, rawValue("request"));
        else if (name === "url") out = union(out, rawValue("url"));
      } else if (kind === "env") {
        out = union(out, this.#rawInput(site, "store", `env:${name}`));
      } else if (kind === "url") {
        if (["searchParams", "search", "href"].includes(name)) {
          out = union(out, this.#rawInput(site, "query"));
        }
      } else if (name === "body") {
        out = union(out, this.#rawInput(site, "store", "queue-message"));
      } else if (name === "messages") {
        out = union(out, rawValue("batch"));
      }
    }
    return out;
  }

  /** The global `fetch`: an input read around the SDK, and a way out for what is passed to it. */
  #bareFetch(node: ts.CallExpression): Value {
    const args = this.#args(node);
    const host = hostOf(literal(node.arguments[0]));
    const input = this.#rawInput(node, "external", host);
    const data = union(...args.map(dataOf));
    if (data.nodes.size > 0) {
      const output = this.#node(node, {
        kind: "output",
        key: ["fetch", ...(host === undefined ? [] : [host])].join(":"),
        labels: [],
        sink: "host",
        target: host,
      });
      this.builder.edges(data.nodes, output);
    }
    return input;
  }

  // ---------------------------------------------------------------------------------------------
  // Calls
  // ---------------------------------------------------------------------------------------------

  #args(node: ts.CallExpression | ts.NewExpression): Value[] {
    return (node.arguments ?? []).map((argument) => this.#eval(argument));
  }

  #call(node: ts.CallExpression): Value {
    const callee = skip(node.expression);
    if (callee.kind === ts.SyntaxKind.ImportKeyword || callee.kind === ts.SyntaxKind.SuperKeyword) {
      return this.#external(EMPTY, node, this.#args(node));
    }
    // declaration("<id>")(function): the function is declaration code.
    if (ts.isCallExpression(callee) && this.#sdkName(callee.expression) === "declaration") {
      const id = literal(callee.arguments[0]);
      const wrapped = node.arguments[0] ? this.#eval(node.arguments[0]) : EMPTY;
      if (wrapped.fns.length === 0) {
        return this.#dynamic(node, [wrapped], "The function tied to the declaration is not known");
      }
      return value({
        fns: wrapped.fns.map((fn) => ({ node: fn.node, marker: { id }, form: "wrapper" })),
      });
    }
    const sdk = this.#sdkName(callee);
    if (sdk !== undefined) return this.#sdkCall(sdk, node);

    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
      const nameNode = ts.isPropertyAccessExpression(callee)
        ? callee.name
        : callee.argumentExpression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : literal(nameNode);
      const object = skip(callee.expression);
      if (name === undefined) {
        const receiver = this.#eval(callee.expression);
        this.#eval(nameNode);
        return this.#dynamic(
          node,
          [receiver, ...this.#args(node)],
          "A call through a computed member cannot be followed",
        );
      }
      if (
        name === "fetch" &&
        ts.isIdentifier(object) &&
        ["globalThis", "self"].includes(object.text) &&
        !this.#declarationOf(object)
      ) {
        return this.#bareFetch(node);
      }
      const receiver = this.#eval(callee.expression);
      if (receiver.stores.length > 0) return this.#storeCall(receiver.stores, name, node);
      if (receiver.routers.length > 0) return this.#routerCall(receiver.routers, name, node);
      if (receiver.fns.length > 0 && ["call", "apply", "bind"].includes(name)) {
        const args = this.#args(node);
        if (name === "bind") return value({ fns: receiver.fns });
        const passed = name === "call" ? args.slice(1) : [];
        const fill = name === "apply" ? union(...args.slice(1).map(dataOf)) : EMPTY;
        return union(...receiver.fns.map((fn) => this.#invoke(fn, passed, fill)));
      }
      const member = this.#member(receiver, name, callee, nameNode);
      const args = this.#args(node);
      if (member.fns.length > 0) {
        return union(...member.fns.map((fn) => this.#invoke(fn, args)));
      }
      if (member.benign) return EMPTY;
      if (receiver.raw.size > 0) return union(member, ...args.map(dataOf));
      if (!receiver.external && isName(nameNode) && this.#declarationOf(nameNode)) {
        return this.#dynamic(
          node,
          [receiver, ...args],
          "The member called is not a known function",
        );
      }
      return this.#external(receiver, node, args);
    }

    if (ts.isIdentifier(callee) && callee.text === "fetch" && !this.#declarationOf(callee)) {
      return this.#bareFetch(node);
    }
    const target = this.#eval(callee);
    const args = this.#args(node);
    if (target.benign) return EMPTY;
    if (target.fns.length > 0) return union(...target.fns.map((fn) => this.#invoke(fn, args)));
    if (target.external) return this.#external(EMPTY, node, args);
    return this.#dynamic(node, args, "The function called is not known");
  }

  #construct(node: ts.NewExpression): Value {
    const args = this.#args(node);
    if (this.#imported(node.expression)?.module === ROUTER_MODULE) {
      const router: Router = { id: this.routers.length + 1, base: "", routes: [], mounts: [] };
      this.routers.push(router);
      return value({ routers: [router] });
    }
    const raw = new Set<RawKind>();
    for (const arg of args) {
      for (const kind of arg.raw) if (kind === "url" || kind === "request") raw.add(kind);
    }
    return value({ nodes: union(...args.map(dataOf)).nodes, raw, external: true });
  }

  /** A call that cannot be followed: a node without a label, so that it is reported. */
  #dynamic(node: ts.CallExpression, args: readonly Value[], note: string): Value {
    const callee = printable(node.expression.getText().replace(/\s+/g, "")).slice(0, MAX_CALLEE);
    const handle = this.#node(node, {
      kind: "step",
      key: `dynamic:${callee}`,
      labels: [],
      opaque: note,
    });
    for (const arg of args) this.builder.edges(arg.nodes, handle);
    return ofNodes(handle);
  }

  /** A call into a library or a global: the result carries what went in. */
  #external(receiver: Value, node: ts.CallExpression, args: readonly Value[]): Value {
    const callee = skip(node.expression);
    const short = printable(callee.getText().replace(/\s+/g, "")).slice(0, MAX_CALLEE);
    let out = union(EXTERNAL, dataOf(receiver));
    const passed: RawKind[] = [];
    for (const arg of args) {
      out = union(out, dataOf(arg));
      for (const kind of arg.raw) {
        if (kind === "url") out = union(out, value({ raw: new Set<RawKind>(["url"]) }));
        else passed.push(kind);
      }
    }
    // The request or `env` handed to code that cannot be followed is read around the SDK.
    if (passed.some((kind) => kind !== "env")) {
      out = union(out, this.#rawInput(node, "headers", short));
    }
    if (passed.includes("env")) out = union(out, this.#rawInput(node, "store", "env"));

    const data = value({ nodes: out.nodes, raw: receiver.raw });
    for (const arg of args) {
      for (const fn of arg.fns) out = union(out, dataOf(this.#invoke(fn, [], data)));
    }
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "console" &&
      out.nodes.size > 0
    ) {
      const handle = this.#node(node, {
        kind: "step",
        key: short,
        labels: [],
        opaque: "Data is written to the console: no declaration allows labelled data in a log",
      });
      this.builder.edges(out.nodes, handle);
    }
    return out;
  }

  /** Follows a function of the project with the values of its arguments. */
  #invoke(ref: FnRef, args: readonly Value[], fill: Value = EMPTY): Value {
    const fn = ref.node;
    if (!fn.body) return EMPTY;
    const current = this.#frame();
    let step = current.step;
    if (ref.marker) {
      const handle = this.#node(fn, {
        kind: "step",
        key: `step:${ref.marker.id ?? "?"}`,
        labels: [ref.marker.id],
      });
      for (const arg of args) this.builder.edges(arg.nodes, handle);
      this.builder.edges(fill.nodes, handle);
      step = { handle, declaration: ref.marker.id };
    }
    const result = (returned: Value): Value =>
      ref.marker && step ? ofNodes(step.handle) : returned;
    if (this.#stack.some((frame) => frame.fn === fn) || this.#stack.length > MAX_DEPTH) {
      return result(this.#returns.get(fn) ?? EMPTY);
    }

    const inside = ref.marker && ref.form === "wrapper" && step ? ofNodes(step.handle) : undefined;
    const params = fn.parameters.map((parameter, index) => {
      if (inside) return inside;
      if (parameter.dotDotDotToken) return union(fill, ...args.slice(index));
      return args[index] ?? fill;
    });
    const lexical = enclosingFunction(fn);
    const outer = lexical && this.#stack.findLast((frame) => frame.fn === lexical);
    const key = [
      fn.getSourceFile().fileName,
      fn.pos,
      ref.marker?.id ?? "",
      ref.form ?? "",
      step?.handle ?? "",
      outer?.id ?? "",
      ...params.map(fingerprint),
    ].join("\u0001");
    const cached = this.#cache.get(key);
    if (cached) {
      mergeEffects(current.effects, cached.effects);
      return cached.returns;
    }

    const frame = this.#push(fn, new Map(), step);
    for (const [index, parameter] of fn.parameters.entries()) {
      let bound = params[index] ?? EMPTY;
      if (parameter.initializer) bound = union(bound, this.#eval(parameter.initializer));
      this.#bind(parameter.name, bound, frame.env);
    }
    if (ts.isBlock(fn.body)) this.#walk(fn.body);
    else frame.returns = this.#eval(fn.body);
    this.#stack.pop();

    for (const [declaration, bound] of frame.env) {
      this.#escaped.set(declaration, union(this.#escaped.get(declaration) ?? EMPTY, bound));
    }
    if (ref.marker && step) this.builder.edges(frame.returns.nodes, step.handle);
    const returns = result(frame.returns);
    this.#returns.set(fn, union(this.#returns.get(fn) ?? EMPTY, returns));
    this.#cache.set(key, { returns, effects: frame.effects });
    mergeEffects(current.effects, frame.effects);
    return returns;
  }

  // ---------------------------------------------------------------------------------------------
  // The SDK's calls
  // ---------------------------------------------------------------------------------------------

  #sdkCall(name: string, node: ts.CallExpression): Value {
    const frame = this.#frame();
    const [first, second] = node.arguments;

    if (Object.hasOwn(SDK_INPUTS, name)) {
      const input = SDK_INPUTS[name as keyof typeof SDK_INPUTS];
      const id = literal(first);
      const field = input.named ? literal(second) : undefined;
      // The third argument of readParam is the value the router took from the URL.
      for (const argument of node.arguments.slice(1, name === "readParam" ? 2 : undefined)) {
        this.#eval(argument);
      }
      const handle = this.#node(node, {
        kind: "input",
        key: [input.source, ...(field === undefined ? [] : [field]), id ?? "?"].join(":"),
        labels: [id],
        source: input.source,
        name: field,
        sdk: true,
      });
      frame.effects.inputs.add(handle);
      return ofNodes(handle);
    }

    if ((SDK_STORES as readonly string[]).includes(name)) {
      for (const argument of node.arguments) this.#eval(argument);
      return value({ stores: [readStore(name as StoreKind, node, this.#sdkName)] });
    }

    const args = this.#args(node);
    const data = union(...args.map(dataOf));
    switch (name) {
      case "combine":
      case "field": {
        if (data.nodes.size === 0) return EMPTY;
        const key = name === "field" ? `field:${literal(second) ?? ""}` : "combine";
        const handle = this.#node(node, { kind: "step", key, labels: [] });
        this.builder.edges((name === "field" ? dataOf(args[0] ?? EMPTY) : data).nodes, handle);
        return ofNodes(handle);
      }
      case "open":
      case "label": {
        if (!frame.step) return data;
        this.builder.edges(data.nodes, frame.step.handle);
        return ofNodes(frame.step.handle);
      }
      case "respond": {
        const sent = dataOf(args[0] ?? EMPTY);
        if (sent.nodes.size > 0) {
          const handle = this.#node(node, {
            kind: "output",
            key: "respond",
            labels: [],
            sink: "response",
          });
          this.builder.edges(sent.nodes, handle);
        }
        return EMPTY;
      }
      case "outbound":
        return this.#outbound(node, data);
      case "asParty":
        return union(...(args[1]?.fns ?? []).map((fn) => this.#invoke(fn, [])));
      case "withConsentedge": {
        const handlers = args[1]?.props;
        const wrapped: WrappedHandlers = { site: node };
        for (const kind of ["fetch", "queue", "scheduled"] as const) {
          const handler = handlers?.get(kind);
          if (handler) wrapped[kind] = handler;
        }
        this.wrapped.push(wrapped);
        return EMPTY;
      }
      default:
        // Not a data path: the consent query, the party, the log, a refusal.
        return EMPTY;
    }
  }

  /** `outbound(url, init)` inside declaration code: an output to the host and an input from it. */
  #outbound(node: ts.CallExpression, data: Value): Value {
    const frame = this.#frame();
    const host = hostOf(literal(node.arguments[0]));
    const step = frame.step;
    const outside = step ? undefined : "outbound is called outside declaration code";
    const output = this.#node(node, {
      kind: "output",
      key: ["outbound", ...(host === undefined ? [] : [host])].join(":"),
      labels: step ? [step.declaration] : [],
      sink: "host",
      target: host,
      opaque: outside,
    });
    const input = this.#node(node, {
      kind: "input",
      key: ["external", ...(host === undefined ? [] : [host])].join(":"),
      labels: step ? [step.declaration] : [],
      source: "external",
      name: host,
      sdk: true,
      opaque: outside,
    });
    frame.effects.inputs.add(input);
    this.builder.edges(data.nodes, output);
    if (!step) return ofNodes(input);
    this.builder.edges([step.handle], output);
    this.builder.edges([input], step.handle);
    return ofNodes(step.handle);
  }

  #storeCall(stores: readonly StoreDef[], method: string, node: ts.CallExpression): Value {
    let out = EMPTY;
    for (const store of stores) out = union(out, this.#storeOne(store, method, node));
    return out;
  }

  #storeOne(store: StoreDef, method: string, node: ts.CallExpression): Value {
    const frame = this.#frame();
    const incomplete = store.complete ? undefined : "The store's definition is not literal";
    const reads = STORE_READS[store.kind].includes(method);
    const writes = STORE_WRITES[store.kind].includes(method);
    if (!reads && !writes) {
      this.#args(node);
      return EMPTY;
    }

    if (store.kind === "table") {
      const columns = store.columns ?? new Map<string, string | undefined>();
      if (reads) {
        const named = strings(node.arguments[0]);
        for (const argument of node.arguments) this.#eval(argument);
        const read = (named ?? [...columns.keys()]).toSorted();
        const handle = this.#node(node, {
          kind: "input",
          key: `${method}:${store.target}(${named ? read.join(",") : "*"})`,
          labels: read.map((column) => columns.get(column)),
          source: "store",
          name: store.target,
          sdk: true,
          opaque: incomplete,
        });
        frame.effects.inputs.add(handle);
        return ofNodes(handle);
      }
      const values = node.arguments[method === "update" ? 1 : 0];
      for (const argument of node.arguments) if (argument !== values) this.#eval(argument);
      const written = values ? this.#eval(values) : EMPTY;
      const literalValues = values && ts.isObjectLiteralExpression(skip(values));
      const names =
        literalValues && written.props ? [...written.props.keys()] : [...columns.keys()];
      for (const column of names.toSorted()) {
        const handle = this.#node(node, {
          kind: "output",
          key: `${method}:${store.target}.${column}`,
          labels: [columns.get(column)],
          sink: "store",
          target: store.target,
          opaque: incomplete,
        });
        const from = literalValues ? (written.props?.get(column) ?? EMPTY) : written;
        this.builder.edges(from.nodes, handle);
      }
      return EMPTY;
    }

    const labels = store.declaration === undefined ? [undefined] : [store.declaration];
    if (writes) {
      const args = this.#args(node);
      const written = args[store.kind === "queue" ? 0 : 1] ?? EMPTY;
      const handle = this.#node(node, {
        kind: "output",
        key: `${method}:${store.target}`,
        labels,
        sink: "store",
        target: store.target,
        opaque: incomplete,
      });
      this.builder.edges(written.nodes, handle);
      return EMPTY;
    }
    // A read gives back the labels that were written: the declaration and its reach.
    const handle = this.#node(node, {
      kind: "input",
      key: `${method}:${store.target}`,
      labels: store.declaration === undefined ? [undefined] : this.#reach(store.declaration),
      source: "store",
      name: store.target,
      sdk: true,
      opaque: incomplete,
    });
    frame.effects.inputs.add(handle);
    const args = this.#args(node);
    if (store.kind !== "queue") return ofNodes(handle);
    const message = ofNodes(handle);
    return union(...(args[1]?.fns ?? []).map((fn) => this.#invoke(fn, [message], message)));
  }

  // ---------------------------------------------------------------------------------------------
  // Routers
  // ---------------------------------------------------------------------------------------------

  #routerCall(routers: readonly Router[], method: string, node: ts.CallExpression): Value {
    const same = value({ routers });
    const add = (route: Omit<Route, "site">): void => {
      for (const router of routers) router.routes.push({ ...route, site: node });
    };
    const notLiteral = (what: string): Value => {
      this.#problem(
        node,
        "route_not_literal",
        `${what} is not a string literal, so the route cannot be read`,
      );
      return same;
    };

    if (method === "fetch" || method === "request") {
      this.#args(node);
      return EMPTY;
    }
    if (method === "route") {
      const prefix = literal(node.arguments[0]);
      const mounted = node.arguments[1] ? this.#eval(node.arguments[1]) : EMPTY;
      if (prefix === undefined) return notLiteral("The prefix of a mounted router");
      for (const router of routers) {
        for (const sub of mounted.routers) router.mounts.push({ prefix, router: sub });
      }
      return same;
    }
    if (method === "basePath") {
      const prefix = literal(node.arguments[0]);
      if (prefix === undefined) return notLiteral("The base path of a router");
      const based = routers.map((router): Router => {
        const copy = {
          id: this.routers.length + 1,
          base: router.base + prefix,
          routes: [],
          mounts: [],
        };
        this.routers.push(copy);
        return copy;
      });
      return value({ routers: based });
    }

    const isRoute = Object.hasOwn(ROUTER_METHODS, method);
    if (!isRoute && method !== "on" && method !== "use" && method !== "notFound") {
      this.#args(node);
      return same;
    }
    let methods: string[] = [];
    let paths: string[] | undefined;
    let rest = [...node.arguments];
    if (method === "on") {
      const named = strings(rest[0]);
      paths = strings(rest[1]);
      if (!named || !paths) return notLiteral("The method or path of a route");
      methods = named.map((entry) => entry.toUpperCase());
      rest = rest.slice(2);
    } else {
      if (isRoute) methods = [ROUTER_METHODS[method] ?? "ALL"];
      paths = strings(rest[0]);
      if (paths) rest = rest.slice(1);
    }
    const handlers = rest.map((argument) => this.#eval(argument));
    if (!paths) {
      // No path means every path, when the first argument is a handler and not a string.
      const first = rest[0];
      const type = first ? this.#checker.getTypeAtLocation(first) : undefined;
      if (type && type.flags & ts.TypeFlags.StringLike) return notLiteral("The path of a route");
      paths = ["*"];
    }
    for (const path of paths) add({ methods, path, middleware: methods.length === 0, handlers });
    return same;
  }
}

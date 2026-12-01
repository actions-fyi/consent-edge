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
  SDK_PLAIN,
  SDK_MODULE,
  SDK_STORES,
  STORE_READS,
  STORE_WRITES,
  type InputSource,
  type StoreKind,
} from "./sdk-api.ts";
import { literal, memberName, readStore } from "./stores.ts";
import {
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
  code:
    | "route_not_literal"
    | "unsupported_route"
    | "no_entry"
    /** A function that calls the SDK or reads around it, and that no entry was seen to reach. */
    | "unreached_code"
    /** A route whose handler is no function the analysis can follow. */
    | "route_without_handler"
    /** Data reaches a declaration's code or store that the declaration does not depend on. */
    | "label_outside_reach"
    /** Data is written into an object the analysis cannot find again through its other names. */
    | "untracked_write";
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
  /**
   * The functions the app gives the SDK in its options (the first argument): the SDK calls them,
   * so they are code of the app that runs. By option name.
   */
  options: ReadonlyMap<string, Value>;
  /** The `identity` option: the declaration a party's identity is kept under, if it is a literal. */
  identity?: string | undefined;
  site: ts.Node;
}

/** The options of `withConsentedge` whose functions the SDK calls while it answers a request. */
export const REQUEST_OPTIONS = ["session", "organisationOf", "onError"] as const;
/** The options whose functions the SDK calls in its maintenance run. */
export const MAINTENANCE_OPTIONS = ["deliverExport"] as const;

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
  /** What the code threw and did not catch: it goes to the frame that called it. */
  thrown: Value;
  effects: Effects;
  /**
   * The variables of the function whose value went somewhere as a whole so far (handed on,
   * kept, returned): from then on the object may have another name.
   */
  aliased: Set<ts.Node>;
  /**
   * Set while the app's session callback is followed: the declaration the app keeps identities
   * under. What the callback reads by itself is read for the SDK and carries that label.
   */
  identity?: string | undefined;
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

/** The members of a router's context that build the response from what they are given. */
const CONTEXT_RESPONSES = new Set(["json", "text", "html", "body", "newResponse"]);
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

/**
 * The `identity` option in the first argument of `withConsentedge`, when it is a string literal:
 * in the options object, or in the object a function of `env` returns.
 */
function identityOption(argument: ts.Expression): string | undefined {
  let options: ts.Expression | undefined = skip(argument);
  if (ts.isArrowFunction(options) || ts.isFunctionExpression(options)) {
    const body: ts.ConciseBody = options.body;
    if (ts.isBlock(body)) {
      const returned = body.statements.find(ts.isReturnStatement)?.expression;
      options = returned ? skip(returned) : undefined;
    } else {
      options = skip(body);
    }
  }
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  for (const member of options.properties) {
    if (ts.isPropertyAssignment(member) && memberName(member.name) === "identity") {
      return literal(member.initializer);
    }
  }
  return undefined;
}

/** Whether reading the member `name` of a raw value of `kind` is a read around the SDK. */
function readsRaw(kind: RawKind, name: string): boolean {
  if (kind === "request") return REQUEST_BODY.has(name) || name === "headers" || name === "url";
  if (kind === "context") return name === "req" || name === "env";
  if (kind === "router-request") return Object.hasOwn(ROUTER_REQUEST, name) || name === "raw";
  if (kind === "env") return true;
  if (kind === "batch") return name === "body" || name === "messages";
  return ["searchParams", "search", "href"].includes(name);
}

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
  readonly #cache = new Map<
    string,
    { returns: Value; thrown: Value; effects: Effects; wrote: readonly Value[] }
  >();
  /**
   * What the function followed last wrote into the objects its parameters stand for, where the
   * analysis did not see those objects being made: by parameter. The call hands it back to the
   * variables the arguments were.
   */
  #wrote: readonly Value[] = [];
  /**
   * What was written into objects after they were made, per object (`Value.objs`): by member
   * name, and `rest` for a write without a known name (`list.push(x)`, `map.set(k, x)`).
   */
  readonly #heap = new Map<ts.Node, { props: Map<string, Value>; rest: Value }>();
  /** What handlers keep in a router's context (`c.set`), for the handlers that read it. */
  #context: Value = EMPTY;
  /** Counts the writes that added something to {@link #heap} or {@link #context}. */
  #written = 0;
  /** The `identity` option of the app's `withConsentedge`, once it was read. */
  #identity: string | undefined;
  /** Every function whose body was followed at least once. */
  readonly #followed = new Set<Fn>();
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
   * them get `fill`. Returns what was found. With `options.identity`, the handler is the app's
   * session callback: what it reads by itself is labelled with that declaration. With
   * `options.errors`, what the handler throws goes to those error handlers of its router.
   */
  run(
    handler: Value,
    args: readonly Value[],
    fill: Value = EMPTY,
    options: { identity?: string | undefined; errors?: readonly Value[] | undefined } = {},
  ): Effects {
    const frame = this.#push(undefined, new Map(), undefined);
    frame.identity = options.identity;
    for (const fn of handler.fns) this.#invoke(fn, args, fill);
    // A router's error handler takes what the handler threw, with the router's context. It
    // also runs for an error of a library, which carries nothing the analysis follows.
    const thrown = frame.thrown;
    const errors = (options.errors ?? []).flatMap((entry) => entry.fns);
    if (errors.length > 0) frame.thrown = EMPTY;
    for (const fn of errors) this.#invoke(fn, [thrown, rawValue("context")]);
    this.#stack.pop();
    // A value thrown out of the entry leaves the code the analysis follows.
    for (const handle of frame.thrown.nodes) {
      this.builder.lose(
        handle,
        "The value is thrown out of its handler: where it goes is not in the graph",
      );
    }
    return frame.effects;
  }

  /**
   * How much was written into objects so far. While a pass over all entries raises it, an entry
   * followed earlier may have read an object before another wrote into it: follow them again.
   */
  get written(): number {
    return this.#written;
  }

  // ---------------------------------------------------------------------------------------------
  // Objects: what is written into them after they were made
  // ---------------------------------------------------------------------------------------------

  /** What was written into the objects a value may be: into the member `name`, or anywhere. */
  #held(target: Value, name?: string): Value {
    let out = EMPTY;
    for (const obj of target.objs) {
      const cell = this.#heap.get(obj);
      if (!cell) continue;
      const named =
        name === undefined ? union(...cell.props.values()) : (cell.props.get(name) ?? EMPTY);
      out = union(out, cell.rest, named);
    }
    return out;
  }

  /**
   * Only the data of a value: its nodes, those of its members, and those of everything that
   * was written into the objects it may be, however deep.
   */
  #data(input: Value): Value {
    if (input.objs.length === 0 && !input.props) {
      return input.nodes.size === 0 ? EMPTY : value({ nodes: input.nodes });
    }
    const nodes = new Set<string>();
    const seen = new Set<ts.Node>();
    const visit = (part: Value): void => {
      for (const node of part.nodes) nodes.add(node);
      for (const member of part.props?.values() ?? []) visit(member);
      for (const obj of part.objs) {
        if (seen.has(obj)) continue;
        seen.add(obj);
        const cell = this.#heap.get(obj);
        if (!cell) continue;
        visit(cell.rest);
        for (const member of cell.props.values()) visit(member);
      }
    };
    visit(input);
    return nodes.size === 0 ? EMPTY : value({ nodes });
  }

  /** Writes a value into the objects `target` may be: into the member `name`, or without one. */
  #put(target: Value, name: string | undefined, added: Value): void {
    if (added === EMPTY) return;
    for (const obj of target.objs) {
      const cell = this.#heap.get(obj) ?? { props: new Map<string, Value>(), rest: EMPTY };
      this.#heap.set(obj, cell);
      const before = name === undefined ? cell.rest : (cell.props.get(name) ?? EMPTY);
      const after = union(before, added);
      if (fingerprint(after) === fingerprint(before)) continue;
      if (name === undefined) cell.rest = after;
      else cell.props.set(name, after);
      this.#written++;
    }
  }

  /**
   * A write into what `receiver` is: `holder.v = x`, `list.push(x)`. When the analysis saw the
   * object being made, the object keeps the value, whatever variable it is reached through.
   * Otherwise the variable at the root of `target` carries the data from now on.
   */
  #write(
    target: ts.Expression,
    receiver: Value,
    name: string | undefined,
    added: Value,
    explicit = false,
  ): void {
    if (receiver.objs.length > 0) {
      this.#put(receiver, name, added);
      return;
    }
    const data = this.#data(added);
    if (data === EMPTY) return;
    let root = skip(target);
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
      root = skip(root.expression);
    }
    const declaration = ts.isIdentifier(root) ? this.#variable(root) : undefined;
    if (!declaration || !ts.isIdentifier(root)) {
      // Nothing names the object: an assignment into it cannot be found again.
      if (explicit) this.#untracked(target, data, "nothing the analysis follows names the object");
      return;
    }
    const owner = enclosingFunction(declaration);
    const frame = owner ? this.#stack.findLast((entry) => entry.fn === owner) : undefined;
    if (explicit && frame?.aliased.has(declaration)) {
      this.#untracked(
        target,
        data,
        "the object was handed on before, and may be read through another name",
      );
    }
    const before = fingerprint(this.#lookup(root));
    this.#assignName(root, data);
    // A variable of the module or of a function around this one is read by other handlers too.
    if (frame !== this.#frame() && fingerprint(this.#lookup(root)) !== before) this.#written++;
  }

  /**
   * An assignment into an object that the analysis cannot find again: a node without a label,
   * and a problem, so that the path is reported and not left out.
   */
  #untracked(site: ts.Expression, data: Value, why: string): void {
    const text = printable(site.getText().replace(/\s+/g, "")).slice(0, MAX_CALLEE);
    const handle = this.#node(site, {
      kind: "step",
      key: `write:${text}`,
      labels: [],
      opaque: `Data is written into an object the analysis cannot follow: ${why}`,
    });
    this.builder.edges(data.nodes, handle);
    this.#problem(
      site,
      "untracked_write",
      `Data is written into ${text}, and ${why}. Make the object where the analysis can see it (a literal, a class of the project), or write into it before it is handed on`,
    );
  }

  /** The variable or parameter a name stands for, when it is a plain name of the project. */
  #variable(node: ts.Identifier): ts.VariableDeclaration | ts.ParameterDeclaration | undefined {
    const declaration = this.#declarationOf(node);
    return declaration &&
      (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration)) &&
      ts.isIdentifier(declaration.name)
      ? declaration
      : undefined;
  }

  /**
   * The accessors a read or a write of the member `name` runs: those the member's own
   * declaration has, and those of the objects the receiver may be (a class of the project with
   * the classes it extends, an object literal). Without a name, every accessor of those objects:
   * the write may be to any member.
   */
  #accessors(
    receiver: Value,
    name: string | undefined,
    nameNode: ts.Node | undefined,
    kind: "get" | "set",
  ): FnRef[] {
    const wanted = (node: ts.Node): node is ts.AccessorDeclaration =>
      (kind === "get" ? ts.isGetAccessorDeclaration(node) : ts.isSetAccessorDeclaration(node)) &&
      (node as ts.AccessorDeclaration).body !== undefined &&
      this.#project.isProjectFile(node.getSourceFile());
    const found = new Set<ts.AccessorDeclaration>();
    if (nameNode && isName(nameNode)) {
      for (const declared of this.#symbol(nameNode)?.declarations ?? []) {
        if (wanted(declared)) found.add(declared);
      }
    }
    for (const obj of receiver.objs) {
      const owners = ts.isClassLike(obj) ? this.#classes(obj) : [obj];
      for (const owner of owners) {
        const members: readonly ts.Node[] = ts.isClassLike(owner)
          ? owner.members
          : ts.isObjectLiteralExpression(owner)
            ? owner.properties
            : [];
        for (const member of members) {
          if (!wanted(member)) continue;
          if (name === undefined || memberName(member.name) === name) found.add(member);
        }
      }
    }
    return [...found].map((node) => this.#functionRef(node));
  }

  /** The object `this` is where it is written: the class, or the object literal of the method. */
  #self(node: ts.Node): Value {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isClassLike(current)) return value({ objs: [current] });
      if (ts.isFunctionLike(current) && !ts.isArrowFunction(current)) {
        const owner = current.parent;
        return ts.isClassLike(owner) || ts.isObjectLiteralExpression(owner)
          ? value({ objs: [owner] })
          : EMPTY;
      }
    }
    return EMPTY;
  }

  /** A class of the project and the classes of the project it extends. */
  #classes(declared: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration[] {
    const found: ts.ClassLikeDeclaration[] = [];
    let current: ts.ClassLikeDeclaration | undefined = declared;
    while (current && !found.includes(current)) {
      found.push(current);
      const base: ts.Expression | undefined = current.heritageClauses?.find(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
      )?.types[0]?.expression;
      const next: ts.Declaration | undefined =
        base && ts.isIdentifier(base) ? this.#declarationOf(base) : undefined;
      current = next && ts.isClassLike(next) ? next : undefined;
    }
    return found;
  }

  /** An output `response` for what is put into a response the code builds by itself. */
  #response(site: ts.Node, sent: readonly Value[]): void {
    const data = this.#data(union(...sent));
    if (data === EMPTY) return;
    const handle = this.#node(site, {
      kind: "output",
      key: "response",
      labels: [],
      sink: "response",
    });
    this.builder.edges(data.nodes, handle);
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
      thrown: EMPTY,
      effects: noEffects(),
      aliased: new Set(),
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
    const problem: AnalyzerProblem = {
      code,
      file: relativeFile(this.#project.root, file),
      line: position.line + 1,
      column: position.character + 1,
      message,
    };
    // Code is followed once per entry and per pass: the same finding is one problem.
    const same = (other: AnalyzerProblem): boolean =>
      other.code === code &&
      other.file === problem.file &&
      other.line === problem.line &&
      other.column === problem.column;
    if (!this.problems.some(same)) this.problems.push(problem);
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
            this.#held(bound, text),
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
    if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
      // A member of an object: `holder.v = x`, `list[0] = x`.
      const receiver = this.#eval(left.expression);
      let name: string | undefined;
      if (ts.isPropertyAccessExpression(left)) {
        name = left.name.text;
      } else {
        name = literal(left.argumentExpression);
        if (name === undefined) this.#eval(left.argumentExpression);
      }
      this.#write(left.expression, receiver, name, assigned, true);
      // Assigning to a member that has a setter runs the setter with the value.
      const nameNode = ts.isPropertyAccessExpression(left) ? left.name : undefined;
      for (const setter of this.#accessors(receiver, name, nameNode, "set")) {
        this.#invoke(setter, [assigned]);
      }
      return;
    }
    if (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      // A default inside a destructuring assignment: `[a = 1] = list`.
      this.#assign(left.left, union(assigned, this.#eval(left.right)));
      return;
    }
    if (ts.isArrayLiteralExpression(left)) {
      // `[a, b] = list`: each target may be any element.
      const each = union(
        value({ nodes: assigned.nodes, objs: assigned.objs, external: assigned.external }),
        this.#held(assigned),
      );
      for (const element of left.elements) {
        if (ts.isOmittedExpression(element)) continue;
        this.#assign(ts.isSpreadElement(element) ? element.expression : element, each);
      }
      return;
    }
    if (ts.isObjectLiteralExpression(left)) {
      // `({ a, b: c } = object)`: each target is the member of that name.
      const member = (name: string | undefined): Value =>
        name === undefined
          ? assigned
          : union(
              assigned.props?.get(name) ??
                value({ nodes: assigned.nodes, external: assigned.external }),
              this.#held(assigned, name),
            );
      for (const property of left.properties) {
        if (ts.isShorthandPropertyAssignment(property)) {
          const picked = member(property.name.text);
          const initial = property.objectAssignmentInitializer;
          this.#assignName(property.name, initial ? union(picked, this.#eval(initial)) : picked);
        } else if (ts.isPropertyAssignment(property)) {
          this.#assign(property.initializer, member(memberName(property.name)));
        } else if (ts.isSpreadAssignment(property)) {
          this.#assign(property.expression, assigned);
        }
      }
      return;
    }
    if (ts.isIdentifier(left)) this.#assignName(left, assigned);
  }

  /** Adds a value to what a variable or parameter is bound to. */
  #assignName(left: ts.Identifier, assigned: Value): void {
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
    if (ts.isThrowStatement(node)) {
      // A thrown value goes to the `catch` around it, in this function or in one that called it.
      const thrown = this.#eval(node.expression);
      const data = this.#data(thrown);
      if (data !== EMPTY) {
        const handle = this.#node(node, { kind: "step", key: "throw", labels: [] });
        this.builder.edges(data.nodes, handle);
        frame.thrown = union(frame.thrown, ofNodes(handle));
      }
      return;
    }
    if (ts.isTryStatement(node)) {
      const outer = frame.thrown;
      frame.thrown = EMPTY;
      this.#walk(node.tryBlock);
      const caught = frame.thrown;
      frame.thrown = outer;
      if (node.catchClause) {
        const variable = node.catchClause.variableDeclaration;
        if (variable) this.#bind(variable.name, caught, frame.env);
        this.#walk(node.catchClause.block);
      } else {
        frame.thrown = union(outer, caught);
      }
      if (node.finallyBlock) this.#walk(node.finallyBlock);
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
    if (ts.isIdentifier(node)) {
      this.#noteAlias(node);
      return this.#lookup(node);
    }
    if (ts.isAwaitExpression(node)) return this.#eval(node.expression);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      return value({ fns: [{ node }] });
    }
    if (ts.isClassExpression(node)) return EMPTY;
    if (node.kind === ts.SyntaxKind.ThisKeyword) return this.#self(node);
    if (ts.isCallExpression(node)) return this.#call(node);
    if (ts.isNewExpression(node)) return this.#construct(node);
    if (ts.isPropertyAccessExpression(node)) {
      return this.#member(this.#eval(node.expression), node.name.text, node, node.name);
    }
    if (ts.isElementAccessExpression(node)) {
      const receiver = this.#eval(node.expression);
      const key = literal(node.argumentExpression);
      // An element of a list of functions may be any of them: `handlers[0]`.
      const element = value({ fns: receiver.fns });
      if (key !== undefined) {
        const member = this.#member(receiver, key, node, node.argumentExpression);
        return /^\d+$/.test(key) ? union(member, element) : member;
      }
      this.#eval(node.argumentExpression);
      return union(
        receiver.raw.has("env") ? this.#rawMember(new Set(["env"]), "*", node) : EMPTY,
        value({ nodes: receiver.nodes, raw: receiver.raw, external: receiver.external }),
        this.#held(receiver),
        element,
      );
    }
    if (ts.isObjectLiteralExpression(node)) return this.#object(node);
    if (ts.isArrayLiteralExpression(node)) {
      // A list is an object: what is pushed into it later is found through every name it has.
      let list = value({ objs: [node] });
      this.#children(node, (child) => {
        list = union(list, this.#eval(child));
      });
      return list;
    }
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

  /**
   * Notes that a variable's value goes somewhere as a whole: it is handed to a call, kept in
   * another variable or object, or returned. Reading a member of it, testing it and assigning to
   * it do not hand it on.
   */
  #noteAlias(node: ts.Identifier): void {
    let child: ts.Node = node;
    let parent = node.parent;
    while (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent)
    ) {
      child = parent;
      parent = parent.parent;
    }
    const used =
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)
        ? parent.expression !== child
        : true) &&
      !(ts.isBinaryExpression(parent) && parent.left === child) &&
      !(ts.isCallExpression(parent) && parent.expression === child) &&
      !ts.isPrefixUnaryExpression(parent) &&
      !ts.isTypeOfExpression(parent) &&
      !ts.isExpressionStatement(parent) &&
      !(
        (ts.isIfStatement(parent) || ts.isConditionalExpression(parent)) &&
        (ts.isIfStatement(parent) ? parent.expression : parent.condition) === child
      );
    if (!used) return;
    const declaration = this.#variable(node);
    const owner = declaration ? enclosingFunction(declaration) : undefined;
    if (!declaration || !owner) return;
    this.#stack.findLast((entry) => entry.fn === owner)?.aliased.add(declaration);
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
    return { ...value({ nodes: all.nodes, objs: [node] }), props };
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
      // A marker kept in a variable and used as the decorator.
      const [marker] = ts.isIdentifier(expression) ? this.#lookup(expression).markers : [];
      if (marker) return { node, marker, form: "decorator" };
    }
    return { node };
  }

  #member(receiver: Value, name: string, site: ts.Node, nameNode: ts.Node): Value {
    const raw = union(
      receiver.raw.size > 0 ? this.#rawMember(receiver.raw, name, site) : EMPTY,
      // What was assigned to the member after the object was made.
      this.#held(receiver, name),
    );
    const known = receiver.props?.get(name);
    if (known) return union(raw, known);
    // Reading a property that has a getter runs the getter.
    const getters = this.#accessors(receiver, name, nameNode, "get");
    if (getters.length > 0) {
      return union(raw, ...getters.map((getter) => this.#invoke(getter, [])));
    }
    const declaration = isName(nameNode) ? this.#declarationOf(nameNode) : undefined;
    if (declaration) {
      if (ts.isMethodDeclaration(declaration) && declaration.body) {
        return union(raw, value({ fns: [this.#functionRef(declaration)] }));
      }
      const initial = ts.isPropertyDeclaration(declaration) ? declaration.initializer : undefined;
      if (initial && (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial))) {
        return union(raw, value({ fns: [{ node: initial }] }));
      }
      // A function or a variable of a module of the project, reached through the module's
      // namespace: `import * as m` and `await import("./m.ts")` alike.
      if (
        (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) &&
        !enclosingFunction(declaration)
      ) {
        const symbol = this.#symbol(nameNode);
        if (symbol) return union(raw, this.#symbolValue(symbol));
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
    // The session callback reads for the SDK: its inputs belong to the identity declaration.
    const identity = this.#stack.findLast((frame) => frame.identity !== undefined)?.identity;
    const handle = this.#node(site, {
      kind: "input",
      key: [
        identity === undefined ? "raw" : `identity:${identity}`,
        source,
        ...(name === undefined ? [] : [name]),
      ].join(":"),
      labels: identity === undefined ? [] : [identity],
      source,
      name,
      sdk: identity !== undefined,
      ...(identity === undefined ? { opaque: "Read around the SDK: the data has no label" } : {}),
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
        // `c.var` holds what handlers kept with `c.set`.
        else if (name === "var") out = union(out, this.#context);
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
    const data = this.#data(union(...args));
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
      return this.#mark([{ id: literal(callee.arguments[0]) }], node);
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
      const frame = this.#frame();
      const outer = frame.thrown;
      frame.thrown = EMPTY;
      const receiver = this.#eval(callee.expression);
      // What evaluating the receiver threw: for a promise, what it rejects with.
      const rejected = frame.thrown;
      frame.thrown = union(outer, rejected);
      if (receiver.stores.length > 0) return this.#storeCall(receiver.stores, name, node);
      if (receiver.routers.length > 0) return this.#routerCall(receiver.routers, name, node);
      if (receiver.fns.length > 0 && ["call", "apply", "bind"].includes(name)) {
        const args = this.#args(node);
        if (name === "bind") return value({ fns: receiver.fns });
        const passed = name === "call" ? args.slice(1) : [];
        const fill = name === "apply" ? this.#data(union(...args.slice(1))) : EMPTY;
        return union(...receiver.fns.map((fn) => this.#invoke(fn, passed, fill)));
      }
      const member = this.#member(receiver, name, callee, nameNode);
      if (member.markers.length > 0) return this.#mark(member.markers, node);
      const args = this.#args(node);
      if (member.fns.length > 0) return this.#apply(member.fns, node, args);
      if (member.benign) return EMPTY;
      if (receiver.raw.size > 0) {
        if (receiver.raw.has("context")) {
          // A router's context answers (`c.json(x)`) and carries values between handlers.
          if (CONTEXT_RESPONSES.has(name)) this.#response(node, args);
          if (name === "set" && args[1] && args[1] !== EMPTY) {
            const kept = union(this.#context, args[1]);
            if (fingerprint(kept) !== fingerprint(this.#context)) this.#written++;
            this.#context = kept;
          }
          if (name === "get") return union(member, this.#context);
        }
        return union(member, this.#data(union(...args)));
      }
      if (!receiver.external && isName(nameNode) && this.#declarationOf(nameNode)) {
        return this.#dynamic(
          node,
          [receiver, ...args],
          "The member called is not a known function",
        );
      }
      const global = ts.isIdentifier(object) && !this.#declarationOf(object) ? object.text : "";
      if (global === "Response") this.#response(node, args);
      if (global === "Object" && name === "assign" && node.arguments[0] && args[0]) {
        // Object.assign(target, ...sources) writes the sources into the target, member by
        // member where a source is written out, and through the target's setters.
        const setters = this.#accessors(args[0], undefined, undefined, "set");
        for (const source of args.slice(1)) {
          for (const [key, entry] of source.props ?? []) {
            this.#write(node.arguments[0], args[0], key, entry, true);
          }
          if (!source.props) this.#write(node.arguments[0], args[0], undefined, source, true);
          for (const setter of setters) {
            const key = memberName(setter.node.name as ts.PropertyName);
            const entry = source.props
              ? key === undefined
                ? undefined
                : source.props.get(key)
              : this.#data(source);
            if (entry) this.#invoke(setter, [entry]);
          }
        }
        return union(args[0], this.#external(receiver, node, args));
      }
      if (global === "Promise" && name === "reject") {
        // A promise that rejects with a value: the value is thrown where the promise is awaited.
        const data = this.#data(union(...args));
        if (data !== EMPTY) {
          const handle = this.#node(node, { kind: "step", key: "throw", labels: [] });
          this.builder.edges(data.nodes, handle);
          frame.thrown = union(frame.thrown, ofNodes(handle));
        }
        return EXTERNAL;
      }
      const handler = global === "" ? this.#rejection(name, args) : undefined;
      if (handler) {
        // The rejection is handled here: it goes to the handler and is no longer thrown.
        frame.thrown = outer;
        const handled = union(...handler.fns.map((fn) => this.#invoke(fn, [rejected], rejected)));
        const rest = args.map((arg) => (arg === handler ? EMPTY : arg));
        return union(handled, this.#external(receiver, node, rest));
      }
      // A method of a library called on an object may keep what it is given: `list.push(x)`,
      // `map.set(key, x)`. The object carries it from now on.
      if (global === "") this.#write(callee.expression, receiver, undefined, union(...args));
      return this.#external(receiver, node, args);
    }

    if (ts.isIdentifier(callee) && callee.text === "fetch" && !this.#declarationOf(callee)) {
      return this.#bareFetch(node);
    }
    const target = this.#eval(callee);
    if (target.markers.length > 0) return this.#mark(target.markers, node);
    const args = this.#args(node);
    if (target.benign) return EMPTY;
    if (target.fns.length > 0) return this.#apply(target.fns, node, args);
    if (target.external) return this.#external(EMPTY, node, args);
    return this.#dynamic(node, args, "The function called is not known");
  }

  /**
   * A marker applied to a function: the function is declaration code. The marker is written in
   * place (`declaration("<id>")(fn)`) or was kept in a variable or a member first.
   */
  #mark(markers: readonly FnRef["marker"][], node: ts.CallExpression): Value {
    const wrapped = node.arguments[0] ? this.#eval(node.arguments[0]) : EMPTY;
    if (wrapped.fns.length === 0) {
      return this.#dynamic(node, [wrapped], "The function tied to the declaration is not known");
    }
    return value({
      fns: markers.flatMap((marker) =>
        wrapped.fns.map((fn): FnRef =>
          marker ? { node: fn.node, marker, form: "wrapper" } : { node: fn.node },
        ),
      ),
    });
  }

  /**
   * Follows the functions a call may run, each with the arguments. What a function wrote into
   * the object a parameter stands for, where nothing else names that object, goes back to the
   * variable the argument was.
   */
  #apply(fns: readonly FnRef[], node: ts.CallExpression, args: readonly Value[]): Value {
    let out = EMPTY;
    for (const fn of fns) {
      out = union(out, this.#invoke(fn, args));
      for (const [index, wrote] of this.#wrote.entries()) {
        const argument = node.arguments[index];
        if (argument && wrote !== EMPTY && (args[index]?.objs.length ?? 0) === 0) {
          this.#write(argument, EMPTY, undefined, wrote);
        }
      }
    }
    return out;
  }

  /**
   * The handlers of a promise's rejection: `promise.catch(fn)` and the second argument of
   * `promise.then(ok, fn)`. What the receiver's code threw goes to them, as it goes to the
   * `catch` around an `await`. Without such a handler the value stays thrown.
   */
  #rejection(name: string, args: readonly Value[]): Value | undefined {
    const handler = name === "catch" ? args[0] : name === "then" ? args[1] : undefined;
    return handler && handler.fns.length > 0 ? handler : undefined;
  }

  #construct(node: ts.NewExpression): Value {
    const args = this.#args(node);
    const callee = skip(node.expression);
    if (ts.isIdentifier(callee) && callee.text === "Response" && !this.#declarationOf(callee)) {
      this.#response(node, args);
    }
    if (this.#imported(node.expression)?.module === ROUTER_MODULE) {
      const router: Router = {
        id: this.routers.length + 1,
        base: "",
        routes: [],
        mounts: [],
        errors: [],
      };
      this.routers.push(router);
      return value({ routers: [router] });
    }
    // A class of the project: `new` runs its constructor.
    const declared = ts.isIdentifier(callee) ? this.#declarationOf(callee) : undefined;
    // The object made here. An instance of a class of the project is the class's one object:
    // what a method writes to `this` is found on every instance.
    let objs: ts.Node[] = [node];
    if (declared && ts.isClassLike(declared)) {
      objs = this.#classes(declared);
      for (const member of declared.members) {
        if (ts.isConstructorDeclaration(member) && member.body) {
          this.#invoke({ node: member }, args);
        }
      }
    }
    const raw = new Set<RawKind>();
    for (const arg of args) {
      for (const kind of arg.raw) if (kind === "url" || kind === "request") raw.add(kind);
    }
    return value({ nodes: this.#data(union(...args)).nodes, raw, objs, external: true });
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
    for (const arg of args) this.builder.edges(this.#data(arg).nodes, handle);
    return ofNodes(handle);
  }

  /** A call into a library or a global: the result carries what went in. */
  #external(receiver: Value, node: ts.CallExpression, args: readonly Value[]): Value {
    const callee = skip(node.expression);
    const short = printable(callee.getText().replace(/\s+/g, "")).slice(0, MAX_CALLEE);
    let out = union(EXTERNAL, this.#data(receiver));
    const passed: RawKind[] = [];
    for (const arg of args) {
      out = union(out, this.#data(arg));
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
      for (const fn of arg.fns) out = union(out, this.#data(this.#invoke(fn, [], data)));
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
    this.#wrote = [];
    if (!fn.body) return EMPTY;
    const current = this.#frame();
    let step = current.step;
    if (ref.marker) {
      const handle = this.#node(fn, {
        kind: "step",
        key: `step:${ref.marker.id ?? "?"}`,
        labels: [ref.marker.id],
      });
      for (const arg of args) this.builder.edges(this.#data(arg).nodes, handle);
      this.builder.edges(this.#data(fill).nodes, handle);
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
      this.#written,
      ...params.map(fingerprint),
    ].join("\u0001");
    const cached = this.#cache.get(key);
    if (cached) {
      mergeEffects(current.effects, cached.effects);
      current.thrown = union(current.thrown, cached.thrown);
      this.#wrote = cached.wrote;
      return cached.returns;
    }

    this.#followed.add(fn);
    const frame = this.#push(fn, new Map(), step);
    for (const [index, parameter] of fn.parameters.entries()) {
      let bound = params[index] ?? EMPTY;
      if (parameter.initializer) bound = union(bound, this.#eval(parameter.initializer));
      this.#bind(parameter.name, bound, frame.env);
    }
    if (ts.isBlock(fn.body)) this.#walk(fn.body);
    else frame.returns = this.#eval(fn.body);
    this.#stack.pop();

    // What the code wrote into a parameter beyond what was passed: the caller's object has it.
    const wrote = fn.parameters.map((parameter, index) => {
      const passed = this.#data(params[index] ?? EMPTY).nodes;
      const after = this.#data(frame.env.get(parameter) ?? EMPTY).nodes;
      const added = [...after].filter((handle) => !passed.has(handle));
      return inside || parameter.initializer || added.length === 0 ? EMPTY : ofNodes(...added);
    });
    for (const [declaration, bound] of frame.env) {
      this.#escaped.set(declaration, union(this.#escaped.get(declaration) ?? EMPTY, bound));
    }
    if (ref.marker && step) this.builder.edges(this.#data(frame.returns).nodes, step.handle);
    const returns = result(frame.returns);
    this.#returns.set(fn, union(this.#returns.get(fn) ?? EMPTY, returns));
    this.#cache.set(key, { returns, thrown: frame.thrown, effects: frame.effects, wrote });
    mergeEffects(current.effects, frame.effects);
    current.thrown = union(current.thrown, frame.thrown);
    this.#wrote = wrote;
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
    const data = this.#data(union(...args));
    switch (name) {
      case "combine":
      case "field": {
        if (data.nodes.size === 0) return EMPTY;
        const key = name === "field" ? `field:${literal(second) ?? ""}` : "combine";
        const handle = this.#node(node, { kind: "step", key, labels: [] });
        this.builder.edges((name === "field" ? this.#data(args[0] ?? EMPTY) : data).nodes, handle);
        return ofNodes(handle);
      }
      case "open":
      case "label": {
        if (!frame.step) return data;
        this.builder.edges(data.nodes, frame.step.handle);
        return ofNodes(frame.step.handle);
      }
      case "respond": {
        const sent = this.#data(args[0] ?? EMPTY);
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
      case "declaration":
        // The marker before it is applied: a value, followed like any other.
        return value({ markers: [{ id: literal(first) }] });
      case "asParty":
        return union(...(args[1]?.fns ?? []).map((fn) => this.#invoke(fn, [])));
      case "withConsentedge": {
        const handlers = args[1]?.props;
        const identity = node.arguments[0] ? identityOption(node.arguments[0]) : undefined;
        const wrapped: WrappedHandlers = {
          site: node,
          options: this.#options(args[0] ?? EMPTY),
          identity,
        };
        this.#identity ??= identity;
        for (const kind of ["fetch", "queue", "scheduled"] as const) {
          const handler = handlers?.get(kind);
          if (handler) wrapped[kind] = handler;
        }
        this.wrapped.push(wrapped);
        return EMPTY;
      }
      case "currentParty": {
        // The party's IDs are data of the declaration the app keeps identities under.
        if (this.#identity === undefined) return EMPTY;
        const handle = this.#node(node, {
          kind: "input",
          key: `party:${this.#identity}`,
          labels: [this.#identity],
          source: "cookies",
          name: "party",
          sdk: true,
        });
        frame.effects.inputs.add(handle);
        // The entry that asks for the party processes that declaration. The IDs are not
        // followed further as data: the one call site is shared by every route that asks, and
        // a node per site would tie every such route to whatever any of them does with the ID.
        return EMPTY;
      }
      default:
        // Not a data path: the consent query, the log, a refusal.
        return EMPTY;
    }
  }

  /**
   * The functions among the options an app gives `withConsentedge`. The first argument is the
   * options, or a function of `env` that returns them. That function only configures the SDK:
   * it is followed with a plain `env`, so that handing a binding to the SDK is no read around
   * it. Afterwards its `env` is the Worker's, so that what an option's function reads from it,
   * when the SDK calls that function, is seen as what it is.
   */
  #options(first: Value): ReadonlyMap<string, Value> {
    let options = first;
    for (const factory of first.fns) {
      options = union(options, this.#invoke(factory, []));
      for (const parameter of factory.node.parameters) {
        this.#bind(parameter.name, rawValue("env"), this.#escaped);
      }
    }
    const found = new Map<string, Value>();
    for (const name of [...REQUEST_OPTIONS, ...MAINTENANCE_OPTIONS]) {
      const option = options.props?.get(name);
      if (option && option.fns.length > 0) found.set(name, option);
    }
    return found;
  }

  // ---------------------------------------------------------------------------------------------
  // What no entry reached
  // ---------------------------------------------------------------------------------------------

  /** The kinds of raw value a parameter stands for, by its type, or else by its name. */
  #probe(parameter: ts.ParameterDeclaration): RawKind[] {
    if (!ts.isIdentifier(parameter.name)) return [];
    const type = this.#checker.typeToString(this.#checker.getTypeAtLocation(parameter.name));
    const name = parameter.name.text;
    const untyped = type === "any" || type === "unknown";
    const kinds: RawKind[] = [];
    if (/\bRequest\b/.test(type) || (untyped && /^(request|req)$/.test(name)))
      kinds.push("request");
    if (/\bEnv\b/.test(type) || name === "env") kinds.push("env");
    if (/\bContext\b/.test(type) || (untyped && /^(c|context)$/.test(name))) kinds.push("context");
    if (/\bMessageBatch\b/.test(type) || (untyped && name === "batch")) kinds.push("batch");
    return kinds;
  }

  /** What an unfollowed function does that would be a data path; `undefined` for nothing. */
  #matters(fn: Fn): string | undefined {
    const probes = new Map<ts.Node, RawKind[]>();
    const note = (parameters: readonly ts.ParameterDeclaration[]): void => {
      for (const parameter of parameters) probes.set(parameter, this.#probe(parameter));
    };
    let found: string | undefined;
    const visit = (node: ts.Node): void => {
      if (found !== undefined || ts.isTypeNode(node)) return;
      if (ts.isFunctionLike(node) && "body" in node) {
        // A nested function that was followed is in the graph already.
        if (this.#followed.has(node as Fn)) return;
        note(node.parameters);
      }
      if (ts.isCallExpression(node)) {
        const callee = skip(node.expression);
        const sdk = this.#sdkName(callee);
        const object = ts.isPropertyAccessExpression(callee) ? skip(callee.expression) : undefined;
        if (sdk !== undefined && !(SDK_PLAIN as readonly string[]).includes(sdk)) {
          found = `calls ${sdk} of the SDK`;
        } else if (
          ts.isIdentifier(callee) &&
          callee.text === "fetch" &&
          !this.#declarationOf(callee)
        ) {
          found = "calls fetch";
        } else if (object && ts.isIdentifier(object) && !this.#declarationOf(object)) {
          const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
          if (object.text === "console") found = "writes to the console";
          if (["globalThis", "self"].includes(object.text) && name === "fetch")
            found = "calls fetch";
        } else if (object && ts.isIdentifier(object) && this.#lookup(object).stores.length > 0) {
          found = "uses a store of the SDK";
        }
      }
      if (ts.isPropertyAccessExpression(node)) {
        const object = skip(node.expression);
        const declaration = ts.isIdentifier(object) ? this.#declarationOf(object) : undefined;
        const kinds = declaration ? (probes.get(declaration) ?? []) : [];
        if (kinds.some((kind) => readsRaw(kind, node.name.text))) {
          found = "reads the request or the environment by itself";
        }
      }
      ts.forEachChild(node, visit);
    };
    note(fn.parameters);
    if (fn.body) visit(fn.body);
    return found;
  }

  /**
   * The safety net of the analysis (protocol §13, "Validity": every path is in the graph). Call
   * it after every entry was followed. It goes through every function of the project that no
   * entry was seen to reach. One that calls the SDK, uses one of its stores, reads the request
   * or the environment, calls `fetch` or writes to the console has data paths the graph does
   * not hold: that is a problem, whatever the reason the analysis did not get there. A function
   * that does none of these is left alone.
   */
  unreached(): void {
    // Looking a name up needs a frame; nothing is followed here.
    this.#push(undefined, new Map(), undefined);
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) && "body" in node && (node as Fn).body) {
        const fn = node as Fn;
        if (!this.#followed.has(fn)) {
          const what = this.#matters(fn);
          if (what !== undefined) {
            this.#problem(
              fn,
              "unreached_code",
              `This function ${what}, and the analysis found no entry that reaches it: its data paths are not in the graph. Call it from a handler the analysis can follow, or remove it`,
            );
            // What is nested in it is part of the same finding.
            return;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    for (const file of this.#project.files) visit(file);
    this.#stack.pop();
  }

  /**
   * Checks that data only flows into declarations that depend on its labels (protocol §13,
   * "Validity": labels are consistent where paths merge). Call it after every entry was
   * followed. A declaration's code, store or host that is reached by data of a declaration it
   * does not depend on is a problem: the SDK refuses that at run time, and here it is found
   * before. `declared` are the IDs of the declarations of the policy.
   */
  outsideReach(declared: ReadonlySet<string>): void {
    const seen = new Set<string>();
    for (const { site, own, label } of this.builder.outsideReach(this.#reach)) {
      // A label that names no declaration is reported as that (`unknown_label`).
      if (!declared.has(label) || own.some((id) => !declared.has(id))) continue;
      const key = `${site.getSourceFile().fileName}:${site.getStart()}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.#problem(
        site,
        "label_outside_reach",
        `Data labelled ${label} flows into ${own.join(", ")}, which does not depend on ${label}. Declare the dependency in PRIVACY.md, or keep the data out`,
      );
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
        const [, ...conditions] = node.arguments.map((argument) => this.#eval(argument));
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
        // The rows that come back are chosen by the condition: they also say something of the
        // values they were chosen by. A step merges the two.
        const chosenBy = this.#data(union(...conditions));
        if (chosenBy === EMPTY) return ofNodes(handle);
        const chosen = this.#node(node, {
          kind: "step",
          key: `where:${store.target}`,
          labels: [],
        });
        this.builder.edges([handle, ...chosenBy.nodes], chosen);
        return ofNodes(chosen);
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
        this.builder.edges(this.#data(from).nodes, handle);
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
      this.builder.edges(this.#data(written).nodes, handle);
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
          errors: router.errors,
        };
        this.routers.push(copy);
        return copy;
      });
      return value({ routers: based });
    }

    if (method === "onError") {
      // What a handler of the router throws goes to this handler, as its first argument.
      for (const router of routers) router.errors.push(...this.#args(node));
      return same;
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

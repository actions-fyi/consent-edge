import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";
import { BUILD_FILE_NAME as SDK_BUILD_FILE_NAME } from "../../sdk/src/register.ts";
import {
  BUILD_FILE_NAME,
  joinPath,
  middlewareCovers,
  patternsOverlap,
  readExportedLiteral,
  routePatterns,
  SDK_NAMES,
} from "../src/index.ts";
import { functionName, printable } from "../src/names.ts";

test("every SDK name the analyzer reads is an export of the SDK", async () => {
  const file = fileURLToPath(new URL("../../sdk/src/index.ts", import.meta.url));
  const source = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest);
  const exported = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) exported.add(element.name.text);
  }
  expect(SDK_NAMES.filter((name) => !exported.has(name))).toEqual([]);
});

test("the build module has the name the SDK gives it", () => {
  expect(BUILD_FILE_NAME).toBe(SDK_BUILD_FILE_NAME);
});

test("joinPath joins the parts of a route path like a router", () => {
  expect(joinPath("", "/")).toBe("/");
  expect(joinPath("/api", "/")).toBe("/api");
  expect(joinPath("/api/", "/users")).toBe("/api/users");
  expect(joinPath("api", "users/")).toBe("/api/users");
  expect(joinPath("", "/*")).toBe("/*");
  expect(joinPath()).toBe("/");
});

test("routePatterns writes a router's path as protocol route patterns", () => {
  expect(routePatterns("/")).toEqual(["/"]);
  expect(routePatterns("/users/:id")).toEqual(["/users/:id"]);
  expect(routePatterns("/assets/*")).toEqual(["/assets/*"]);
  // An expression after a parameter is not part of the pattern.
  expect(routePatterns("/posts/:id{[0-9]+}")).toEqual(["/posts/:id"]);
  // A final optional parameter gives two patterns.
  expect(routePatterns("/posts/:id?")).toEqual(["/posts", "/posts/:id"]);
  expect(routePatterns("/:id?")).toEqual(["/", "/:id"]);
  // What the protocol has no pattern for.
  expect(routePatterns("/a/*/b")).toBeUndefined();
  expect(routePatterns("/a/:id?/b")).toBeUndefined();
  expect(routePatterns("/a b")).toBeUndefined();
});

test("middlewareCovers tells which routes a middleware runs for", () => {
  expect(middlewareCovers("/*", "/anything/at/all")).toBe(true);
  expect(middlewareCovers("/api/*", "/api")).toBe(true);
  expect(middlewareCovers("/api/*", "/api/users/:id")).toBe(true);
  expect(middlewareCovers("/api/*", "/apiary")).toBe(false);
  expect(middlewareCovers("/api", "/api")).toBe(true);
  expect(middlewareCovers("/api", "/api/users")).toBe(false);
  // By what the patterns mean: a parameter matches a parameter of any name and literal text.
  expect(middlewareCovers("/users/:id/*", "/users/:uid/profile")).toBe(true);
  expect(middlewareCovers("/users/:id/*", "/users/me")).toBe(true);
  expect(middlewareCovers("/users/:id/x", "/users/:uid/y")).toBe(false);
  // A broader route answers requests the narrower middleware runs for.
  expect(middlewareCovers("/api/*", "/*")).toBe(true);
  expect(middlewareCovers("/api/*", "/:section/list")).toBe(true);
  expect(middlewareCovers("/api/v1/*", "/api")).toBe(false);
  expect(patternsOverlap("/", "/")).toBe(true);
  expect(patternsOverlap("/a", "/")).toBe(false);
});

test("readExportedLiteral reads the value of an exported constant, however it is laid out", () => {
  const value = { v: 0, list: ["a", 1, -2, true, null], nested: { "a-b": "x\ny" } };
  const plain = `export const build = ${JSON.stringify(value, null, 2)} as const;\n`;
  const formatted = `// Generated.
export const build = {
  v: 0,
  list: ['a', 1, -2, true, null],
  nested: { "a-b": \`x
y\` },
} as const satisfies object;
`;
  expect(readExportedLiteral(plain, "build")).toEqual(value);
  expect(readExportedLiteral(formatted, "build")).toEqual(value);
});

test("readExportedLiteral gives nothing for what is not an exported literal", () => {
  expect(readExportedLiteral("const build = { v: 0 };", "build")).toBeUndefined();
  expect(readExportedLiteral("export const other = { v: 0 };", "build")).toBeUndefined();
  expect(readExportedLiteral("export const build = make();", "build")).toBeUndefined();
  expect(readExportedLiteral("export const build = { v: now() };", "build")).toBeUndefined();
  expect(readExportedLiteral("export const build = { ...base };", "build")).toBeUndefined();
  expect(readExportedLiteral("this is not TypeScript {", "build")).toBeUndefined();
});

test("printable keeps names within what a graph accepts", () => {
  expect(printable("src/my file.ts#fn")).toBe("src/my_file.ts#fn");
  expect(printable("größe")).toBe("gr_e");
});

test("functionName names a function by what it is the value of", () => {
  const source = ts.createSourceFile(
    "names.ts",
    `function plain() {}
const arrow = () => 1;
const wrapped = declaration("x")(async (a) => a);
class Mailer { deliver() {} }
app.post("/signup", (c) => c);
export default () => 1;
[1].map(function () {});`,
    ts.ScriptTarget.Latest,
    true,
  );
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node) {
      names.push(functionName(node as ts.FunctionLikeDeclaration));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(names).toEqual([
    "plain",
    "arrow",
    "wrapped",
    "Mailer.deliver",
    "app.post(/signup)",
    "default",
    "[1].map()",
  ]);
});

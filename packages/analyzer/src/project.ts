/**
 * Loads the TypeScript project to analyze.
 */
import path from "node:path";
import ts from "typescript";
import { BUILD_FILE_NAME } from "./sdk-api.ts";

/** The project could not be loaded: no `tsconfig.json`, or one that cannot be read. */
export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectError";
  }
}

/** A loaded project. */
export interface Project {
  /** The project root, absolute. */
  root: string;
  program: ts.Program;
  checker: ts.TypeChecker;
  /** The files the analysis reads: the program's own sources under the root. */
  files: ts.SourceFile[];
  isProjectFile(file: ts.SourceFile): boolean;
  /** The build modules the program includes, relative to the root, with forward slashes. */
  buildModules: string[];
}

function isBuild(file: ts.SourceFile): boolean {
  return path.basename(file.fileName) === BUILD_FILE_NAME;
}

/**
 * Loads the project of `root` from its `tsconfig.json` (or the file `tsconfig` names, relative
 * to the root). Declaration files, files in `node_modules`, files outside the root and the
 * build module the CLI emits are not analyzed.
 */
export function loadProject(root: string, tsconfig = "tsconfig.json"): Project {
  const absolute = path.resolve(root);
  const configPath = path.resolve(absolute, tsconfig);
  const read = ts.readConfigFile(configPath, (file) => ts.sys.readFile(file));
  if (read.error) {
    throw new ProjectError(
      `Cannot read ${tsconfig}: ${ts.flattenDiagnosticMessageText(read.error.messageText, " ")}`,
    );
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath));
  if (parsed.fileNames.length === 0) {
    throw new ProjectError(`${tsconfig} includes no TypeScript file`);
  }
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });
  const own = (file: ts.SourceFile): boolean => {
    const relative = path.relative(absolute, file.fileName);
    return (
      !file.isDeclarationFile &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative) &&
      !relative.split(path.sep).includes("node_modules")
    );
  };
  const files = program
    .getSourceFiles()
    .filter((file) => own(file) && !isBuild(file))
    .toSorted((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0));
  const set = new Set(files);
  return {
    root: absolute,
    program,
    checker: program.getTypeChecker(),
    files,
    isProjectFile: (file) => set.has(file),
    buildModules: program
      .getSourceFiles()
      .filter((file) => own(file) && isBuild(file))
      .map((file) => path.relative(absolute, file.fileName).split(path.sep).join("/"))
      .toSorted(),
  };
}

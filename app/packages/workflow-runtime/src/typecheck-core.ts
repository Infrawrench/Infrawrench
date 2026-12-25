// Pure TypeScript checker shared by the Node host and the browser editor.
// The caller supplies a closed set of standard library files.
import ts from "@typescript/typescript6";

/** Virtual file names the program is built from. */
const WORKFLOW_FILE = "workflow.ts";
const INFRA_FILE = "infra.d.ts";

/** The lib file the workflow is checked against (must exist in the lib dir). */
export const ROOT_LIB = "lib.es2020.d.ts";

export interface WorkflowDiagnostic {
  /** 1-based line in the workflow source. 0 when the position is unknown. */
  line: number;
  /** 1-based column. 0 when the position is unknown. */
  column: number;
  /** TypeScript diagnostic code, e.g. 2339. */
  code: number;
  category: "error" | "warning" | "suggestion" | "message";
  message: string;
}

export interface TypecheckResult {
  diagnostics: WorkflowDiagnostic[];
  /** Present only when the editor requests suggestions at a caret offset. */
  completions?: string[];
  /** True when at least one diagnostic has `category: "error"`. */
  hasErrors: boolean;
  /**
   * True when the TypeScript standard library could not be located, so only
   * syntax was checked. Callers should surface this: a clean result is much
   * weaker than a full check.
   */
  degraded: boolean;
}

export interface TypecheckWorkflowOptions {
  source: string;
  /** The generated ambient typings (see `generateInfraDts`). */
  dts: string;
  /** Override the lib directory (tests); otherwise auto-resolved. */
  libDir?: string;
  /** Cap on returned diagnostics. Default 50. */
  limit?: number;
  /** Zero-based UTF-16 offset within the original source. */
  completeAt?: number;
}

function categoryOf(category: ts.DiagnosticCategory): WorkflowDiagnostic["category"] {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return "error";
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "suggestion";
    default:
      return "message";
  }
}

export function checkVirtualWorkflow(
  opts: TypecheckWorkflowOptions,
  libDir: string | null,
  readLib: (name: string) => string | undefined,
  defaultLib: string,
): TypecheckResult {
  const limit = opts.limit ?? 50;

  // The sandbox evaluates the body as a module (see `buildProgram`), which is
  // what makes top-level `await` legal. Appending the marker rather than
  // prepending it keeps every original line number intact.
  const source = `${opts.source}\n;export {};\n`;

  const virtual = new Map<string, string>([
    [INFRA_FILE, opts.dts],
    [WORKFLOW_FILE, source],
  ]);

  const readFile = (fileName: string): string | undefined =>
    virtual.get(fileName) ?? readLib(fileName);

  const host: ts.CompilerHost = {
    fileExists: (fileName) => readFile(fileName) !== undefined,
    readFile,
    getSourceFile: (fileName, languageVersion) => {
      const text = readFile(fileName);
      return text === undefined
        ? undefined
        : ts.createSourceFile(fileName, text, languageVersion, true);
    },
    getDefaultLibFileName: () => defaultLib,
    getDefaultLibLocation: () => libDir ?? "",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };

  const options: ts.CompilerOptions = {
    // Mirrors the Monaco editor's options so headless and in-editor
    // diagnostics agree.
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: [ROOT_LIB],
    strict: false,
    noEmit: true,
    skipLibCheck: true,
    allowJs: false,
    types: [],
    ...(libDir ? {} : { noLib: true }),
  };
  const rootNames = [INFRA_FILE, WORKFLOW_FILE];
  let program: ts.Program;
  let completions: string[] | undefined;
  if (opts.completeAt !== undefined) {
    const offset = opts.completeAt;
    if (!Number.isInteger(offset) || offset < 0 || offset > opts.source.length)
      throw new RangeError("Invalid workflow caret position");
    // Use the same virtual files for editor suggestions and diagnostics. No
    // project search, filesystem fallback, auto-imports or package discovery.
    const service = ts.createLanguageService({
      getCompilationSettings: () => options,
      getScriptFileNames: () => rootNames,
      getScriptSnapshot(fileName) {
        const text = readFile(fileName);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getScriptVersion: () => "1",
      getCurrentDirectory: host.getCurrentDirectory,
      getDefaultLibFileName: host.getDefaultLibFileName,
      readFile,
      fileExists: host.fileExists,
      readDirectory: () => [],
    });
    try {
      const results = service.getCompletionsAtPosition(WORKFLOW_FILE, offset, {
        includeCompletionsForModuleExports: false,
        includeCompletionsWithInsertText: false,
      });
      completions = (results?.entries ?? [])
        .filter((entry) => !entry.source && !entry.hasAction)
        .map((entry) => entry.name)
        .filter((name) => name.length <= 200 && !/[\x00-\x1F]/.test(name))
        .slice(0, 512);
      program = service.getProgram() ?? ts.createProgram({ rootNames, options, host });
    } finally {
      service.dispose();
    }
  } else {
    program = ts.createProgram({ rootNames, options, host });
  }

  const sf = program.getSourceFile(WORKFLOW_FILE);
  const raw = sf
    ? [
        ...program.getSyntacticDiagnostics(sf),
        ...(libDir ? program.getSemanticDiagnostics(sf) : []),
      ]
    : [];

  const diagnostics: WorkflowDiagnostic[] = raw.slice(0, limit).map((d) => {
    const pos =
      d.file && d.start !== undefined
        ? d.file.getLineAndCharacterOfPosition(Math.min(opts.source.length, d.start))
        : { line: -1, character: -1 };
    return {
      line: pos.line + 1,
      column: pos.character + 1,
      code: d.code,
      category: categoryOf(d.category),
      message: ts.flattenDiagnosticMessageText(d.messageText, " "),
    };
  });

  return {
    diagnostics,
    ...(completions !== undefined ? { completions } : {}),
    hasErrors: diagnostics.some((d) => d.category === "error"),
    degraded: !libDir,
  };
}

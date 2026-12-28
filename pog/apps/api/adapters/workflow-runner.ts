// Runs customers' workflow and graph code in its sandbox, as a program of its
// own. The server starts one for each run, writes what to do as the first line
// of its input, and answers what the sandbox asks for. One JSON value a line,
// both ways. It is given nothing else: no settings, no database, no network.
import { createInterface } from "node:readline";
import {
  generateGraphDts,
  generateInfraDts,
  generateInfraDtsParts,
  runGraph,
  runWorkflow,
  typecheckWorkflow,
  type GraphHost,
  type WorkflowHost,
} from "@infrawrench/workflow-runtime";

const write = process.stdout.write.bind(process.stdout);
// Only the protocol goes to the output.
console.log = console.info = console.debug = console.warn = console.error;

type Message = Record<string, any>;

const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const stop = new AbortController();
let asked = 0;

function say(message: Message): void {
  write(JSON.stringify(message) + "\n");
}

function ask(target: string, method: string, args: unknown[]): Promise<unknown> {
  const id = ++asked;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    say({ ask: id, target, method, args: args.map((a) => (a === undefined ? null : a)) });
  });
}

/** Every method there is, answered by the server. */
function remote<T>(target: string, without: string[]): T {
  return new Proxy(
    {},
    {
      get: (_none, name) =>
        typeof name !== "string" || name === "then" || without.includes(name)
          ? undefined
          : (...args: unknown[]) => ask(target, name, args),
    },
  ) as T;
}

/** `refused` holds why each operation is not allowed; what it lacks is unknown. */
function authorizer(refused: Record<string, string>) {
  return (operation: string): void => {
    const why = Object.hasOwn(refused, operation)
      ? refused[operation]!
      : `Not permitted: the operation "${operation}" is unknown to this server.`;
    if (why) throw new Error(why);
  };
}

const onLog = (entry: unknown) => say({ log: entry });

async function work(job: Message): Promise<unknown> {
  switch (job["do"]) {
    case "typings":
      return job["graph"]
        ? `${generateGraphDts({ omitFetch: true })}\n${generateInfraDts(job["infra"])}`
        : generateInfraDts(job["infra"]);
    case "parts":
      return generateInfraDtsParts(job["infra"]);
    case "check":
      return typecheckWorkflow({
        source: job["source"],
        dts: job["graph"]
          ? `${generateGraphDts({ omitFetch: true })}\n${generateInfraDts(job["infra"])}`
          : generateInfraDts(job["infra"]),
      });
    case "workflow":
      return runWorkflow({
        source: job["source"],
        host: remote<WorkflowHost>("infra", []),
        secrets: job["secrets"],
        interactive: job["interactive"] === true,
        event: job["event"],
        debug: job["debug"] === true,
        signal: stop.signal,
        authorize: authorizer(job["refused"]),
        onLog,
      });
    case "graph":
      return runGraph({
        source: job["source"],
        host: remote<GraphHost>("graph", []),
        ...(job["accountsTree"]
          ? {
              infra: {
                accountsTreeJson: JSON.stringify(job["accountsTree"]),
                host: remote<WorkflowHost>("infra", ["line"]),
                authorize: authorizer(job["refused"]),
              },
            }
          : {}),
        ...(job["controls"] ? { controls: job["controls"] } : {}),
        ...(job["button"] ? { button: job["button"] } : {}),
        ...(job["trigger"] ? { trigger: job["trigger"] } : {}),
        signal: stop.signal,
      });
    default:
      throw new Error("Unknown job");
  }
}

let started = false;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line) as Message;
  if (!started) {
    started = true;
    work(message).then(
      (done) => finish({ done: withoutPaths(done) ?? null }),
      (error: unknown) =>
        finish({ failed: error instanceof Error ? error.message : String(error) }),
    );
    return;
  }
  if (message["stop"]) {
    stop.abort();
    for (const one of waiting.values()) one.reject(new Error("Workflow stopped"));
    waiting.clear();
    return;
  }
  const one = waiting.get(message["answer"]);
  if (!one) return;
  waiting.delete(message["answer"]);
  if (typeof message["error"] === "string") {
    const error = new Error(message["error"]);
    // Customers see this, and the real one is about this program.
    error.stack = `Error: ${error.message}`;
    one.reject(error);
  } else one.resolve(message["value"]);
});
// Nobody is left to answer.
lines.on("close", () => process.exit(1));

/** Where in the customer's code it broke, without where this program is. */
function withoutPaths(done: any): any {
  const stack = done?.error?.stack;
  if (typeof stack !== "string") return done;
  const own = stack
    .split("\nHost: ")[0]!
    .split("\n")
    .filter((line) => !/^\s+at /.test(line) || line.includes("/src/index.js"));
  return { ...done, error: { ...done.error, stack: own.join("\n") } };
}

function finish(message: Message): void {
  write(JSON.stringify(message) + "\n", () => process.exit(0));
}

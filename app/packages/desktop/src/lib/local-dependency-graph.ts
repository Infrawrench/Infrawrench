import { getDb } from "../db/client";
import { loadPlugins } from "../plugins/loader";
import { readLocalDependencyGraph } from "./read-local-dependency-graph";

export async function loadLocalDependencyGraph() {
  const db = await getDb();
  return readLocalDependencyGraph(<T>(query: string) => db.select<T[]>(query), loadPlugins);
}

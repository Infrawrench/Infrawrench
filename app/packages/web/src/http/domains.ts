/** Derive SDK documentation from the contract alone. Runtime routing belongs to Pog. */
import { Context } from "effect";
import { HttpApi, OpenApi } from "effect/http-api";
import { API_DEFINITIONS } from "@infrawrench/api-contract";

export interface Domain {
  readonly name: string;
  readonly openapi: () => OpenApi.OpenAPISpec;
  readonly endpoints: () => ReadonlyArray<DomainEndpoint>;
}

interface DomainEndpoint {
  readonly method: string;
  /** Router path, `/api/org/:orgId/budgets/:id`. */
  readonly path: string;
  /** The id Effect gives the operation by default, `budgets.get`. */
  readonly defaultOperationId: string;
  readonly annotations: Context.Context<never>;
}

function describeDomain(name: string, api: unknown): Domain {
  if (!HttpApi.isHttpApi(api)) throw new TypeError("Invalid HTTP contract for " + name);
  return {
    name,
    openapi: () => OpenApi.fromApi(api),
    endpoints: () => {
      const out: DomainEndpoint[] = [];
      HttpApi.reflect(api, {
        onGroup() {},
        onEndpoint({ endpoint, group, mergedAnnotations }) {
          out.push({
            method: endpoint.method,
            path: endpoint.path,
            defaultOperationId: `${group.identifier}.${endpoint.identifier}`,
            annotations: Context.merge(mergedAnnotations, endpoint.annotations),
          });
        },
      });
      return out;
    },
  };
}

export const DOMAINS: readonly Domain[] = Object.entries(API_DEFINITIONS).map(([name, api]) =>
  describeDomain(name, api),
);

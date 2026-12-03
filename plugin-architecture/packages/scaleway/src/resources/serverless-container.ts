import { f, o, rt } from "@infrawrench/plugin-base";
import { SCW_REGIONS } from "../locations.js";

export const ServerlessContainerResourceType = rt({
  id: "serverless-container",
  name: "Serverless Container",
  description: "A Scaleway Serverless Container (containers/v1)",
  equivalence: "container-app",
  fields: [
    f("name", "Name", { editable: false }),
    f("region", "Region", {
      showcase: true,
      kind: "enum",
      enumValues: SCW_REGIONS,
      editable: false,
      sizing: "region",
    }),
    f("status", "Status", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: [
        "ready",
        "creating",
        "updating",
        "upgrading",
        "deleting",
        "locking",
        "locked",
        "error",
        "unknown_status",
      ],
      editable: false,
    }),
    f("image", "Image", {
      showcase: true,
      description: "Container image, e.g. rg.fr-par.scw.cloud/ns/app:1.2",
    }),
    f("minScale", "Min Scale", { kind: "number", required: false }),
    f("maxScale", "Max Scale", { kind: "number", required: false }),
    f("memoryMb", "Memory (MB)", {
      showcase: true,
      kind: "number",
      required: false,
      sizing: "memory-mb",
    }),
    f("vcpu", "vCPU", { kind: "number", required: false, sizing: "vcpus" }),
    f("port", "Port", { kind: "number", required: false }),
    f("privacy", "Privacy", {
      kind: "enum",
      required: false,
      enumValues: ["public", "private"],
      editable: false,
    }),
    f("errorMessage", "Error", { required: false, editable: false }),
    f("namespaceId", "Namespace", { required: false, editable: false }),
  ],
  outputs: [o("endpoint", "Endpoint URL", { crypto: { role: "endpoint" } })],
  // Edit = `PATCH /containers/{id}`: image, scaling bounds and limits.
  supportsUpdate: true,
  // CPU, memory and instance count from Cockpit (needs the Cockpit token).
  supportsMetrics: true,
  iconKey: "container",
});

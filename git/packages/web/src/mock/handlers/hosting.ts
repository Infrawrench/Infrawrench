import { parseBranchKey, type BranchDeployment } from "@infrawrench/git-contract";
import { defineMockHandlers } from "../define";
import { accessTo, findRepository } from "../db";
import { hoursAgo } from "../settings-data";

/** The repository the mock's Hosting project deploys, by `owner/name`. */
const DEPLOYED = "acme/infra";

function preview(branch: string, showPlan: boolean): BranchDeployment {
  const host = branch.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return {
    projectName: "Storefront",
    projectSlug: "storefront",
    environmentName: branch,
    environmentKind: "preview",
    url: `https://storefront--${host}.acme.example`,
    productionBranch: "main",
    appUrl: "https://app.infrawrench.com/org/org_acme/hosting/prj_storefront",
    release: {
      number: 3,
      status: "deploying",
      statusLabel: "Deploying",
      commitSha: "4f1c2a9e7b3d5c8f0a6e1b2d3c4f5a6b7c8d9e0f",
      commitMessage: "Add the checkout service",
      createdAt: hoursAgo(0.1),
      liveAt: null,
      steps: [
        { step: "build", label: "Build", status: "done", message: null },
        { step: "plan", label: "Plan", status: "done", message: null },
        { step: "provision", label: "Provision infrastructure", status: "done", message: null },
        { step: "upload", label: "Upload new versions", status: "running", message: "2 of 3" },
        { step: "flip", label: "Switch traffic", status: "pending", message: null },
      ],
      planSummary: "1 service added, 1 route added, 1 variable added",
      planLines: showPlan
        ? ["Service checkout added", "Route /checkout added", "Variable STRIPE_KEY added"]
        : null,
    },
  };
}

const production: BranchDeployment = {
  projectName: "Storefront",
  projectSlug: "storefront",
  environmentName: "production",
  environmentKind: "production",
  url: "https://storefront.acme.example",
  productionBranch: "main",
  appUrl: "https://app.infrawrench.com/org/org_acme/hosting/prj_storefront",
  release: {
    number: 41,
    status: "live",
    statusLabel: "Live",
    commitSha: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
    commitMessage: "Cache product images",
    createdAt: hoursAgo(26),
    liveAt: hoursAgo(25.9),
    steps: [
      { step: "build", label: "Build", status: "done", message: null },
      { step: "plan", label: "Plan", status: "done", message: null },
      { step: "upload", label: "Upload new versions", status: "done", message: null },
      { step: "flip", label: "Switch traffic", status: "done", message: null },
      { step: "retain", label: "Retain the previous release", status: "done", message: null },
    ],
    planSummary: "No changes",
    planLines: [],
  },
};

export default defineMockHandlers({
  hosting: {
    branchDeployments: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      const key = parseBranchKey(params.branch);
      if (`${repo.owner.slug}/${repo.name}` !== DEPLOYED || key === null) {
        return { deployments: [] };
      }
      if (key.fork !== null || key.ordinal !== null) return { deployments: [] };
      const write = accessTo(repo) === "write" || accessTo(repo) === "admin";
      return {
        deployments: [key.branch === "main" ? production : preview(key.branch, write)],
      };
    },
  },
});

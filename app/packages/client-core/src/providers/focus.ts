/**
 * FOCUS service classification.
 *
 * FOCUS (the FinOps Open Cost and Usage Specification) requires every row of a
 * cost dataset to carry a `ServiceCategory` drawn from a fixed list, and
 * recommends a `ServiceSubcategory` drawn from a second fixed list in which
 * every subcategory has exactly one parent. Both lists below are copied from
 * the v1.3 specification
 * (https://github.com/FinOps-Open-Cost-and-Usage-Spec/FOCUS_Spec/tree/v1.3,
 * `columns/servicecategory.md` and `columns/servicesubcategory.md`), and are
 * unchanged in v1.4 (`datasets/cost_and_usage/columns/`), so one list serves
 * every version the exports write. They must only ever change alongside a
 * specification version bump: a value outside them makes the whole file
 * non-conformant. A version that changes them needs a list per version.
 *
 * Classifying a service is provider knowledge ("is `Workers` compute?"), so it
 * belongs to plugins: {@link FocusCapabilityDeclaration} on a plugin's
 * `manifest.costs.focus` is how a plugin states it. What lives here is the
 * generic part: the allowed values, and {@link classifyFocusService}, a
 * keyword fallback the host uses for a service no plugin classified. The
 * fallback only knows generic English terms ("database", "storage", "load
 * balancer"); a provider's product names go in that provider's plugin.
 */

/** `ServiceCategory` allowed values, FOCUS v1.3 and v1.4, in specification order. */
export const FOCUS_SERVICE_CATEGORIES = [
  "AI and Machine Learning",
  "Analytics",
  "Business Applications",
  "Compute",
  "Databases",
  "Developer Tools",
  "Multicloud",
  "Identity",
  "Integration",
  "Internet of Things",
  "Management and Governance",
  "Media",
  "Migration",
  "Mobile",
  "Networking",
  "Security",
  "Storage",
  "Web",
  "Other",
] as const;

export type FocusServiceCategory = (typeof FOCUS_SERVICE_CATEGORIES)[number];

/**
 * `ServiceSubcategory` allowed values, FOCUS v1.3, keyed by their one parent.
 * Every category ends in its own `Other (<category>)` member, which is what a
 * service with no closer fit is recorded as.
 */
export const FOCUS_SERVICE_SUBCATEGORIES = {
  "AI and Machine Learning": [
    "AI Platforms",
    "Bots",
    "Generative AI",
    "Machine Learning",
    "Natural Language Processing",
    "Other (AI and Machine Learning)",
  ],
  Analytics: [
    "Analytics Platforms",
    "Business Intelligence",
    "Data Processing",
    "Search",
    "Streaming Analytics",
    "Other (Analytics)",
  ],
  "Business Applications": ["Productivity and Collaboration", "Other (Business Applications)"],
  Compute: [
    "Containers",
    "End User Computing",
    "Quantum Compute",
    "Serverless Compute",
    "Virtual Machines",
    "Other (Compute)",
  ],
  Databases: [
    "Caching",
    "Data Warehouses",
    "Ledger Databases",
    "NoSQL Databases",
    "Relational Databases",
    "Time Series Databases",
    "Other (Databases)",
  ],
  "Developer Tools": [
    "Developer Platforms",
    "Continuous Integration and Deployment",
    "Development Environments",
    "Source Code Management",
    "Quality Assurance",
    "Other (Developer Tools)",
  ],
  Multicloud: ["Multicloud Integration", "Other (Multicloud)"],
  Identity: ["Identity and Access Management", "Other (Identity)"],
  Integration: ["API Management", "Messaging", "Workflow Orchestration", "Other (Integration)"],
  "Internet of Things": ["IoT Analytics", "IoT Platforms", "Other (Internet of Things)"],
  "Management and Governance": [
    "Architecture",
    "Compliance",
    "Cost Management",
    "Data Governance",
    "Disaster Recovery",
    "Endpoint Management",
    "Observability",
    "Support",
    "Other (Management and Governance)",
  ],
  Media: ["Content Creation", "Gaming", "Media Streaming", "Mixed Reality", "Other (Media)"],
  Migration: ["Data Migration", "Resource Migration", "Other (Migration)"],
  Mobile: ["Other (Mobile)"],
  Networking: [
    "Application Networking",
    "Content Delivery",
    "Network Connectivity",
    "Network Infrastructure",
    "Network Routing",
    "Network Security",
    "Other (Networking)",
  ],
  Security: [
    "Secret Management",
    "Security Posture Management",
    "Threat Detection and Response",
    "Other (Security)",
  ],
  Storage: [
    "Backup Storage",
    "Block Storage",
    "File Storage",
    "Object Storage",
    "Storage Platforms",
    "Other (Storage)",
  ],
  Web: ["Application Platforms", "Other (Web)"],
  Other: ["Other (Other)"],
} as const satisfies Record<FocusServiceCategory, readonly string[]>;

/** Every `ServiceSubcategory` value, as a union. */
export type FocusServiceSubcategory =
  (typeof FOCUS_SERVICE_SUBCATEGORIES)[FocusServiceCategory][number];

/**
 * One service's place in the FOCUS taxonomy. `subcategory` must be a child of
 * `category`; the manifest schema rejects a mismatched pair, and so does
 * {@link isValidFocusClassification} for anything computed at runtime.
 */
export interface FocusServiceClassification {
  category: FocusServiceCategory;
  subcategory: FocusServiceSubcategory;
}

/**
 * How a plugin classifies the services it bills, for FOCUS-schema exports.
 *
 * Declarative on purpose (no callbacks): manifests are data that cross process
 * and serialization boundaries, and a rule list is also something a reviewer
 * can read against the provider's product catalogue.
 */
export interface FocusCapabilityDeclaration {
  /**
   * Rules tried in order against the row's `service`; the first whose `match`
   * occurs in it (case-insensitively) wins. Write the specific rule before the
   * general one: `"Elastic Container Registry"` before `"Container"`.
   */
  services?: Array<FocusServiceClassification & { match: string }>;
  /**
   * What a service no rule matched is. Set it for single-purpose providers (an
   * LLM API is "AI and Machine Learning" whatever its line items are called);
   * leave it unset for a broad catalogue, where the host's generic keyword
   * fallback ({@link classifyFocusService}) is a better guess than any one
   * default.
   */
  default?: FocusServiceClassification;
}

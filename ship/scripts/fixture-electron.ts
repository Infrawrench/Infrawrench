import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const reply = readFileSync(new URL("./chat-reply.md", import.meta.url), "utf8");
import chatList from "./chat-list.json";
import currency from "./currency.json";
import allocation from "./allocation.json";
import { costSectionClient } from "./cost-sections-client";
import responses from "./organization.json";
// Only loaded by the temporary comparison build. Supply the same simulated
// organization and policy as compare.py without a live cloud account.
import type { Plugin } from "vite";

// The desktop also reads through RPC and the settings client, bypassing
// CloudHttp. Record those calls where the fixture substitutes the transport.
// Keep query strings, arguments, values and credentials out of the trace.
const traceRead = `
  function parityRead(path, result) {
    (window.__parityRequests ??= []).push({method:"GET",path:path.split("?")[0],known:result!==undefined});
    return result;
  }
`;

export default function comparisonFixture(mode: "local" | "organization" = "organization"): Plugin {
  // A linked node_modules may point at another checkout's dist. Resolve the
  // renderer's shared packages from the same sources as this worktree.
  const packages = fileURLToPath(new URL("../../app/packages/", import.meta.url));
  const entries = new Map<string, Record<string, { import: string }>>();
  for (const name of ["ui", "client-core"]) {
    const manifest = JSON.parse(readFileSync(resolve(packages, name, "package.json"), "utf8"));
    entries.set(name, manifest.exports);
  }
  function replace(code: string, pattern: RegExp, value: string) {
    if (!pattern.test(code)) throw Error("Desktop fixture no longer matches " + pattern);
    return code.replace(pattern, value);
  }
  return {
    name: "comparison-" + mode,
    enforce: "pre",
    async resolveId(source, importer) {
      const [scope, name, ...rest] = source.split("/");
      if (scope !== "@infrawrench" || !entries.has(name)) return;
      const exports = entries.get(name)!;
      const subpath = rest.join("/");
      const entry =
        exports[subpath ? "./" + subpath : "."]?.import ??
        exports["./*"]?.import.replace("*", subpath);
      if (!entry) return;
      const local = resolve(
        packages,
        name,
        entry.replace("./dist/", "./src/").replace(/\.js$/, ""),
      );
      const resolved = await this.resolve(local, importer, { skipSelf: true });
      if (!resolved) throw new Error("Missing comparison source for " + source);
      return resolved;
    },
    transform(code, id) {
      const accountModule = JSON.stringify(
        fileURLToPath(new URL("./account-setup-fixture.ts", import.meta.url)),
      );
      if (mode === "local" && id.endsWith("/src/lib/agent-client.ts")) {
        const mock = fileURLToPath(new URL("./local-agent-client.ts", import.meta.url));
        return `export { createDesktopAgentClient } from ${JSON.stringify(mock)};`;
      }
      if (mode === "local" && id.endsWith("/src/lib/local-credentials.ts")) {
        return (
          `import { armAccountFixture, saveLocalExample } from ${accountModule};
          const addingExample = armAccountFixture("account-new");\n` +
          replace(
            code,
            /return runRpc\(DesktopRpcClient\.use\(\(rpc\) => rpc\.LocalAccountCreate\(account\)\)\);/,
            "if (addingExample) return saveLocalExample(account);\n  $&",
          )
        );
      }
      if (mode === "local" && id.endsWith("/src/db/client.ts")) {
        return (
          `import { localExampleRows } from ${accountModule};\n` +
          replace(
            code,
            /function select\(sql: string, params\?: unknown\[\]\): Promise<unknown> \{/,
            "$&\n  const examples = localExampleRows(sql); if (examples) return Promise.resolve(examples);",
          )
        );
      }
      // Only the named workflow comparisons opt into the in-memory client.
      // All other local scenes, including dashboard pins, retain their renderer.
      const workflowModule = fileURLToPath(new URL("./workflow-fixture.ts", import.meta.url));
      const workflowImport = `import { workflowScene, workflowFixture, workflowRepos, workflowBudgets } from ${JSON.stringify(workflowModule)};\n`;
      if (mode === "local" && id.endsWith("/src/lib/workflow-client.ts")) {
        return (
          workflowImport +
          replace(
            code,
            /export function createDesktopWorkflowClient\(\): WorkflowClient \{/,
            `$&\n if (workflowScene() === "workflows") return workflowFixture(askUser);`,
          )
        );
      }
      if (mode === "local") return;
      if (id.endsWith("/src/components/DesktopWorkflowsPanel.tsx")) {
        return (
          workflowImport +
          replace(
            code,
            /await listCloudBudgets\(activeCloudOrgId\)/,
            `workflowScene() === "workflow-cloud" ? workflowBudgets : $&`,
          )
        );
      }
      // Use the same "today" as the native calendar scene. Preserve dates
      // constructed from event data and other arguments.
      if (
        id.endsWith("/calendar/CalendarSection.tsx") ||
        id.endsWith("/compliance/ComplianceSection.tsx")
      ) {
        return replace(code, /new Date\(\)/g, 'new Date("2026-12-15T10:00:01Z")');
      }
      if (id.endsWith("/client-core/src/access-requests.ts")) {
        return replace(
          code,
          /now: number = Date\.now\(\)/g,
          'now: number = Date.parse("2026-12-15T10:00:01Z")',
        );
      }
      if (id.endsWith("/src/routes/__root.tsx")) {
        code = replace(
          code,
          /\(\) => useUIStore\.getState\(\)\.activeCloudOrgId,/,
          '() => "fixture",',
        );
        return replace(
          code,
          /getCloudAuthStatus\(\)\s*\.then[\s\S]*?\.finally\(\(\) => setCloudAuthChecked\(true\)\);/,
          'setCloudOrgs([{id:"fixture",displayName:"Example",role:"owner"}]); setCloudAuthenticated(true); setCloudAuthChecked(true);',
        );
      }
      if (id.endsWith("/src/lib/cloud-ssh-keys.ts")) {
        return replace(
          code + traceRead,
          /return runRpc\(DesktopRpcClient\.use\(\(rpc\) => rpc\.CloudSshKeysList\(\{ orgId \}\)\)\);/,
          'return Promise.resolve(parityRead("/ssh-keys",JSON.parse(sessionStorage.getItem("tool-responses") || "{}")["/ssh-keys"]) ?? [])',
        );
      }
      if (id.endsWith("/src/lib/cloud-client.ts")) {
        // Keep the renderer client, contract request encoders and response
        // handling intact. Terminate both transports in the fixture.
        code = replace(
          code,
          /DesktopRpcClient\.use\(\(rpc\) => rpc\.CloudHttp\(outgoing\)\)/,
          "Effect.sync(() => parityResponse(outgoing,false))",
        );
        code = replace(
          code,
          /DesktopRpcClient\.use\(\(rpc\) => rpc\.CloudHttpBytes\(outgoing\)\)/,
          "Effect.sync(() => parityResponse(outgoing,true))",
        );
        return (
          `import { armAccountFixture, saveCloudExample } from ${accountModule};
          const addingExample = armAccountFixture("org-account-new");\n` +
          code +
          `
          const defaultResponses=${JSON.stringify(responses)};
          function parityResponse({method,url,body},binary){
            const path=new URL(url,"https://fixture.invalid").pathname.replace(/^\\/api\\/org\\/fixture/,"");
            const fixtures=window.__parityFixtures ??= JSON.parse(sessionStorage.getItem("tool-responses") || "{}");
            const key=method+" "+path;
            if (addingExample && key === "POST /accounts") {
              (window.__parityRequests ??= []).push({ method, path, known: true });
              return saveCloudExample(body);
            }
            const uri=path+new URL(url,"https://fixture.invalid").search;
            const specific=fixtures[method+" "+uri]??fixtures[uri];
            const specified=specific!==undefined || Object.hasOwn(fixtures,key) || Object.hasOwn(fixtures,path);
            if(key==="POST /dashboards/validate-tabs") {
              const validTabIds=JSON.parse(body).tabs.map(row=>row.id);
              return {status:200,body:JSON.stringify({validTabIds})};
            }
            const known=specified || Object.hasOwn(defaultResponses,path);
            const record={method,path,known};
            (window.__parityRequests ??= []).push(record);
            if(!known || (method!=="GET" && !specified)) return {status:404,body:JSON.stringify({error:"No fixture response for "+path})};
            const value=specific!==undefined ? specific : specified ? (Object.hasOwn(fixtures,key)?fixtures[key]:fixtures[path]) : defaultResponses[path] ?? [];
            const result=path==="/custom-graphs/typings" ? value : JSON.stringify(value);
            return {status:200,body:binary?new TextEncoder().encode(result):result};
          }
        `
        );
      }
      if (id.endsWith("/src/lib/cloud-dashboards.ts")) {
        const data = JSON.stringify(responses);
        const handlers = {
          listCloudDashboards:
            'sessionStorage.getItem("fixture-dashboard") ? (window.__dashboards ??= fixtures["/dashboards"]) : []',
          getCloudDashboard:
            'parityRead("/dashboards/" + dashboardId, (sessionStorage.getItem("fixture-dashboard") === "widgets" ? JSON.parse(sessionStorage.getItem("tool-responses") || "{}") : fixtures)["/dashboards/" + dashboardId])',
          createCloudDashboard:
            '(() => {const next={id:"draft",name,isDefault:false}; window.__dashboards.push(next);return next})()',
          deleteCloudDashboard:
            "(window.__dashboards=window.__dashboards.filter(row=>row.id!==id), undefined)",
          renameCloudDashboard:
            "(window.__dashboards=window.__dashboards.map(row=>row.id===id?{...row,name}:row), undefined)",
          getCloudDefaultDashboard: 'fixtures["/dashboards/default"]',
          setMyCloudDefaultDashboard:
            '{...fixtures["/dashboards/default"], dashboardId, dashboardName:"Operations",source:"user",userDefaultDashboardId:dashboardId}',
          clearMyCloudDefaultDashboard: 'fixtures["/dashboards/default"]',
        };
        for (const [name, result] of Object.entries(handlers)) {
          code = replace(
            code,
            new RegExp(
              "(export (?:async )?function " + name + "\\([\\s\\S]*?\\{)[\\s\\S]*?^\\}",
              "m",
            ),
            `$1 const fixtures = ${data}; return Promise.resolve(${result}); }`,
          );
        }
        return code + traceRead;
      }
      if (id.endsWith("/src/lib/cloud-palette.ts")) {
        return (
          traceRead +
          `export function createDesktopPaletteClient() {
          return {listStarred: async()=>parityRead("/starred",[]), search:async(q)=>parityRead("/search",q==="Operations" && sessionStorage.getItem("fixture-dashboard")
            ? [{id:"ops",kind:"dashboard",displayName:"Operations",subtitle:"",pluginDisplayName:"Dashboards",resourceTypeLabel:"Dashboard"}] : []),unstar:async()=>undefined,
          star:async(ref)=>({...ref,displayName:"Operations",pluginDisplayName:"Dashboards",resourceTypeLabel:"Dashboard"})};
        }`
        );
      }
      if (id.endsWith("/src/lib/dashboard-export-client.ts")) {
        return `export function createDesktopDashboardExportClient(org,canManage) {
          const data=${JSON.stringify(responses)};
          let rows=[];
          return {
            listNotifications:async()=>structuredClone(rows),
            listDeliveryTargets:async()=>data["/dashboards/ops/notifications/targets"],
            downloadPdf:async()=>{window.__pdf=true},
            createNotification:async(_,row)=>{rows=[{...row,id:"scheduled"}];return rows[0]},
            updateNotification:async(_,id,row)=>{rows=[{...row,id}];return rows[0]},
            deleteNotification:async()=>{rows=[]},
            sendNotificationNow:async()=>({status:"succeeded",succeeded:4,attempted:4,pdfAttached:true,slackFilesUploaded:1})
          }
        }`;
      }
      if (id.endsWith("/src/lib/costs-client.ts")) {
        return (
          traceRead +
          `export function createDesktopCostsClient() {
          const data = ${JSON.stringify(responses)};
          return {
            loadDimensionValues: async (dimension, tagKey) => {
              const data = ${JSON.stringify(allocation)};
              const key = "/costs/dimensions?dimension=" + dimension + (tagKey ? "&tagKey=" + encodeURIComponent(tagKey) : "");
              return (data[key]?.values ?? []).map(item => typeof item === "string" ? {value:item, label:item} : item);
            },
            listScenarioModels: async () => [],
            getAlertEmailOptions: async () => window.__memberPicker ? {
              ...data["/alert-email"],
              members: [{ userId:"ada", email:"ada@example.test", name:"Ada" }],
              memberDomains:["example.test"]
            } : data["/alert-email"],
            loadCostStatus: async () => [],
            getCarbonEstimate: async () => ({}),
            createBudget: async () => ({id:"fixture"}),
            updateBudget: async () => ({}),
            deleteBudget: async () => ({}),
            queryCosts: async () => data["/costs/query"],
            listBudgets: async () => data["/budgets"],
            listSavedFilters: async () => window.__comparisonFilter ? [window.__comparisonFilter] : [],
            createSavedFilter: async input => {
              const filter = {...input, id:"saved-test"};
              window.__comparisonFilter = filter;
              return filter;
            },
            listCostCentres: async () => [],
            listBusinessMetrics: async () => [],
            ...(sessionStorage.getItem("cost-sections") ? ${costSectionClient} : {})
          };
        }`
        );
      }
      if (id.endsWith("/src/lib/cloud-workflows.ts")) {
        code = replace(
          code,
          /export function createCloudWorkflowClient\(orgId: string\): WorkflowClient \{[\s\S]*?^\}/m,
          `export function createCloudWorkflowClient(): WorkflowClient { return workflowFixture(); }`,
        );
        code = replace(
          code,
          /export async function getCloudGithubStatus[^\n]+\{\n/,
          `$& if (workflowScene() === "workflow-cloud") return { configured: true };\n`,
        );
        code = replace(
          code,
          /export async function listCloudGithubRepos[^\n]+\{\n/,
          `$& if (workflowScene() === "workflow-cloud") return workflowRepos;\n`,
        );
        code = workflowImport + code;
        return replace(
          code,
          /list: \(status\?: WorkflowApprovalStatus\) =>\s*listCloudWorkflowApprovals\(orgId, status \? \{ status \} : \{\}\),\s*decide:[^=]+=>\s*decideCloudWorkflowApproval\(orgId, approvalId, decision\),/,
          `list: async () => {
             window.__comparisonApprovals = true;
             if (workflowScene() === "workflow-cloud" && window.__approvalDecision) {
               window.__workflowRefreshFailed = true;
               throw Error("Refresh unavailable");
             }
             return window.__approvalDecision ? [] : ${JSON.stringify(responses["/workflow-approvals"])};
           },
           decide: async (id, decision) => {
             const [request] = ${JSON.stringify(responses["/workflow-approvals"])};
             if (orgId !== "fixture" || id !== request.id || !["approve","deny"].includes(decision))
               throw Error("Unexpected comparison approval");
             window.__approvalDecision = {id,decision};
             return {...request,status:decision === "approve" ? "approved" : "denied"};
           },`,
        );
      }
      if (id.endsWith("/src/lib/cloud-chat.ts")) {
        return (
          traceRead +
          `const data = ${JSON.stringify(responses)};
          const reply = ${JSON.stringify(reply)};
          const key = "/chat/conversations";
          const scenario = sessionStorage.getItem("parity-chats");
          if (scenario) {
            data[key] = scenario === "org-chat-list" ? ${JSON.stringify(chatList)} : { conversations: [] };
            for (const conversation of data[key].conversations)
              data[key+"/"+conversation.id] = {conversation,messages:[],pendingActions:[],pendingSecretRequests:[]};
          }
          window.__simulatedChat = true;
          export function createDesktopChatClient() {
            return {
              async *streamTurn(id, body) {
                const split = reply.indexOf("The sun");
                yield {type:"text_delta",delta:reply.slice(0,split)};
                await new Promise(resolve=>{window.__resumeReply=resolve});
                yield {type:"text_delta",delta:reply.slice(split)};
                // Hold the server's turn_end so the final streamed Markdown
                // can be inspected before history replaces it.
                await new Promise(resolve=>{window.__finishReply=resolve});
                data["/chat/conversations/"+id].messages.push(
                  {id:"4",role:"user",content:[{type:"text",text:body.text}]},
                  {id:"5",role:"assistant",content:[{type:"text",text:reply}]}
                );
                yield {type:"turn_end",hasPending:false};
              },
              async listConversations() { return structuredClone(data[key].conversations) },
              async setConversationModel(id, model) {
                data[key+"/"+id].conversation.model = model;
                window.__modelChange = {id, model};
              },
              async archiveConversation(id) {
                window.__archived = id;
                data[key].conversations = data[key].conversations.filter(c=>c.id!==id);
              },
              async createConversation(model) {
                window.__createdModel = model;
                const conversation = {id:"created",title:"New chat",model,updatedAt:"2026-01-11T12:00:00Z"};
                data[key].conversations.unshift(conversation);
                data[key+"/created"] = {conversation,messages:[],pendingActions:[],pendingSecretRequests:[]};
                return {id:conversation.id};
              },
              async getConversation(id) { return parityRead(key+"/"+id,structuredClone(data[key+"/"+id])) },
              async getSpend() { return parityRead("/chat/spend",data["/chat/spend"]) }
            }
          }`
        );
      }
      if (id.endsWith("/src/lib/cloud-accounts.ts")) {
        return replace(
          code,
          /return runRpc\(accounts\(\)\.list\(\{ params: \{ orgId \} \}\)\);/,
          'return JSON.parse(sessionStorage.getItem("fixture-accounts") || "[]");',
        );
      }
      if (id.endsWith("/src/lib/disabled-products.ts")) {
        return replace(
          code,
          /runRpc\(cloudClient\("products"\).*\)\)/,
          'Promise.resolve({disabled:JSON.parse(sessionStorage.getItem("fixture-disabled") || "[]")})',
        );
      }
      if (id.endsWith("/src/lib/settings-client.ts")) {
        return replace(
          code,
          /export function createDesktopSettingsApi\(\): SettingsApi \{[\s\S]*?\n\}/,
          traceRead +
            `export function createDesktopSettingsApi() {
            window.__comparisonSettings = true;
            window.__billingFixture = true;
            const fixtures = window.__allocation ??= ${JSON.stringify(allocation)};
            const fx = window.__currency ??= ${JSON.stringify(responses["/currency"])};
            const rules = fixtures["/cost-centres/rules"];
            const allocationPath = "/api/org/fixture/cost-centres/rules";
            const api = {
              async get(path) {
                const key = path.replace("/api/org/fixture", "");
                const route = key.split("?")[0];
                const issueFixtures = sessionStorage.getItem("fixture-issues");
                if (issueFixtures) {
                  const issues = JSON.parse(issueFixtures);
                  if (Object.hasOwn(issues,route)) return parityRead(route,issues[route]);
                }
                if (route === "/github-issues/branches") {
                  const tools = JSON.parse(sessionStorage.getItem("tool-responses") || "{}");
                  return parityRead(route,tools[route]) ?? [];
                }
                if (route === "/billing/status" && sessionStorage.getItem("fixture-billing")) {
                  return JSON.parse(sessionStorage.getItem("fixture-billing"));
                }
                if (key === "/currency") return structuredClone(fx);
                if (sessionStorage.getItem("fixture-allocation") && key in fixtures)
                  return structuredClone(fixtures[key]);
                if(path.endsWith("/products")) return {disabled: JSON.parse(sessionStorage.getItem("fixture-disabled") || "[]")};
                if (key==="/sharing/dashboard/ops" && window.__sharing)
                  return structuredClone(window.__sharing);
                if(route.startsWith("/jit-access/")){
                  const scoped=window.__parityFixtures ??= JSON.parse(sessionStorage.getItem("tool-responses") || "{}");
                  const known=Object.hasOwn(scoped,route);
                  (window.__parityRequests ??= []).push({method:"GET",path:route,known});
                  if(!known)throw Error("Missing JIT fixture for "+route);
                  return structuredClone(scoped[route]);
                }
                if (route === "/tag-policy/compliance" && window.__savedTags) {
                  const report = ${JSON.stringify(responses["/tag-policy/compliance"])};
                  return {...report,policy:window.__savedTags,accounts:report.accounts.map(row => ({...row,compliant:6,score:60}))};
                }
                if (route === "/api/profile" && sessionStorage.getItem("fixture-avatar")) {
                  return {...(${JSON.stringify(responses)})[route],profilePictureUrl:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><circle cx="28" cy="28" r="28" fill="teal"/></svg>')};
                }
                if (sessionStorage.getItem("fixture-agents")) {
                  if (route === "/agent-links") return [{id:"platform-a",platform:"example",label:"Example",effectiveScopes:["accounts:read","resources:read"],providers:[{id:"aws",displayName:"AWS"}]}];
                  if (route === "/agent-registrations") return [{id:"agent-a",label:"Reports",linkId:"platform-a",scopes:["accounts:read","resources:read"],providers:[]},{id:"agent-b",label:"Review"}];
                }
                if (route === "/change-freezes") return JSON.parse(sessionStorage.getItem("fixture-freezes") || "[]");
                if (route === "/saved-cost-filters") return [{id:"filter-a",name:"Production"}];
                if (route === "/cost-centres" && window.__createdCentre) return [structuredClone(window.__createdCentre)];
                if (window.__scopeTargets && route === "/cost-centres") return structuredClone(fixtures["/cost-centres"]);
                if (window.__scopeTargets && route === "/accounts") return [{id:"example",displayName:"Example services"}];
                if (route === "/cost-visibility") return {scopes:JSON.parse(sessionStorage.getItem("fixture-scopes") || "[]")};
                const ns = JSON.parse(sessionStorage.getItem("fixture-git") || "null");
                if (ns && route === "/git") return {
                  forgeUrl:"https://example.invalid",namespace:ns,plan:"free",
                  usage:{publicRepositories:1,privateRepositories:2,privateStorageBytes:1610612736},
                  limits:{includedStorageBytes:1073741824,privateStorageBytes:2147483648,privateRepositories:5}
                };
                if (ns && route === "/git/repositories") return {
                  repositories:[{name:"site",id:"site",visibility:"private",ci:{status:"passed"},openBranches:2,sizeBytes:1048576}]
                };
                return parityRead(route,(${JSON.stringify(responses)})[route]) ?? [];
              },
              async post(path,body) {
                if (path === "/api/org/fixture/billing/checkout" || path === "/api/org/fixture/billing/capacity/checkout" || path === "/api/org/fixture/billing/portal") {
                  (window.__billingCalls ??= []).push({path, body:body ?? null});
                  throw Error(path.endsWith("/portal") ? "Simulated portal stopped" : "Simulated checkout stopped");
                }
                if (path === "/api/org/fixture/cost-centres") {
                  if (body.name !== "Platform" || body.parentId !== null || Object.keys(body).length !== 2) {
                    throw Error("Unexpected cost centre");
                  }
                  window.__createdCentre = {id:"dept",name:"Platform",parentId:null,description:null};
                  return structuredClone(window.__createdCentre);
                }
                if (path === "/api/profile/mfa") {
                  return {factorId:"pending",challengeId:"challenge",secret:"EXAMPLEONLY",qrCode:null};
                }
                if (path === "/api/org/fixture/currency/rates/import") {
                  const {csv,preview} = ${JSON.stringify(currency)};
                  if (body.csv !== csv) throw Error("Unexpected CSV");
                  if (body.dryRun) return preview;
                  if (!body.skipInvalid) throw Error("Expected explicit skip");
                  fx.rates.push({...preview.rows[0].rate,id:"imported"});
                  return {...preview,applied:true};
                }
                if (path === allocationPath + "/swap") {
                  const a = rules.find(r=>r.id===body.aId), b = rules.find(r=>r.id===body.bId);
                  [a.priority,b.priority] = [b.priority,a.priority];
                  window.__swapped = body;
                  return structuredClone(rules.sort((a,b)=>a.priority-b.priority));
                }
                if (path === allocationPath) {
                  window.__added = body;
                  const row = {...body,id:"created"};
                  rules.push(row);
                  return row;
                }
                if (path === "/api/org/fixture/change-freezes") {
                  const row = {...body,id:"freeze-1",active:true,endsAt:body.endsAt ?? null};
                  sessionStorage.setItem("fixture-freezes",JSON.stringify([row]));
                  return row;
                }
                if (path === "/api/org/fixture/change-freezes/freeze-1/end") {
                  const [row] = JSON.parse(sessionStorage.getItem("fixture-freezes"));
                  sessionStorage.setItem("fixture-freezes",JSON.stringify([{...row,active:false}]));
                  return {ok:true};
                }
                const applying = path === "/api/org/fixture/config/apply";
                if (!applying && path !== "/api/org/fixture/config/plan") throw Error("Unsupported fixture operation");
                if (body.document?.budgets?.[0]?.name !== "Monthly") throw Error("Unexpected configuration");
                if (applying && sessionStorage.getItem("config-preview") !== JSON.stringify(body)) throw Error("Stale preview");
                sessionStorage.setItem("config-preview", JSON.stringify(body));
                return {
                  mode: body.mode, applied: applying,
                  changes:[{section:"budgets",action:"create",key:"Monthly"}],
                  counts:{create:1,update:0,delete:0,unchanged:0},
                  unresolved:[]
                };
              },
              async delete(path) {
                if (path === "/api/profile/mfa/pending") {
                  window.__cancelledSetup = true;
                  return {ok:true};
                }
                if (path.startsWith("/api/org/fixture/currency/rates/")) {
                  fx.rates = fx.rates.filter(rate => rate.id !== path.split("/").pop());
                  return {ok:true};
                }
                if (path === allocationPath + "/created") {
                  window.__removed = rules.pop().id;
                  return {ok:true};
                }
                if (path === "/api/org/fixture/change-freezes/freeze-1") {
                  sessionStorage.removeItem("fixture-freezes");
                  return {ok:true};
                }
                if (path !== "/api/org/fixture/cost-visibility/role/role-admin") throw Error("Unsupported fixture operation");
                window.__scopeTargets = true;
                sessionStorage.setItem("fixture-scopes","[]");
                return {ok:true};
              },
              async put(path,body) {
                if (path.endsWith("/sharing/dashboard/ops")) {
                  window.__sharing = {...body,callerLevel:"owner"};
                  return window.__sharing;
                }
                if (path === "/api/org/fixture/currency") {
                  Object.assign(fx,body);
                  return structuredClone(fx);
                }
                if (path === "/api/org/fixture/currency/rates") {
                  if (body.rate === "99") throw Error("Rate update failed");
                  const row = {...body,id:"rate-" + (fx.rates.length + 1)};
                  fx.rates.push(row);
                  return row;
                }
                if (path === "/api/org/fixture/tag-policy") {
                  if (body.requiredTags.some(t => t.key === "rejected")) throw Error("Tag policy update failed");
                  window.__savedTags = structuredClone(body);
                  return body;
                }
                if (path === "/api/org/fixture/cost-visibility") {
                  if (body.principalId !== "role-admin") throw Error("Unexpected principal");
                  if (window.__scopeTargets && !window.__scopeTried) {
                    window.__scopeTried = true;
                    throw Error("Could not save scope");
                  }
                  sessionStorage.setItem("fixture-scopes",JSON.stringify([{...body,id:"scope",principalLabel:"Admin"}]));
                  return body;
                }
                if(path === "/api/org/fixture/git/namespace" || path === "/api/org/fixture/git/settings") {
                  const ns = {defaultVisibility:"private",...JSON.parse(sessionStorage.getItem("fixture-git") || "{}"),...body};
                  ns.url = "https://example.invalid/" + ns.slug;
                  sessionStorage.setItem("fixture-git",JSON.stringify(ns));
                  return ns;
                }
                if(!path.endsWith("/products")) throw Error("Unsupported fixture operation");
                sessionStorage.setItem("fixture-disabled",JSON.stringify(body.disabled));
                return body;
              }
            };
            // Only the paired organization replay provides this in-memory transport.
            return Object.fromEntries(["get","post","put","patch","delete"].map(method => [
              method, async (path,body) => {
                const reply = window.__organizationReplay?.(method.toUpperCase(),path,body);
                if (reply !== undefined) return reply;
                if (!api[method]) throw Error("Unsupported fixture operation");
                return api[method](path,body);
              }
            ]));
          }`,
        );
      }
    },
  };
}

package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/listvalidator"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/objectdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*hostingRoutesResource)(nil)
	_ resource.ResourceWithConfigure   = (*hostingRoutesResource)(nil)
	_ resource.ResourceWithImportState = (*hostingRoutesResource)(nil)
)

// NewHostingRoutesResource constructs the infrawrench_hosting_routes resource.
func NewHostingRoutesResource() resource.Resource { return &hostingRoutesResource{} }

type hostingRoutesResource struct{ client *iw.Client }

// hostingRoutesResourceModel is one environment's whole route table.
//
// One resource per environment rather than one per route, because the API
// only ever replaces the table whole (and refuses it whole, naming every
// problem): a per-route resource would have to read, splice and write the
// table, and two of them applying at once would each overwrite the other's
// route.
type hostingRoutesResourceModel struct {
	ID            types.String `tfsdk:"id"`
	ProjectID     types.String `tfsdk:"project_id"`
	EnvironmentID types.String `tfsdk:"environment_id"`
	Route         types.List   `tfsdk:"route"`
}

type hostingRouteModel struct {
	Host         types.String `tfsdk:"host"`
	Path         types.String `tfsdk:"path"`
	Methods      types.List   `tfsdk:"methods"`
	Targets      types.List   `tfsdk:"targets"`
	Fallback     types.Object `tfsdk:"fallback"`
	Requirements types.Object `tfsdk:"requirements"`
}

type hostingRouteTargetModel struct {
	ServiceID types.String `tfsdk:"service_id"`
	Weight    types.Int64  `tfsdk:"weight"`
	Placement types.Object `tfsdk:"placement"`
}

var hostingRouteTargetAttrTypes = map[string]attr.Type{
	"service_id": types.StringType,
	"weight":     types.Int64Type,
	"placement":  hostingPlacementObjectType,
}

var hostingRouteTargetObjectType = types.ObjectType{AttrTypes: hostingRouteTargetAttrTypes}

var hostingRouteAttrTypes = map[string]attr.Type{
	"host":         types.StringType,
	"path":         types.StringType,
	"methods":      types.ListType{ElemType: types.StringType},
	"targets":      types.ListType{ElemType: hostingRouteTargetObjectType},
	"fallback":     hostingPlacementObjectType,
	"requirements": types.ObjectType{AttrTypes: hostingLimitsAttrTypes},
}

var hostingRouteObjectType = types.ObjectType{AttrTypes: hostingRouteAttrTypes}

// The store's caps (`store-routes.ts`).
const (
	hostingMaxRoutes  = 200
	hostingMaxTargets = 10
)

var (
	hostingRouteMethods = []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}
	// hostingRoutePathPattern is an absolute path pattern without whitespace
	// (the server trims it).
	hostingRoutePathPattern = regexp.MustCompile(`^/\S*$`)
	// hostingHostPattern is a lowercase hostname without a trailing dot, the
	// form the server stores it in.
	hostingHostPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$`)
)

func (r *hostingRoutesResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_routes"
}

func (r *hostingRoutesResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "The whole route table of one Infrawrench Hosting environment: which requests go " +
			"to which services, where they run, and in what proportion.\n\n" +
			"**One resource per environment holds every route**, because the API replaces the table as " +
			"a set and refuses it as a set, naming every problem at once: hosts that are not the " +
			"environment's, unknown methods, and targets whose placement cannot carry what the route " +
			"needs (WebSockets, streaming, body size, duration). The most specific path wins, whatever " +
			"the order; ties keep the order written here.\n\n" +
			"Routes are served from the next deploy. `terraform destroy` empties the table, which also " +
			"takes effect on the next deploy.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "The environment id. Import with `<project_id>/<environment_id>`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"project_id": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "The `infrawrench_hosting_project`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"environment_id": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "The environment whose table this is: the project's " +
					"`production_environment_id`, or an `infrawrench_hosting_environment`'s `id`.",
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
		},
		Blocks: map[string]schema.Block{
			"route": schema.ListNestedBlock{
				MarkdownDescription: "One route, up to 200 per environment. Leave every block out for an " +
					"empty table.",
				Validators: []validatorList{sizeAtMost(hostingMaxRoutes)},
				NestedObject: schema.NestedBlockObject{
					Attributes: map[string]schema.Attribute{
						"host": schema.StringAttribute{
							Optional: true,
							MarkdownDescription: "Match only this hostname, lowercase and without a trailing dot: " +
								"one of the environment's domains (its platform hostname or an " +
								"`infrawrench_hosting_domain`). Omit it to match every hostname.",
							Validators: []validatorString{
								stringvalidator.RegexMatches(hostingHostPattern,
									"must be a lowercase hostname without a trailing dot"),
							},
						},
						"path": schema.StringAttribute{
							Required: true,
							MarkdownDescription: "`/api/*` (a prefix), `/exact`, or `/*` (everything). The most " +
								"specific match wins.",
							Validators: []validatorString{
								stringvalidator.RegexMatches(hostingRoutePathPattern,
									"must start with / and contain no whitespace"),
							},
						},
						"methods": schema.ListAttribute{
							Optional:    true,
							ElementType: types.StringType,
							MarkdownDescription: "Match only these methods, each one of `" +
								joinBackticked(hostingRouteMethods) + "` and listed once. Omit it to match " +
								"every method.",
							Validators: []validatorList{
								listvalidator.SizeAtLeast(1),
								listvalidator.UniqueValues(),
								listvalidator.ValueStringsAre(oneOfValidator(hostingRouteMethods...)),
							},
						},
						"targets": schema.ListNestedAttribute{
							Required: true,
							MarkdownDescription: "Where matching requests go, 1–10 targets. With more than one, " +
								"new sessions split by `weight`, and a session stays on its target.",
							Validators: []validatorList{sizeBetween(1, hostingMaxTargets)},
							NestedObject: schema.NestedAttributeObject{
								Attributes: map[string]schema.Attribute{
									"service_id": schema.StringAttribute{
										Required:            true,
										MarkdownDescription: "An `infrawrench_hosting_service`'s `id`.",
									},
									"weight": schema.Int64Attribute{
										Optional: true,
										Computed: true,
										Default:  int64default.StaticInt64(100),
										MarkdownDescription: "This target's share, 0–100; the router normalises " +
											"across the route's targets. Defaults to 100.",
										Validators: []validatorInt64{between(0, 100)},
									},
									"placement": schema.SingleNestedAttribute{
										Optional: true,
										Computed: true,
										Default:  objectdefault.StaticValue(infrawrenchPlacement()),
										MarkdownDescription: "Where this target runs the service. Defaults to " +
											"Infrawrench in the environment's location; the same service can run " +
											"in several places, one target each.",
										Attributes: hostingPlacementAttributes(),
									},
								},
							},
						},
						"fallback": schema.SingleNestedAttribute{
							Optional: true,
							MarkdownDescription: "A placement to retry on a timeout or a 5xx, for safe methods " +
								"only. Omit it for none.",
							Attributes: hostingPlacementAttributes(),
						},
						"requirements": schema.SingleNestedAttribute{
							Optional: true,
							MarkdownDescription: "What the route needs, checked against each target's declared " +
								"limits before anything deploys, so a route that needs WebSockets is refused on " +
								"a placement that cannot hold one. The placements data source lists each " +
								"placement's limits.",
							Attributes: map[string]schema.Attribute{
								"websockets": schema.BoolAttribute{
									Optional:            true,
									Computed:            true,
									Default:             booldefault.StaticBool(false),
									MarkdownDescription: "The route upgrades to WebSockets.",
								},
								"streaming": schema.BoolAttribute{
									Optional:            true,
									Computed:            true,
									Default:             booldefault.StaticBool(false),
									MarkdownDescription: "The route streams its responses.",
								},
								"max_request_body_bytes": schema.Int64Attribute{
									Optional:            true,
									MarkdownDescription: "The largest request body the route takes, in bytes.",
									Validators:          []validatorInt64{atLeast(0)},
								},
								"max_duration_seconds": schema.Int64Attribute{
									Optional:            true,
									MarkdownDescription: "The longest a request may run, in seconds.",
									Validators:          []validatorInt64{atLeast(0)},
								},
							},
						},
					},
				},
			},
		},
	}
}

func (r *hostingRoutesResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingRoutesResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingRoutesResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.write(ctx, plan, &resp.Diagnostics, &resp.State)
}

func (r *hostingRoutesResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingRoutesResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	routes, err := r.client.GetHostingRoutes(ctx, state.ProjectID.ValueString(), state.EnvironmentID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting routes", err.Error())
		return
	}

	refreshed, diags := hostingRoutesStateFrom(state.ProjectID.ValueString(), state.EnvironmentID.ValueString(), routes)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *hostingRoutesResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan hostingRoutesResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.write(ctx, plan, &resp.Diagnostics, &resp.State)
}

// write replaces the table with the plan's and records what the server kept.
// Create and Update are the same write.
func (r *hostingRoutesResource) write(ctx context.Context, plan hostingRoutesResourceModel, diags *diag.Diagnostics, state *tfState) {
	routes, d := hostingRoutesInputFrom(ctx, plan.Route)
	diags.Append(d...)
	if diags.HasError() {
		return
	}
	projectID, environmentID := plan.ProjectID.ValueString(), plan.EnvironmentID.ValueString()
	stored, err := r.client.ReplaceHostingRoutes(ctx, projectID, environmentID, routes)
	if err != nil {
		diags.AddError("Unable to write hosting routes", err.Error())
		return
	}
	next, d := hostingRoutesStateFrom(projectID, environmentID, stored)
	diags.Append(d...)
	diags.Append(state.Set(ctx, &next)...)
}

func (r *hostingRoutesResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingRoutesResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	_, err := r.client.ReplaceHostingRoutes(ctx, state.ProjectID.ValueString(), state.EnvironmentID.ValueString(), nil)
	if err != nil && !iw.IsNotFound(err) {
		resp.Diagnostics.AddError("Unable to empty hosting routes", err.Error())
	}
}

func (r *hostingRoutesResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parts, err := splitImportID(req.ID, 2, "<project_id>/<environment_id>")
	if err != nil {
		resp.Diagnostics.AddError("Invalid import id", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("project_id"), parts[0])...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("environment_id"), parts[1])...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), parts[1])...)
}

/* -------------------------------- mapping --------------------------------- */

func hostingRoutesInputFrom(ctx context.Context, list types.List) ([]iw.HostingRouteInput, diag.Diagnostics) {
	var diags diag.Diagnostics
	out := []iw.HostingRouteInput{}
	if list.IsNull() || list.IsUnknown() {
		return out, diags
	}
	var routes []hostingRouteModel
	diags.Append(list.ElementsAs(ctx, &routes, false)...)
	if diags.HasError() {
		return out, diags
	}
	for _, route := range routes {
		input := iw.HostingRouteInput{
			Host: stringPtr(route.Host),
			Path: route.Path.ValueString(),
		}
		if !route.Methods.IsNull() && !route.Methods.IsUnknown() {
			methods, d := stringSlice(ctx, route.Methods)
			diags.Append(d...)
			input.Methods = methods
		}

		var targets []hostingRouteTargetModel
		diags.Append(route.Targets.ElementsAs(ctx, &targets, false)...)
		input.Targets = make([]iw.HostingRouteTarget, 0, len(targets))
		for _, target := range targets {
			placement, d := hostingPlacementFrom(ctx, target.Placement)
			diags.Append(d...)
			if placement == nil {
				placement = &iw.HostingPlacement{Kind: "infrawrench"}
			}
			weight := int64(100)
			if w := int64Ptr(target.Weight); w != nil {
				weight = *w
			}
			input.Targets = append(input.Targets, iw.HostingRouteTarget{
				ServiceID: target.ServiceID.ValueString(),
				Placement: *placement,
				Weight:    weight,
			})
		}

		fallback, d := hostingPlacementFrom(ctx, route.Fallback)
		diags.Append(d...)
		input.Fallback = fallback

		requirements, d := hostingLimitsFrom(ctx, route.Requirements)
		diags.Append(d...)
		input.Requirements = requirements

		out = append(out, input)
	}
	return out, diags
}

func hostingRoutesStateFrom(projectID, environmentID string, routes []iw.HostingRoute) (hostingRoutesResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics
	model := hostingRoutesResourceModel{
		ID:            types.StringValue(environmentID),
		ProjectID:     types.StringValue(projectID),
		EnvironmentID: types.StringValue(environmentID),
	}

	values := make([]attr.Value, 0, len(routes))
	for _, route := range routes {
		methods := types.ListNull(types.StringType)
		if len(route.Methods) > 0 {
			list, d := types.ListValueFrom(context.Background(), types.StringType, route.Methods)
			diags.Append(d...)
			methods = list
		}

		targets := make([]attr.Value, 0, len(route.Targets))
		for i := range route.Targets {
			target := route.Targets[i]
			placement, d := hostingPlacementTo(&target.Placement)
			diags.Append(d...)
			value, d := types.ObjectValue(hostingRouteTargetAttrTypes, map[string]attr.Value{
				"service_id": types.StringValue(target.ServiceID),
				"weight":     types.Int64Value(target.Weight),
				"placement":  placement,
			})
			diags.Append(d...)
			targets = append(targets, value)
		}
		targetList, d := types.ListValue(hostingRouteTargetObjectType, targets)
		diags.Append(d...)

		fallback, d := hostingPlacementTo(route.Fallback)
		diags.Append(d...)
		requirements, d := hostingLimitsTo(route.Requirements)
		diags.Append(d...)

		value, d := types.ObjectValue(hostingRouteAttrTypes, map[string]attr.Value{
			"host":         stringValue(route.Host),
			"path":         types.StringValue(route.Path),
			"methods":      methods,
			"targets":      targetList,
			"fallback":     fallback,
			"requirements": requirements,
		})
		diags.Append(d...)
		values = append(values, value)
	}
	list, d := types.ListValue(hostingRouteObjectType, values)
	diags.Append(d...)
	model.Route = list
	return model, diags
}

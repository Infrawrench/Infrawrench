package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*hostingEnvironmentResource)(nil)
	_ resource.ResourceWithConfigure   = (*hostingEnvironmentResource)(nil)
	_ resource.ResourceWithImportState = (*hostingEnvironmentResource)(nil)
)

// NewHostingEnvironmentResource constructs the infrawrench_hosting_environment resource.
func NewHostingEnvironmentResource() resource.Resource { return &hostingEnvironmentResource{} }

type hostingEnvironmentResource struct{ client *iw.Client }

// hostingEnvironmentResourceModel is a preview environment. Production is the
// project's: it is created with the project, cannot be deleted on its own, and
// its settings are attributes of infrawrench_hosting_project.
type hostingEnvironmentResourceModel struct {
	ID               types.String `tfsdk:"id"`
	ProjectID        types.String `tfsdk:"project_id"`
	Name             types.String `tfsdk:"name"`
	Branch           types.String `tfsdk:"branch"`
	Location         types.Object `tfsdk:"location"`
	SkewWindowHours  types.Int64  `tfsdk:"skew_window_hours"`
	URL              types.String `tfsdk:"url"`
	CurrentReleaseID types.String `tfsdk:"current_release_id"`
}

func (r *hostingEnvironmentResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_environment"
}

func (r *hostingEnvironmentResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A **preview** environment of an Infrawrench Hosting project, usually following a " +
			"branch: every push to the branch deploys it, at its own address.\n\n" +
			"Production is not one of these. It is created with its project and cannot be deleted on its " +
			"own, so its location and skew window are attributes of `infrawrench_hosting_project`, and its " +
			"id is that resource's `production_environment_id`; importing production here is refused.\n\n" +
			"Previews count against the organization's plan (3 on the free plan, 50 on a paid one). " +
			"Destroying one needs `hosting:deploy`: it stops serving and tears down its deployments and " +
			"preview database branches.",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned environment id. Import with `<project_id>/<environment_id>`."),
			"project_id": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "The `infrawrench_hosting_project`. Changing it replaces the environment.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"name": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "Display name, 1–100 characters, unique within the project. Its address " +
					"is derived from it (`<project slug>--<name as a slug>.<app domain>`). Changing it replaces " +
					"the environment.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 100),
					trimmedValidator("name"),
				},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"branch": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "The branch whose pushes deploy this environment; one environment per " +
					"branch, and never the production branch. Omit it for an environment deployed only by " +
					"hand. Changing it replaces the environment.",
				Validators: []validatorString{
					stringvalidator.RegexMatches(hostingBranchPattern, "must be a branch name without whitespace"),
				},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"location": schema.SingleNestedAttribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "Where it runs. Omitted, it starts from production's location and keeps " +
					"it. A change waits for the next deploy, whose plan lists what moves.",
				PlanModifiers: useStateForUnknownObject(),
				Attributes:    hostingLocationAttributes(),
			},
			"skew_window_hours": schema.Int64Attribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "How long a browser that loaded an older release keeps reaching it after " +
					"a deploy. 0–720 hours, and at most the plan's limit (24 on the free plan, 168 on a paid " +
					"one). Omitted, it starts from production's.",
				Validators:    []validatorInt64{between(0, hostingMaxSkewWindowHours)},
				PlanModifiers: []planmodifier.Int64{int64planmodifier.UseStateForUnknown()},
			},
			"url": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "The environment's platform address.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"current_release_id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "The release it serves, or null before its first deploy.",
			},
		},
	}
}

func (r *hostingEnvironmentResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingEnvironmentResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingEnvironmentResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	location, diags := hostingLocationFrom(ctx, plan.Location)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	projectID := plan.ProjectID.ValueString()
	created, err := r.client.CreateHostingEnvironment(ctx, projectID, iw.HostingEnvironmentCreate{
		Name:     plan.Name.ValueString(),
		Branch:   stringPtr(plan.Branch),
		Location: location,
	})
	if err != nil {
		resp.Diagnostics.AddError("Unable to create hosting environment", err.Error())
		return
	}
	state, diags := hostingEnvironmentStateFrom(created)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// The create route takes no skew window; it starts from production's.
	if hours := int64Ptr(plan.SkewWindowHours); hours != nil && *hours != created.SkewWindowHours {
		updated, err := r.client.UpdateHostingEnvironment(ctx, projectID, created.ID,
			iw.HostingEnvironmentUpdate{SkewWindowHours: hours})
		if err != nil {
			resp.Diagnostics.AddError("Unable to set the environment's skew window", err.Error())
			return
		}
		state, diags = hostingEnvironmentStateFrom(updated)
		resp.Diagnostics.Append(diags...)
		resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	}
}

func (r *hostingEnvironmentResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingEnvironmentResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetHostingEnvironment(ctx, state.ProjectID.ValueString(), state.ID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting environment", err.Error())
		return
	}
	if remote.Kind == "production" {
		resp.Diagnostics.AddError("Production is managed by its project",
			"This is the project's production environment. Manage its location and skew window with "+
				"infrawrench_hosting_project, and remove it from this resource's state.")
		return
	}

	refreshed, diags := hostingEnvironmentStateFrom(remote)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *hostingEnvironmentResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state hostingEnvironmentResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	location, diags := hostingLocationFrom(ctx, plan.Location)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	updated, err := r.client.UpdateHostingEnvironment(ctx, state.ProjectID.ValueString(), state.ID.ValueString(),
		iw.HostingEnvironmentUpdate{Location: location, SkewWindowHours: int64Ptr(plan.SkewWindowHours)})
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			hostingNotFoundWarning(&resp.Diagnostics, "environment")
			return
		}
		resp.Diagnostics.AddError("Unable to update hosting environment", err.Error())
		return
	}

	next, diags := hostingEnvironmentStateFrom(updated)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *hostingEnvironmentResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingEnvironmentResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if err := r.client.DeleteHostingEnvironment(ctx, state.ProjectID.ValueString(), state.ID.ValueString()); err != nil {
		if iw.IsNotFound(err) {
			return
		}
		resp.Diagnostics.AddError("Unable to delete hosting environment", err.Error())
	}
}

func (r *hostingEnvironmentResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	hostingImportID(ctx, req, resp, "id", "<project_id>/<environment_id>")
}

/* -------------------------------- mapping --------------------------------- */

func hostingEnvironmentStateFrom(remote *iw.HostingEnvironment) (hostingEnvironmentResourceModel, diag.Diagnostics) {
	location, diags := hostingLocationTo(&remote.Location)
	return hostingEnvironmentResourceModel{
		ID:               types.StringValue(remote.ID),
		ProjectID:        types.StringValue(remote.ProjectID),
		Name:             types.StringValue(remote.Name),
		Branch:           stringValue(remote.Branch),
		Location:         location,
		SkewWindowHours:  types.Int64Value(remote.SkewWindowHours),
		URL:              types.StringValue(remote.URL),
		CurrentReleaseID: stringValue(remote.CurrentReleaseID),
	}, diags
}

package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*hostingProjectResource)(nil)
	_ resource.ResourceWithConfigure   = (*hostingProjectResource)(nil)
	_ resource.ResourceWithImportState = (*hostingProjectResource)(nil)
)

// NewHostingProjectResource constructs the infrawrench_hosting_project resource.
func NewHostingProjectResource() resource.Resource { return &hostingProjectResource{} }

type hostingProjectResource struct{ client *iw.Client }

// hostingProjectResourceModel is a project and its production environment.
//
// The API creates production with the project and refuses to delete it on its
// own, so production has no resource of its own: its location and skew window
// are this resource's attributes, written through the environment route, and
// its id and address are computed here for routes, domains and variables to
// reference. Preview environments are `infrawrench_hosting_environment`.
type hostingProjectResourceModel struct {
	ID                         types.String `tfsdk:"id"`
	Name                       types.String `tfsdk:"name"`
	Slug                       types.String `tfsdk:"slug"`
	Repository                 types.String `tfsdk:"repository"`
	ProductionBranch           types.String `tfsdk:"production_branch"`
	Location                   types.Object `tfsdk:"location"`
	ProductionSkewWindowHours  types.Int64  `tfsdk:"production_skew_window_hours"`
	ProductionEnvironmentID    types.String `tfsdk:"production_environment_id"`
	ProductionURL              types.String `tfsdk:"production_url"`
	ProductionCurrentReleaseID types.String `tfsdk:"production_current_release_id"`
}

// hostingRepositoryPattern is `owner/name`; the forge's own name rules are the
// server's to apply.
var hostingRepositoryPattern = regexp.MustCompile(`^[^/\s]+/[^/\s]+$`)

// hostingBranchPattern refuses whitespace anywhere; the rest of Git's ref name
// rules are the server's.
var hostingBranchPattern = regexp.MustCompile(`^\S+$`)

// hostingMaxSkewWindowHours is the database's bound on the column; the plan's
// own limit (24 hours free, 168 paid) is lower and is the server's to apply.
const hostingMaxSkewWindowHours = 720

func (r *hostingProjectResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_project"
}

func (r *hostingProjectResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "An Infrawrench Hosting project: an app's services, environments, routes, " +
			"variables and domains, deployed from a forge repository.\n\n" +
			"Creating a project creates its **production environment** with it, and production cannot be " +
			"deleted on its own, so it has no resource of its own: its `location` and skew window are " +
			"attributes here, and `production_environment_id` is what `infrawrench_hosting_routes`, " +
			"`infrawrench_hosting_domain` and `infrawrench_hosting_variable` reference. Preview " +
			"environments are `infrawrench_hosting_environment`.\n\n" +
			"Configuration changes take effect on the next deploy (a push to the production branch, or a " +
			"deploy from the app or the CLI); this provider manages configuration, never releases.\n\n" +
			"Destroying a project needs `hosting:deploy`: it stops serving every environment, tears down " +
			"what it deployed and releases what it provisioned. Databases in your own accounts are " +
			"detached, never deleted.",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned project id. Use it with `terraform import`."),
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name, 1–100 characters.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 100),
					trimmedValidator("name"),
				},
			},
			"slug": schema.StringAttribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "The project's address: production serves at `<slug>.<app domain>`, previews " +
					"at `<slug>--<branch>.<app domain>`. Lowercase letters, digits and single dashes, 1–40 " +
					"characters; a few platform words (`www`, `api`, `app` and the like) are reserved. Derived " +
					"from `name` when omitted. Changing it replaces the project.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, hostingSlugMaxLength),
					stringvalidator.RegexMatches(hostingSlugPattern,
						"must be lowercase letters, digits and single dashes, starting and ending with a letter or digit"),
				},
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
					stringplanmodifier.RequiresReplace(),
				},
			},
			"repository": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "The forge repository the project deploys from, `owner/name`. Every push " +
					"to the production branch deploys production, and every push to a preview environment's " +
					"branch deploys that preview. Omit it for a project deployed only from the CLI.",
				Validators: []validatorString{
					stringvalidator.RegexMatches(hostingRepositoryPattern, "must be owner/name"),
				},
			},
			"production_branch": schema.StringAttribute{
				Optional: true,
				Computed: true,
				Default:  stringdefault.StaticString("main"),
				MarkdownDescription: "The branch production follows. Defaults to `main`. Changing it moves " +
					"production to the new branch from its next push; the address does not change. A " +
					"preview environment following the same branch must be deleted first.",
				Validators: []validatorString{
					stringvalidator.RegexMatches(hostingBranchPattern, "must be a branch name without whitespace"),
				},
			},
			"location": schema.SingleNestedAttribute{
				Required: true,
				MarkdownDescription: "Where production runs: a metro or an area, and optionally a jurisdiction. " +
					"Preview environments start from it. Changing it is a deploy like any other: the next " +
					"plan lists what moves, and stateful pieces stay where they are.",
				Attributes: hostingLocationAttributes(),
			},
			"production_skew_window_hours": schema.Int64Attribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "How long a browser that loaded an older release keeps reaching it after " +
					"a deploy, so a deploy never breaks a page mid-session. 0–720 hours, and at most the " +
					"plan's limit (24 on the free plan, 168 on a paid one). Read from the server when omitted.",
				Validators:    []validatorInt64{between(0, hostingMaxSkewWindowHours)},
				PlanModifiers: []planmodifier.Int64{int64planmodifier.UseStateForUnknown()},
			},
			"production_environment_id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "The production environment's id, for routes, domains and variables.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"production_url": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Production's platform address, `https://<slug>.<app domain>`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"production_current_release_id": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "The release production serves, or null before its first deploy. Changes " +
					"with every deploy, so it is read, never planned.",
			},
		},
	}
}

func (r *hostingProjectResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingProjectResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingProjectResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	location, diags := hostingLocationFrom(ctx, plan.Location)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	created, err := r.client.CreateHostingProject(ctx, iw.HostingProjectCreate{
		Name:             plan.Name.ValueString(),
		Slug:             stringPtr(plan.Slug),
		Repository:       stringPtr(plan.Repository),
		ProductionBranch: stringPtr(plan.ProductionBranch),
		Location:         *location,
	})
	if err != nil {
		resp.Diagnostics.AddError("Unable to create hosting project", err.Error())
		return
	}
	// The project exists from here: record it before anything else can fail,
	// so a failed follow-up write leaves a tainted resource rather than an
	// orphan Terraform does not know about.
	state := hostingProjectStateFrom(created)
	resp.Diagnostics.Append(state.locationFrom(created)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	production := created.Production()
	if hours := int64Ptr(plan.ProductionSkewWindowHours); hours != nil && production != nil &&
		*hours != production.SkewWindowHours {
		updated, err := r.client.UpdateHostingEnvironment(ctx, created.Project.ID, production.ID,
			iw.HostingEnvironmentUpdate{SkewWindowHours: hours})
		if err != nil {
			resp.Diagnostics.AddError("Unable to set production's skew window", err.Error())
			return
		}
		state.ProductionSkewWindowHours = types.Int64Value(updated.SkewWindowHours)
		resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	}
}

func (r *hostingProjectResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingProjectResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetHostingProject(ctx, state.ID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting project", err.Error())
		return
	}

	refreshed := hostingProjectStateFrom(remote)
	resp.Diagnostics.Append(refreshed.locationFrom(remote)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *hostingProjectResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state hostingProjectResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	projectID := state.ID.ValueString()

	_, err := r.client.UpdateHostingProject(ctx, projectID, iw.HostingProjectUpdate{
		Name:             stringPtr(plan.Name),
		Repository:       stringPtr(plan.Repository),
		ProductionBranch: stringPtr(plan.ProductionBranch),
	})
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			hostingNotFoundWarning(&resp.Diagnostics, "project")
			return
		}
		resp.Diagnostics.AddError("Unable to update hosting project", err.Error())
		return
	}

	location, diags := hostingLocationFrom(ctx, plan.Location)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	productionID := state.ProductionEnvironmentID.ValueString()
	if productionID == "" {
		detail, err := r.client.GetHostingProject(ctx, projectID)
		if err != nil {
			resp.Diagnostics.AddError("Unable to read hosting project", err.Error())
			return
		}
		if production := detail.Production(); production != nil {
			productionID = production.ID
		}
	}
	if productionID != "" {
		_, err := r.client.UpdateHostingEnvironment(ctx, projectID, productionID, iw.HostingEnvironmentUpdate{
			Location:        location,
			SkewWindowHours: int64Ptr(plan.ProductionSkewWindowHours),
		})
		if err != nil {
			resp.Diagnostics.AddError("Unable to update the production environment", err.Error())
			return
		}
	}

	remote, err := r.client.GetHostingProject(ctx, projectID)
	if err != nil {
		resp.Diagnostics.AddError("Unable to read hosting project", err.Error())
		return
	}
	next := hostingProjectStateFrom(remote)
	resp.Diagnostics.Append(next.locationFrom(remote)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *hostingProjectResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingProjectResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if err := r.client.DeleteHostingProject(ctx, state.ID.ValueString()); err != nil {
		if iw.IsNotFound(err) {
			return
		}
		resp.Diagnostics.AddError("Unable to delete hosting project", err.Error())
	}
}

func (r *hostingProjectResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

/* -------------------------------- mapping --------------------------------- */

func hostingProjectStateFrom(remote *iw.HostingProjectDetail) hostingProjectResourceModel {
	project := remote.Project
	model := hostingProjectResourceModel{
		ID:                         types.StringValue(project.ID),
		Name:                       types.StringValue(project.Name),
		Slug:                       types.StringValue(project.Slug),
		Repository:                 stringValue(project.Repository),
		ProductionBranch:           types.StringValue(project.ProductionBranch),
		Location:                   types.ObjectNull(hostingLocationAttrTypes),
		ProductionSkewWindowHours:  types.Int64Null(),
		ProductionEnvironmentID:    types.StringNull(),
		ProductionURL:              types.StringNull(),
		ProductionCurrentReleaseID: types.StringNull(),
	}
	if production := remote.Production(); production != nil {
		model.ProductionSkewWindowHours = types.Int64Value(production.SkewWindowHours)
		model.ProductionEnvironmentID = types.StringValue(production.ID)
		model.ProductionURL = types.StringValue(production.URL)
		model.ProductionCurrentReleaseID = stringValue(production.CurrentReleaseID)
	}
	return model
}

// locationFrom fills the production location, which needs diagnostics.
func (m *hostingProjectResourceModel) locationFrom(remote *iw.HostingProjectDetail) diag.Diagnostics {
	production := remote.Production()
	if production == nil {
		return nil
	}
	location, diags := hostingLocationTo(&production.Location)
	m.Location = location
	return diags
}

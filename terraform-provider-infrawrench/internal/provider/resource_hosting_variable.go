package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/boolvalidator"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*hostingVariableResource)(nil)
	_ resource.ResourceWithConfigure   = (*hostingVariableResource)(nil)
	_ resource.ResourceWithImportState = (*hostingVariableResource)(nil)
)

// NewHostingVariableResource constructs the infrawrench_hosting_variable resource.
func NewHostingVariableResource() resource.Resource { return &hostingVariableResource{} }

type hostingVariableResource struct{ client *iw.Client }

// hostingVariableResourceModel is one environment variable of a project.
//
// A secret's value is write-only on the API: it is sealed when written and no
// route ever returns it, only that one is set. So for a secret, `value` is
// what configuration said and is never compared with the server; only the
// kind and whether a value is set are read back. A plain value is read back
// and drifts like any other attribute.
type hostingVariableResourceModel struct {
	ID             types.String `tfsdk:"id"`
	ProjectID      types.String `tfsdk:"project_id"`
	EnvironmentID  types.String `tfsdk:"environment_id"`
	ServiceID      types.String `tfsdk:"service_id"`
	Name           types.String `tfsdk:"name"`
	Value          types.String `tfsdk:"value"`
	Secret         types.Bool   `tfsdk:"secret"`
	DatabaseID     types.String `tfsdk:"database_id"`
	DatabaseOutput types.String `tfsdk:"database_output"`
	Kind           types.String `tfsdk:"kind"`
}

var (
	// hostingVariableNamePattern is `validateHostingVariableName`'s spelling.
	// `PORT` and the `IW_` and `INFRAWRENCH_` prefixes are the platform's and
	// refused by the server.
	hostingVariableNamePattern = regexp.MustCompile(`^[A-Z_][A-Z0-9_]*$`)
	// hostingDatabaseOutputPattern is a database output name, such as `url`.
	hostingDatabaseOutputPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
)

// hostingMaxVariableBytes is MAX_HOSTING_VARIABLE_BYTES in the store.
const hostingMaxVariableBytes = 32 * 1024

func (r *hostingVariableResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_variable"
}

func (r *hostingVariableResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "An environment variable of an Infrawrench Hosting project: a plain value, a " +
			"secret, or a reference to one of the project's databases.\n\n" +
			"A variable is scoped to the whole project, one environment, one service, or one service in " +
			"one environment; the narrowest scope that sets a name wins. The scope and the name are its " +
			"identity, so changing either replaces the variable, and creating one whose scope and name " +
			"already exist takes that variable over.\n\n" +
			"**Secrets are write-only.** The API seals a secret when it is written and never returns it, " +
			"only that one is set. With `secret = true`, `value` is kept from configuration and never " +
			"compared with the server: a secret changed in the app is not detected (a secret removed in " +
			"the app is, and is written again). After `terraform import` a secret's `value` is unknown to " +
			"Terraform, so the next apply writes the configured one. Plain values are read back and " +
			"drift like anything else.\n\n" +
			"Changes reach services in the next release.",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned variable id. Import with `<project_id>/<variable_id>`."),
			"project_id": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "The `infrawrench_hosting_project`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"environment_id": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "Set it only in this environment (the project's `production_environment_id` " +
					"or an `infrawrench_hosting_environment`'s `id`). Omit it for every environment.",
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"service_id": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Set it only for this `infrawrench_hosting_service`. Omit it for every service.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"name": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "Uppercase letters, digits and underscores, not starting with a digit, " +
					"1–255 characters. `PORT` and names starting with `IW_` or `INFRAWRENCH_` are the " +
					"platform's.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 255),
					stringvalidator.RegexMatches(hostingVariableNamePattern,
						"must be uppercase letters, digits and underscores, not starting with a digit"),
				},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"value": schema.StringAttribute{
				Optional:  true,
				Sensitive: true,
				MarkdownDescription: "The value, at most 32768 bytes. Exactly one of `value` and `database_id`. " +
					"Always sensitive in plans; with `secret = true` it is also never read back.",
				Validators: []validatorString{
					stringvalidator.ExactlyOneOf(path.MatchRoot("database_id")),
					stringvalidator.LengthAtMost(hostingMaxVariableBytes),
				},
			},
			"secret": schema.BoolAttribute{
				Optional: true,
				Computed: true,
				Default:  booldefault.StaticBool(false),
				MarkdownDescription: "Store `value` sealed and never return it. Defaults to `false`. Only with " +
					"`value`.",
				Validators: []validatorBool{boolvalidator.ConflictsWith(path.MatchRoot("database_id"))},
			},
			"database_id": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "A database node of the same project, by id. The value is that database's " +
					"`database_output`, resolved at each release, so a rotated credential reaches every " +
					"service in the next one.",
				Validators: []validatorString{stringvalidator.AlsoRequires(path.MatchRoot("database_output"))},
			},
			"database_output": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "With `database_id`: which of the database's outputs, as its resource " +
					"type names them (the resource's page in the app lists them), 1–100 characters.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 100),
					stringvalidator.RegexMatches(hostingDatabaseOutputPattern,
						"must be letters, digits, dots, dashes and underscores"),
					stringvalidator.AlsoRequires(path.MatchRoot("database_id")),
				},
			},
			"kind": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "`plain`, `secret` or `database`, as stored.",
			},
		},
	}
}

func (r *hostingVariableResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingVariableResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingVariableResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	stored, err := r.client.UpsertHostingVariable(ctx, plan.ProjectID.ValueString(), hostingVariableUpsertFrom(plan))
	if err != nil {
		resp.Diagnostics.AddError("Unable to set hosting variable", err.Error())
		return
	}
	state := hostingVariableStateFrom(stored, plan)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *hostingVariableResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingVariableResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetHostingVariable(ctx, state.ProjectID.ValueString(), state.ID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting variable", err.Error())
		return
	}

	refreshed := hostingVariableStateFrom(remote, state)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *hostingVariableResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state hostingVariableResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// The upsert is keyed on scope and name, which only change by replacement,
	// so this rewrites the same row.
	stored, err := r.client.UpsertHostingVariable(ctx, state.ProjectID.ValueString(), hostingVariableUpsertFrom(plan))
	if err != nil {
		resp.Diagnostics.AddError("Unable to set hosting variable", err.Error())
		return
	}
	next := hostingVariableStateFrom(stored, plan)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *hostingVariableResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingVariableResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if err := r.client.DeleteHostingVariable(ctx, state.ProjectID.ValueString(), state.ID.ValueString()); err != nil {
		if iw.IsNotFound(err) {
			return
		}
		resp.Diagnostics.AddError("Unable to delete hosting variable", err.Error())
	}
}

func (r *hostingVariableResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	hostingImportID(ctx, req, resp, "id", "<project_id>/<variable_id>")
}

/* -------------------------------- mapping --------------------------------- */

func hostingVariableUpsertFrom(model hostingVariableResourceModel) iw.HostingVariableUpsert {
	value := iw.HostingVariableValue{}
	switch {
	case !model.DatabaseID.IsNull() && !model.DatabaseID.IsUnknown():
		value.Kind = "database"
		value.DatabaseID = stringPtr(model.DatabaseID)
		value.Output = stringPtr(model.DatabaseOutput)
	case model.Secret.ValueBool():
		value.Kind = "secret"
		value.Value = stringPtr(model.Value)
	default:
		value.Kind = "plain"
		value.Value = stringPtr(model.Value)
	}
	if value.Kind != "database" && value.Value == nil {
		empty := ""
		value.Value = &empty
	}
	return iw.HostingVariableUpsert{
		Name:          model.Name.ValueString(),
		EnvironmentID: stringPtr(model.EnvironmentID),
		ServiceID:     stringPtr(model.ServiceID),
		Value:         value,
	}
}

// hostingVariableStateFrom maps what the server holds over prior, the plan on
// a write and the state on a read. A secret's value is never in the answer, so
// prior's is kept while the server says one is set; a secret the server says
// is unset reads as null, which plans a write of the configured value.
func hostingVariableStateFrom(remote *iw.HostingVariable, prior hostingVariableResourceModel) hostingVariableResourceModel {
	model := hostingVariableResourceModel{
		ID:             types.StringValue(remote.ID),
		ProjectID:      types.StringValue(remote.ProjectID),
		EnvironmentID:  stringValue(remote.EnvironmentID),
		ServiceID:      stringValue(remote.ServiceID),
		Name:           types.StringValue(remote.Name),
		Kind:           types.StringValue(remote.Value.Kind),
		Value:          types.StringNull(),
		Secret:         types.BoolValue(remote.Value.Kind == "secret"),
		DatabaseID:     types.StringNull(),
		DatabaseOutput: types.StringNull(),
	}
	switch remote.Value.Kind {
	case "plain":
		model.Value = types.StringValue(valueOrEmpty(remote.Value.Value))
	case "secret":
		if remote.Value.Set != nil && *remote.Value.Set && !prior.Value.IsUnknown() {
			model.Value = prior.Value
		}
	case "database":
		model.DatabaseID = stringValue(remote.Value.DatabaseID)
		model.DatabaseOutput = stringValue(remote.Value.Output)
	}
	return model
}

func valueOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

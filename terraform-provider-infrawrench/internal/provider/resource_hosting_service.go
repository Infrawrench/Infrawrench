package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/float64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                   = (*hostingServiceResource)(nil)
	_ resource.ResourceWithConfigure      = (*hostingServiceResource)(nil)
	_ resource.ResourceWithImportState    = (*hostingServiceResource)(nil)
	_ resource.ResourceWithValidateConfig = (*hostingServiceResource)(nil)
)

// NewHostingServiceResource constructs the infrawrench_hosting_service resource.
func NewHostingServiceResource() resource.Resource { return &hostingServiceResource{} }

type hostingServiceResource struct{ client *iw.Client }

type hostingServiceResourceModel struct {
	ID          types.String `tfsdk:"id"`
	ProjectID   types.String `tfsdk:"project_id"`
	Name        types.String `tfsdk:"name"`
	Shape       types.String `tfsdk:"shape"`
	Build       types.Object `tfsdk:"build"`
	Scaling     types.Object `tfsdk:"scaling"`
	Port        types.Int64  `tfsdk:"port"`
	HealthCheck types.Object `tfsdk:"health_check"`
	Schedule    types.String `tfsdk:"schedule"`
	Placement   types.Object `tfsdk:"placement"`
	Location    types.Object `tfsdk:"location"`
}

type hostingBuildModel struct {
	Path       types.String `tfsdk:"path"`
	Command    types.String `tfsdk:"command"`
	OutputDir  types.String `tfsdk:"output_dir"`
	Dockerfile types.String `tfsdk:"dockerfile"`
	Start      types.String `tfsdk:"start"`
}

var hostingBuildAttrTypes = map[string]attr.Type{
	"path":       types.StringType,
	"command":    types.StringType,
	"output_dir": types.StringType,
	"dockerfile": types.StringType,
	"start":      types.StringType,
}

type hostingScalingModel struct {
	Policy            types.String  `tfsdk:"policy"`
	MinInstances      types.Int64   `tfsdk:"min_instances"`
	MaxInstances      types.Int64   `tfsdk:"max_instances"`
	TargetConcurrency types.Int64   `tfsdk:"target_concurrency"`
	MemoryMb          types.Int64   `tfsdk:"memory_mb"`
	Cpus              types.Float64 `tfsdk:"cpus"`
}

var hostingScalingAttrTypes = map[string]attr.Type{
	"policy":             types.StringType,
	"min_instances":      types.Int64Type,
	"max_instances":      types.Int64Type,
	"target_concurrency": types.Int64Type,
	"memory_mb":          types.Int64Type,
	"cpus":               types.Float64Type,
}

type hostingHealthCheckModel struct {
	Path           types.String `tfsdk:"path"`
	TimeoutSeconds types.Int64  `tfsdk:"timeout_seconds"`
}

var hostingHealthCheckAttrTypes = map[string]attr.Type{
	"path":            types.StringType,
	"timeout_seconds": types.Int64Type,
}

var (
	hostingServiceShapes   = []string{"request", "always-on", "worker", "cron", "static"}
	hostingScalingPolicies = []string{"fluid", "persistent"}
)

// HOSTING_SCALING_BOUNDS in client-core's hosting/limits.ts, which
// validateHostingScaling holds every plan to.
const (
	hostingMaxInstances   = 100
	hostingMinConcurrency = 1
	hostingMaxConcurrency = 1000
	hostingMinMemoryMb    = 128
	hostingMaxMemoryMb    = 32768
	hostingMinCpus        = 0.125
	hostingMaxCpus        = 16
)

var (
	// hostingRelativePathPattern is a directory in the repository as the
	// server stores it: `.`, or a relative path that does not start with `/`,
	// `./` or a dot (the server strips a leading `./`, so writing one would
	// read back different), without whitespace.
	hostingRelativePathPattern = regexp.MustCompile(`^(\.|[^./\s]\S*)$`)
	// hostingCronPattern is five fields separated by single spaces; the server
	// collapses runs of whitespace, so anything else would read back changed.
	hostingCronPattern = regexp.MustCompile(`^\S+( \S+){4}$`)
	// hostingHealthPathPattern is an absolute path.
	hostingHealthPathPattern = regexp.MustCompile(`^/\S*$`)
)

func (r *hostingServiceResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_service"
}

func (r *hostingServiceResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	relativePath := func(what string) []validatorString {
		return []validatorString{
			stringvalidator.LengthBetween(1, 500),
			stringvalidator.RegexMatches(hostingRelativePathPattern,
				what+" must be `.` or a relative path inside the repository, without a leading `./` or `/`"),
		}
	}
	command := func(what string) []validatorString {
		return []validatorString{stringvalidator.LengthBetween(1, 2000), trimmedValidator(what)}
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "A service of an Infrawrench Hosting project: one thing that builds and runs, an " +
			"HTTP app, a background worker, a cron job or a static site.\n\n" +
			"Every change takes effect on the project's next deploy; a scaling policy change needs no " +
			"rebuild. Routes send traffic to a service by its `id` (`infrawrench_hosting_routes`), and " +
			"removing a service is refused while a route still points at it, which Terraform's ordering " +
			"handles when both are in the same configuration.",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned service id. Import with `<project_id>/<service_id>`."),
			"project_id": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "The `infrawrench_hosting_project` this service belongs to. Changing it replaces the service.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"name": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "Unique within the project: lowercase letters, digits and single dashes, " +
					"1–40 characters. It names the service in logs, metrics and its deployments.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, hostingSlugMaxLength),
					stringvalidator.RegexMatches(hostingSlugPattern,
						"must be lowercase letters, digits and single dashes, starting and ending with a letter or digit"),
				},
			},
			"shape": schema.StringAttribute{
				Optional: true,
				Computed: true,
				Default:  stringdefault.StaticString("request"),
				MarkdownDescription: "What the service is. `request` (the default) serves HTTP and scales on " +
					"requests; `always-on` serves HTTP and never scales to zero; `worker` is a background " +
					"process with no route; `cron` runs on `schedule`; `static` is built assets only, served " +
					"from the edge.",
				Validators: []validatorString{oneOfValidator(hostingServiceShapes...)},
			},
			"schedule": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "For `shape = \"cron\"`, which needs one: a five-field cron expression in " +
					"UTC, such as `0 3 * * *`, fields separated by single spaces.",
				Validators: []validatorString{
					stringvalidator.RegexMatches(hostingCronPattern,
						"must be a five-field cron expression with fields separated by single spaces"),
				},
			},
			"port": schema.Int64Attribute{
				Optional: true,
				MarkdownDescription: "The port the app listens on, 1–65535. Omit it to let the runtime pass " +
					"`PORT` and expect the app to listen there.",
				Validators: []validatorInt64{between(1, 65535)},
			},
			"build": schema.SingleNestedAttribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "How the service builds. Omitted, it builds the repository root with what " +
					"the build detects there.",
				PlanModifiers: useStateForUnknownObject(),
				Attributes: map[string]schema.Attribute{
					"path": schema.StringAttribute{
						Optional: true,
						Computed: true,
						Default:  stringdefault.StaticString("."),
						MarkdownDescription: "The directory to build, relative to the repository root and " +
							"without a leading `./`, up to 500 characters. Defaults to `.`.",
						Validators: relativePath("path"),
					},
					"command": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "The build command, up to 2000 characters. Omit it to use what the build detects.",
						Validators:          command("command"),
					},
					"output_dir": schema.StringAttribute{
						Optional: true,
						MarkdownDescription: "Where the build writes its output, relative to the repository " +
							"root, up to 500 characters. What a `static` service serves.",
						Validators: relativePath("output_dir"),
					},
					"dockerfile": schema.StringAttribute{
						Optional: true,
						MarkdownDescription: "A Dockerfile to build from, relative to the repository root, up " +
							"to 500 characters. Its image runs on a VM.",
						Validators: relativePath("dockerfile"),
					},
					"start": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "The command that starts the app, up to 2000 characters.",
						Validators:          command("start"),
					},
				},
			},
			"health_check": schema.SingleNestedAttribute{
				Optional: true,
				MarkdownDescription: "A path a new release must answer before it takes traffic. Omit it to " +
					"start serving as soon as the app listens.",
				Attributes: map[string]schema.Attribute{
					"path": schema.StringAttribute{
						Required:            true,
						MarkdownDescription: "An absolute path, such as `/healthz`, up to 500 characters.",
						Validators: []validatorString{
							stringvalidator.LengthBetween(1, 500),
							stringvalidator.RegexMatches(hostingHealthPathPattern, "must start with /"),
						},
					},
					"timeout_seconds": schema.Int64Attribute{
						Required:            true,
						MarkdownDescription: "How long to wait for it, 1–600 seconds.",
						Validators:          []validatorInt64{between(1, 600)},
					},
				},
			},
			"scaling": schema.SingleNestedAttribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "How the service scales. Omitted, a new service gets its shape's default " +
					"(fluid from zero for `request` and `cron`, persistent for `always-on` and `worker`) and " +
					"an existing one keeps what it has. Switching policy needs no rebuild.",
				PlanModifiers: useStateForUnknownObject(),
				Attributes: map[string]schema.Attribute{
					"policy": schema.StringAttribute{
						Required: true,
						MarkdownDescription: "`fluid`: starts from zero, scales on concurrency, snapshots when " +
							"idle and bills active CPU and memory; `min_instances` must be 0. `persistent`: " +
							"always at least `min_instances` (1 or more) running, billed on reserved size; " +
							"needs a paid plan.",
						Validators: []validatorString{oneOfValidator(hostingScalingPolicies...)},
					},
					"min_instances": schema.Int64Attribute{
						Required:            true,
						MarkdownDescription: "The fewest instances, 0–100. 0 for `fluid`, 1 or more for `persistent`.",
						Validators:          []validatorInt64{between(0, hostingMaxInstances)},
					},
					"max_instances": schema.Int64Attribute{
						Required:            true,
						MarkdownDescription: "The most instances, 0–100, and at least `min_instances`.",
						Validators:          []validatorInt64{between(0, hostingMaxInstances)},
					},
					"target_concurrency": schema.Int64Attribute{
						Optional:            true,
						Computed:            true,
						Default:             int64default.StaticInt64(50),
						MarkdownDescription: "Requests one instance takes at once before another starts, 1–1000. Defaults to 50.",
						Validators:          []validatorInt64{between(hostingMinConcurrency, hostingMaxConcurrency)},
					},
					"memory_mb": schema.Int64Attribute{
						Optional: true,
						Computed: true,
						Default:  int64default.StaticInt64(512),
						MarkdownDescription: "Memory per instance in MiB, 128–32768. Defaults to 512. A deploy " +
							"target in your account may offer only some sizes; the placements data source " +
							"lists them as `memory_options_mb`.",
						Validators: []validatorInt64{between(hostingMinMemoryMb, hostingMaxMemoryMb)},
					},
					"cpus": schema.Float64Attribute{
						Optional:            true,
						Computed:            true,
						Default:             float64default.StaticFloat64(0.5),
						MarkdownDescription: "vCPUs per instance, 0.125–16. Defaults to 0.5.",
						Validators:          []validatorFloat64{betweenFloat(hostingMinCpus, hostingMaxCpus)},
					},
				},
			},
			"placement": schema.SingleNestedAttribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "Where the service runs when a route does not say otherwise. Omitted, a " +
					"new service runs on Infrawrench (`kind = \"infrawrench\"`) and an existing one keeps " +
					"its placement.",
				PlanModifiers: useStateForUnknownObject(),
				Attributes:    hostingPlacementAttributes(),
			},
			"location": schema.SingleNestedAttribute{
				Optional: true,
				MarkdownDescription: "Overrides the environment's location for this service alone, for a " +
					"service that must sit near something of its own. Omit it to follow the environment.",
				Attributes: hostingLocationAttributes(),
			},
		},
	}
}

// ValidateConfig holds the two rules that span attributes: a cron service needs
// a schedule, and a scaling block's minimum fits its policy and its maximum.
func (r *hostingServiceResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var config hostingServiceResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if config.Shape.ValueString() == "cron" && config.Schedule.IsNull() {
		resp.Diagnostics.AddAttributeError(path.Root("schedule"), "Missing schedule",
			"A service with shape = \"cron\" needs a schedule.")
	}
	if config.Scaling.IsNull() || config.Scaling.IsUnknown() {
		return
	}
	var scaling hostingScalingModel
	resp.Diagnostics.Append(config.Scaling.As(ctx, &scaling, objectAsOptions)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if scaling.Policy.IsUnknown() || scaling.MinInstances.IsUnknown() || scaling.MaxInstances.IsUnknown() {
		return
	}
	minimum, maximum := scaling.MinInstances.ValueInt64(), scaling.MaxInstances.ValueInt64()
	switch {
	case maximum < minimum:
		resp.Diagnostics.AddAttributeError(path.Root("scaling").AtName("max_instances"), "Invalid scaling",
			"max_instances is below min_instances.")
	case scaling.Policy.ValueString() == "fluid" && minimum != 0:
		resp.Diagnostics.AddAttributeError(path.Root("scaling").AtName("min_instances"), "Invalid scaling",
			"Fluid scaling starts from zero: set min_instances = 0, or use policy = \"persistent\" to keep instances running.")
	case scaling.Policy.ValueString() == "persistent" && minimum < 1:
		resp.Diagnostics.AddAttributeError(path.Root("scaling").AtName("min_instances"), "Invalid scaling",
			"Persistent scaling keeps at least one instance running: set min_instances to 1 or more.")
	}
}

func (r *hostingServiceResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingServiceResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingServiceResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input, diags := hostingServiceInputFrom(ctx, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	created, err := r.client.CreateHostingService(ctx, plan.ProjectID.ValueString(), input)
	if err != nil {
		resp.Diagnostics.AddError("Unable to create hosting service", err.Error())
		return
	}

	state, diags := hostingServiceStateFrom(created)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *hostingServiceResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingServiceResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetHostingService(ctx, state.ProjectID.ValueString(), state.ID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting service", err.Error())
		return
	}

	refreshed, diags := hostingServiceStateFrom(remote)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *hostingServiceResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state hostingServiceResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input, diags := hostingServiceInputFrom(ctx, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	updated, err := r.client.UpdateHostingService(ctx, state.ProjectID.ValueString(), state.ID.ValueString(), input)
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			hostingNotFoundWarning(&resp.Diagnostics, "service")
			return
		}
		resp.Diagnostics.AddError("Unable to update hosting service", err.Error())
		return
	}

	next, diags := hostingServiceStateFrom(updated)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *hostingServiceResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingServiceResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if err := r.client.DeleteHostingService(ctx, state.ProjectID.ValueString(), state.ID.ValueString()); err != nil {
		if iw.IsNotFound(err) {
			return
		}
		resp.Diagnostics.AddError("Unable to delete hosting service", err.Error())
	}
}

func (r *hostingServiceResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	hostingImportID(ctx, req, resp, "id", "<project_id>/<service_id>")
}

/* -------------------------------- mapping --------------------------------- */

func hostingServiceInputFrom(ctx context.Context, model hostingServiceResourceModel) (iw.HostingServiceInput, diag.Diagnostics) {
	var diags diag.Diagnostics
	input := iw.HostingServiceInput{
		Name:     stringPtr(model.Name),
		Shape:    stringPtr(model.Shape),
		Port:     int64Ptr(model.Port),
		Schedule: stringPtr(model.Schedule),
	}

	if !model.Build.IsNull() && !model.Build.IsUnknown() {
		var build hostingBuildModel
		diags.Append(model.Build.As(ctx, &build, objectAsOptions)...)
		input.Build = &iw.HostingBuildConfig{
			Path:       build.Path.ValueString(),
			Command:    stringPtr(build.Command),
			OutputDir:  stringPtr(build.OutputDir),
			Dockerfile: stringPtr(build.Dockerfile),
			Start:      stringPtr(build.Start),
		}
		if input.Build.Path == "" {
			input.Build.Path = "."
		}
	}

	if !model.Scaling.IsNull() && !model.Scaling.IsUnknown() {
		var scaling hostingScalingModel
		diags.Append(model.Scaling.As(ctx, &scaling, objectAsOptions)...)
		input.Scaling = &iw.HostingScaling{
			Policy:            scaling.Policy.ValueString(),
			MinInstances:      scaling.MinInstances.ValueInt64(),
			MaxInstances:      scaling.MaxInstances.ValueInt64(),
			TargetConcurrency: scaling.TargetConcurrency.ValueInt64(),
			MemoryMb:          scaling.MemoryMb.ValueInt64(),
			Cpus:              scaling.Cpus.ValueFloat64(),
		}
	}

	if !model.HealthCheck.IsNull() && !model.HealthCheck.IsUnknown() {
		var check hostingHealthCheckModel
		diags.Append(model.HealthCheck.As(ctx, &check, objectAsOptions)...)
		input.HealthCheck = &iw.HostingHealthCheck{
			Path:           check.Path.ValueString(),
			TimeoutSeconds: check.TimeoutSeconds.ValueInt64(),
		}
	}

	placement, d := hostingPlacementFrom(ctx, model.Placement)
	diags.Append(d...)
	input.Placement = placement

	location, d := hostingLocationFrom(ctx, model.Location)
	diags.Append(d...)
	input.Location = location

	return input, diags
}

func hostingServiceStateFrom(remote *iw.HostingService) (hostingServiceResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics
	model := hostingServiceResourceModel{
		ID:        types.StringValue(remote.ID),
		ProjectID: types.StringValue(remote.ProjectID),
		Name:      types.StringValue(remote.Name),
		Shape:     types.StringValue(remote.Shape),
		Port:      int64Value(remote.Port),
		Schedule:  stringValue(remote.Schedule),
	}

	build, d := types.ObjectValue(hostingBuildAttrTypes, map[string]attr.Value{
		"path":       types.StringValue(remote.Build.Path),
		"command":    stringValue(remote.Build.Command),
		"output_dir": stringValue(remote.Build.OutputDir),
		"dockerfile": stringValue(remote.Build.Dockerfile),
		"start":      stringValue(remote.Build.Start),
	})
	diags.Append(d...)
	model.Build = build

	scaling, d := types.ObjectValue(hostingScalingAttrTypes, map[string]attr.Value{
		"policy":             types.StringValue(remote.Scaling.Policy),
		"min_instances":      types.Int64Value(remote.Scaling.MinInstances),
		"max_instances":      types.Int64Value(remote.Scaling.MaxInstances),
		"target_concurrency": types.Int64Value(remote.Scaling.TargetConcurrency),
		"memory_mb":          types.Int64Value(remote.Scaling.MemoryMb),
		"cpus":               types.Float64Value(remote.Scaling.Cpus),
	})
	diags.Append(d...)
	model.Scaling = scaling

	if remote.HealthCheck == nil {
		model.HealthCheck = types.ObjectNull(hostingHealthCheckAttrTypes)
	} else {
		check, d := types.ObjectValue(hostingHealthCheckAttrTypes, map[string]attr.Value{
			"path":            types.StringValue(remote.HealthCheck.Path),
			"timeout_seconds": types.Int64Value(remote.HealthCheck.TimeoutSeconds),
		})
		diags.Append(d...)
		model.HealthCheck = check
	}

	placement, d := hostingPlacementTo(&remote.Placement)
	diags.Append(d...)
	model.Placement = placement

	location, d := hostingLocationTo(remote.Location)
	diags.Append(d...)
	model.Location = location

	return model, diags
}

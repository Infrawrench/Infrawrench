package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ datasource.DataSource                   = (*hostingProjectDataSource)(nil)
	_ datasource.DataSourceWithConfigure      = (*hostingProjectDataSource)(nil)
	_ datasource.DataSourceWithValidateConfig = (*hostingProjectDataSource)(nil)
)

// NewHostingProjectDataSource constructs the infrawrench_hosting_project data source.
func NewHostingProjectDataSource() datasource.DataSource { return &hostingProjectDataSource{} }

type hostingProjectDataSource struct{ client *iw.Client }

type hostingProjectDataSourceModel struct {
	ID                      types.String `tfsdk:"id"`
	Slug                    types.String `tfsdk:"slug"`
	Name                    types.String `tfsdk:"name"`
	Repository              types.String `tfsdk:"repository"`
	ProductionBranch        types.String `tfsdk:"production_branch"`
	ProductionEnvironmentID types.String `tfsdk:"production_environment_id"`
	ProductionURL           types.String `tfsdk:"production_url"`
	Environments            types.List   `tfsdk:"environments"`
	Services                types.List   `tfsdk:"services"`
	Domains                 types.List   `tfsdk:"domains"`
}

type hostingProjectEnvironmentItem struct {
	ID               types.String `tfsdk:"id"`
	Name             types.String `tfsdk:"name"`
	Kind             types.String `tfsdk:"kind"`
	Branch           types.String `tfsdk:"branch"`
	URL              types.String `tfsdk:"url"`
	SkewWindowHours  types.Int64  `tfsdk:"skew_window_hours"`
	CurrentReleaseID types.String `tfsdk:"current_release_id"`
	Location         types.Object `tfsdk:"location"`
}

var hostingProjectEnvironmentItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"id":                 types.StringType,
	"name":               types.StringType,
	"kind":               types.StringType,
	"branch":             types.StringType,
	"url":                types.StringType,
	"skew_window_hours":  types.Int64Type,
	"current_release_id": types.StringType,
	"location":           hostingLocationObjectType,
}}

type hostingProjectServiceItem struct {
	ID    types.String `tfsdk:"id"`
	Name  types.String `tfsdk:"name"`
	Shape types.String `tfsdk:"shape"`
}

var hostingProjectServiceItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"id":    types.StringType,
	"name":  types.StringType,
	"shape": types.StringType,
}}

type hostingProjectDomainItem struct {
	ID            types.String `tfsdk:"id"`
	EnvironmentID types.String `tfsdk:"environment_id"`
	Hostname      types.String `tfsdk:"hostname"`
	Kind          types.String `tfsdk:"kind"`
	Status        types.String `tfsdk:"status"`
}

var hostingProjectDomainItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"id":             types.StringType,
	"environment_id": types.StringType,
	"hostname":       types.StringType,
	"kind":           types.StringType,
	"status":         types.StringType,
}}

func (d *hostingProjectDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_project"
}

func (d *hostingProjectDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	computedString := func(description string) schema.StringAttribute {
		return schema.StringAttribute{Computed: true, MarkdownDescription: description}
	}
	locationAttributes := map[string]schema.Attribute{
		"metro":        computedString("The metro id, or null for an area."),
		"area":         computedString("The area id, or null for a metro."),
		"jurisdiction": computedString("The jurisdiction, or null for none."),
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "One Infrawrench Hosting project, looked up by `id` or `slug`, including projects " +
			"created in the app or from `app.yml` rather than by `infrawrench_hosting_project`.\n\n" +
			"Use it to reach a project managed elsewhere: its production environment's id for routes, " +
			"domains and variables, its preview environments, and its services' ids for route targets.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				MarkdownDescription: "The project id. Set exactly one of `id` and `slug`.",
			},
			"slug": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				MarkdownDescription: "The project's slug, its production address's first label. Set exactly one of `id` and `slug`.",
			},
			"name":                      computedString("Display name."),
			"repository":                computedString("The forge repository, `owner/name`, or null."),
			"production_branch":         computedString("The branch production follows."),
			"production_environment_id": computedString("The production environment's id."),
			"production_url":            computedString("Production's platform address."),
			"environments": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "Every environment, production first, then previews by name.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id":     computedString("Environment id."),
						"name":   computedString("Name."),
						"kind":   computedString("`production` or `preview`."),
						"branch": computedString("The branch whose pushes deploy it, or null."),
						"url":    computedString("Its platform address."),
						"skew_window_hours": schema.Int64Attribute{
							Computed:            true,
							MarkdownDescription: "How long an older release stays reachable after a deploy.",
						},
						"current_release_id": computedString("The release it serves, or null."),
						"location": schema.SingleNestedAttribute{
							Computed:            true,
							MarkdownDescription: "Where it runs.",
							Attributes:          locationAttributes,
						},
					},
				},
			},
			"services": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "Every service, by name.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id":    computedString("Service id, what a route target's `service_id` takes."),
						"name":  computedString("Name."),
						"shape": computedString("`request`, `always-on`, `worker`, `cron` or `static`."),
					},
				},
			},
			"domains": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "Every hostname of every environment: the platform ones and custom ones.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id":             computedString("Domain id."),
						"environment_id": computedString("The environment it serves."),
						"hostname":       computedString("The hostname, what a route's `host` matches."),
						"kind":           computedString("`platform` or `custom`."),
						"status":         computedString("`pending`, `active` or `failed`."),
					},
				},
			},
		},
	}
}

func (d *hostingProjectDataSource) ValidateConfig(ctx context.Context, req datasource.ValidateConfigRequest, resp *datasource.ValidateConfigResponse) {
	var cfg hostingProjectDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() || cfg.ID.IsUnknown() || cfg.Slug.IsUnknown() {
		return
	}
	if cfg.ID.IsNull() == cfg.Slug.IsNull() {
		resp.Diagnostics.AddAttributeError(path.Root("id"), "Exactly one lookup key",
			"Set exactly one of `id` and `slug`.")
	}
}

func (d *hostingProjectDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = clientFromDataSourceConfigure(req, resp)
}

func (d *hostingProjectDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var cfg hostingProjectDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}

	projectID := cfg.ID.ValueString()
	if cfg.ID.IsNull() {
		// The detail route takes an id only; a slug is resolved from the list.
		projects, err := d.client.ListHostingProjects(ctx)
		if err != nil {
			resp.Diagnostics.AddError("Unable to list hosting projects", err.Error())
			return
		}
		for _, summary := range projects {
			if summary.Project.Slug == cfg.Slug.ValueString() {
				projectID = summary.Project.ID
				break
			}
		}
		if projectID == "" {
			resp.Diagnostics.AddError("Hosting project not found", "No project has the slug "+cfg.Slug.ValueString()+".")
			return
		}
	}

	detail, err := d.client.GetHostingProject(ctx, projectID)
	if err != nil {
		if iw.IsNotFound(err) {
			resp.Diagnostics.AddError("Hosting project not found", "No project has the id "+projectID+".")
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting project", err.Error())
		return
	}

	project := detail.Project
	state := hostingProjectDataSourceModel{
		ID:                      types.StringValue(project.ID),
		Slug:                    types.StringValue(project.Slug),
		Name:                    types.StringValue(project.Name),
		Repository:              stringValue(project.Repository),
		ProductionBranch:        types.StringValue(project.ProductionBranch),
		ProductionEnvironmentID: types.StringNull(),
		ProductionURL:           types.StringNull(),
	}
	if production := detail.Production(); production != nil {
		state.ProductionEnvironmentID = types.StringValue(production.ID)
		state.ProductionURL = types.StringValue(production.URL)
	}

	environments := make([]hostingProjectEnvironmentItem, 0, len(detail.Environments))
	for i := range detail.Environments {
		env := detail.Environments[i]
		location, diags := hostingLocationTo(&env.Location)
		resp.Diagnostics.Append(diags...)
		environments = append(environments, hostingProjectEnvironmentItem{
			ID:               types.StringValue(env.ID),
			Name:             types.StringValue(env.Name),
			Kind:             types.StringValue(env.Kind),
			Branch:           stringValue(env.Branch),
			URL:              types.StringValue(env.URL),
			SkewWindowHours:  types.Int64Value(env.SkewWindowHours),
			CurrentReleaseID: stringValue(env.CurrentReleaseID),
			Location:         location,
		})
	}
	services := make([]hostingProjectServiceItem, 0, len(detail.Services))
	for _, svc := range detail.Services {
		services = append(services, hostingProjectServiceItem{
			ID:    types.StringValue(svc.ID),
			Name:  types.StringValue(svc.Name),
			Shape: types.StringValue(svc.Shape),
		})
	}
	domains := make([]hostingProjectDomainItem, 0, len(detail.Domains))
	for _, domain := range detail.Domains {
		domains = append(domains, hostingProjectDomainItem{
			ID:            types.StringValue(domain.ID),
			EnvironmentID: types.StringValue(domain.EnvironmentID),
			Hostname:      types.StringValue(domain.Hostname),
			Kind:          types.StringValue(domain.Kind),
			Status:        types.StringValue(domain.Status),
		})
	}

	environmentList, diags := types.ListValueFrom(ctx, hostingProjectEnvironmentItemType, environments)
	resp.Diagnostics.Append(diags...)
	serviceList, diags := types.ListValueFrom(ctx, hostingProjectServiceItemType, services)
	resp.Diagnostics.Append(diags...)
	domainList, diags := types.ListValueFrom(ctx, hostingProjectDomainItemType, domains)
	resp.Diagnostics.Append(diags...)
	state.Environments, state.Services, state.Domains = environmentList, serviceList, domainList
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

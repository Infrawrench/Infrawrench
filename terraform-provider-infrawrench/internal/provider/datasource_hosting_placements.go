package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ datasource.DataSource              = (*hostingPlacementsDataSource)(nil)
	_ datasource.DataSourceWithConfigure = (*hostingPlacementsDataSource)(nil)
)

// NewHostingPlacementsDataSource constructs the infrawrench_hosting_placements data source.
func NewHostingPlacementsDataSource() datasource.DataSource { return &hostingPlacementsDataSource{} }

type hostingPlacementsDataSource struct{ client *iw.Client }

type hostingPlacementsDataSourceModel struct {
	ID         types.String `tfsdk:"id"`
	Location   types.String `tfsdk:"location"`
	PluginID   types.String `tfsdk:"plugin_id"`
	Placements types.List   `tfsdk:"placements"`
}

type hostingPlacementItem struct {
	Key             types.String `tfsdk:"key"`
	Label           types.String `tfsdk:"label"`
	Placement       types.Object `tfsdk:"placement"`
	PluginID        types.String `tfsdk:"plugin_id"`
	AccountName     types.String `tfsdk:"account_name"`
	TargetLabel     types.String `tfsdk:"target_label"`
	Accepts         types.List   `tfsdk:"accepts"`
	Limits          types.Object `tfsdk:"limits"`
	Regions         types.List   `tfsdk:"regions"`
	MemoryOptionsMb types.List   `tfsdk:"memory_options_mb"`
}

var hostingRegionAttrTypes = map[string]attr.Type{
	"id":          types.StringType,
	"label":       types.StringType,
	"country":     types.StringType,
	"lat":         types.Float64Type,
	"lon":         types.Float64Type,
	"distance_km": types.Float64Type,
}

var hostingRegionObjectType = types.ObjectType{AttrTypes: hostingRegionAttrTypes}

var hostingPlacementItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"key":               types.StringType,
	"label":             types.StringType,
	"placement":         hostingPlacementObjectType,
	"plugin_id":         types.StringType,
	"account_name":      types.StringType,
	"target_label":      types.StringType,
	"accepts":           types.ListType{ElemType: types.StringType},
	"limits":            types.ObjectType{AttrTypes: hostingLimitsAttrTypes},
	"regions":           types.ListType{ElemType: hostingRegionObjectType},
	"memory_options_mb": types.ListType{ElemType: types.Int64Type},
}}

func (d *hostingPlacementsDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_placements"
}

func (d *hostingPlacementsDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	computedString := func(description string) schema.StringAttribute {
		return schema.StringAttribute{Computed: true, MarkdownDescription: description}
	}
	computedFloat := func(description string) schema.Float64Attribute {
		return schema.Float64Attribute{Computed: true, MarkdownDescription: description}
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "Everywhere an Infrawrench Hosting service can run: Infrawrench's own compute, " +
			"and every deploy target of every connected account whose plugin declares one (AWS Lambda, " +
			"for example), each with its limits, its regions and the memory sizes it offers.\n\n" +
			"This is the picker for a `placement` on `infrawrench_hosting_service` and on a route " +
			"target: each entry's `placement` object is exactly what those take.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "The organization id. A plural data source has no identity of its own; " +
					"this is the conventional placeholder.",
			},
			"location": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "A metro or area id (`infrawrench_hosting_locations`) to measure each " +
					"region's `distance_km` from. Omit it and every distance is null.",
			},
			"plugin_id": schema.StringAttribute{
				Optional: true,
				MarkdownDescription: "Keep only the placements of this plugin's accounts, such as `aws`. " +
					"Filtered client-side.",
			},
			"placements": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "The placements, Infrawrench first.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"key":   computedString("A stable key for the placement, as logs, metrics and route costs name it."),
						"label": computedString("`Infrawrench`, or the account's name and the target's label."),
						"placement": schema.SingleNestedAttribute{
							Computed: true,
							MarkdownDescription: "The placement as a service's or a route target's `placement` " +
								"takes it. `region` is always null here; set it from `regions`.",
							Attributes: map[string]schema.Attribute{
								"kind":       computedString("`infrawrench` or `account`."),
								"account_id": computedString("The connected account's id, for `account`."),
								"plugin_id":  computedString("The account's plugin id, for `account`."),
								"target":     computedString("The deploy target's id, for `account`."),
								"region":     computedString("Always null; regions are listed in `regions`."),
							},
						},
						"plugin_id":    computedString("The account's plugin id, or null for Infrawrench."),
						"account_name": computedString("The account's name, or null for Infrawrench."),
						"target_label": computedString("The deploy target's label, or null for Infrawrench."),
						"accepts": schema.ListAttribute{
							Computed:            true,
							ElementType:         types.StringType,
							MarkdownDescription: "What it runs: build outputs such as `workers`, `vm`, `static` or an image.",
						},
						"limits": schema.SingleNestedAttribute{
							Computed:            true,
							MarkdownDescription: "What a request may need of it; routes are checked against these.",
							Attributes: map[string]schema.Attribute{
								"websockets": schema.BoolAttribute{Computed: true, MarkdownDescription: "Holds WebSockets."},
								"streaming":  schema.BoolAttribute{Computed: true, MarkdownDescription: "Streams responses."},
								"max_request_body_bytes": schema.Int64Attribute{
									Computed:            true,
									MarkdownDescription: "The largest request body, or null for no limit.",
								},
								"max_duration_seconds": schema.Int64Attribute{
									Computed:            true,
									MarkdownDescription: "The longest a request may run, or null for no limit.",
								},
							},
						},
						"regions": schema.ListNestedAttribute{
							Computed:            true,
							MarkdownDescription: "Where it can run, nearest first when `location` is set.",
							NestedObject: schema.NestedAttributeObject{
								Attributes: map[string]schema.Attribute{
									"id":          computedString("The region id, what `placement.region` takes."),
									"label":       computedString("Its name."),
									"country":     computedString("ISO country code, when known."),
									"lat":         computedFloat("Latitude, when known."),
									"lon":         computedFloat("Longitude, when known."),
									"distance_km": computedFloat("Distance from `location`, or null."),
								},
							},
						},
						"memory_options_mb": schema.ListAttribute{
							Computed:    true,
							ElementType: types.Int64Type,
							MarkdownDescription: "The memory sizes it offers, in MiB, for a service's " +
								"`scaling.memory_mb`; empty when any size in range is fine.",
						},
					},
				},
			},
		},
	}
}

func (d *hostingPlacementsDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = clientFromDataSourceConfigure(req, resp)
}

func (d *hostingPlacementsDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var cfg hostingPlacementsDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}

	options, err := d.client.ListHostingPlacements(ctx, cfg.Location.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Unable to list hosting placements", err.Error())
		return
	}

	wantPlugin := cfg.PluginID.ValueString()
	items := make([]hostingPlacementItem, 0, len(options))
	for i := range options {
		option := options[i]
		if wantPlugin != "" && (option.PluginID == nil || *option.PluginID != wantPlugin) {
			continue
		}
		placement, diags := hostingPlacementTo(&option.Placement)
		resp.Diagnostics.Append(diags...)
		limits, diags := hostingLimitsTo(&option.Limits)
		resp.Diagnostics.Append(diags...)
		accepts, diags := stringList(ctx, option.Accepts)
		resp.Diagnostics.Append(diags...)
		memory, diags := int64List(ctx, option.MemoryOptionsMb)
		resp.Diagnostics.Append(diags...)

		regions := make([]attr.Value, 0, len(option.Regions))
		for _, region := range option.Regions {
			value, diags := types.ObjectValue(hostingRegionAttrTypes, map[string]attr.Value{
				"id":          types.StringValue(region.ID),
				"label":       types.StringValue(region.Label),
				"country":     stringValue(region.Country),
				"lat":         float64Value(region.Lat),
				"lon":         float64Value(region.Lon),
				"distance_km": float64Value(region.DistanceKm),
			})
			resp.Diagnostics.Append(diags...)
			regions = append(regions, value)
		}
		regionList, diags := types.ListValue(hostingRegionObjectType, regions)
		resp.Diagnostics.Append(diags...)

		items = append(items, hostingPlacementItem{
			Key:             types.StringValue(option.Key),
			Label:           types.StringValue(option.Label),
			Placement:       placement,
			PluginID:        stringValue(option.PluginID),
			AccountName:     stringValue(option.AccountName),
			TargetLabel:     stringValue(option.TargetLabel),
			Accepts:         accepts,
			Limits:          limits,
			Regions:         regionList,
			MemoryOptionsMb: memory,
		})
	}

	list, diags := types.ListValueFrom(ctx, hostingPlacementItemType, items)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	cfg.ID = types.StringValue(d.client.OrgID())
	cfg.Placements = list
	resp.Diagnostics.Append(resp.State.Set(ctx, &cfg)...)
}

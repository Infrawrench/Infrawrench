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
	_ datasource.DataSource              = (*hostingLocationsDataSource)(nil)
	_ datasource.DataSourceWithConfigure = (*hostingLocationsDataSource)(nil)
)

// NewHostingLocationsDataSource constructs the infrawrench_hosting_locations data source.
func NewHostingLocationsDataSource() datasource.DataSource { return &hostingLocationsDataSource{} }

type hostingLocationsDataSource struct{ client *iw.Client }

type hostingLocationsDataSourceModel struct {
	ID            types.String `tfsdk:"id"`
	Metros        types.List   `tfsdk:"metros"`
	Areas         types.List   `tfsdk:"areas"`
	Jurisdictions types.List   `tfsdk:"jurisdictions"`
}

type hostingMetroItem struct {
	ID      types.String  `tfsdk:"id"`
	Name    types.String  `tfsdk:"name"`
	Country types.String  `tfsdk:"country"`
	Lat     types.Float64 `tfsdk:"lat"`
	Lon     types.Float64 `tfsdk:"lon"`
}

var hostingMetroItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"id":      types.StringType,
	"name":    types.StringType,
	"country": types.StringType,
	"lat":     types.Float64Type,
	"lon":     types.Float64Type,
}}

type hostingAreaItem struct {
	ID                    types.String `tfsdk:"id"`
	Name                  types.String `tfsdk:"name"`
	Metros                types.List   `tfsdk:"metros"`
	DefaultAnchor         types.String `tfsdk:"default_anchor"`
	SuggestedJurisdiction types.String `tfsdk:"suggested_jurisdiction"`
}

var hostingAreaItemType = types.ObjectType{AttrTypes: map[string]attr.Type{
	"id":                     types.StringType,
	"name":                   types.StringType,
	"metros":                 types.ListType{ElemType: types.StringType},
	"default_anchor":         types.StringType,
	"suggested_jurisdiction": types.StringType,
}}

func (d *hostingLocationsDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_locations"
}

func (d *hostingLocationsDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	computedString := func(description string) schema.StringAttribute {
		return schema.StringAttribute{Computed: true, MarkdownDescription: description}
	}
	computedFloat := func(description string) schema.Float64Attribute {
		return schema.Float64Attribute{Computed: true, MarkdownDescription: description}
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "The places an Infrawrench Hosting `location` can name: metros (a city), areas " +
			"(a set of metros, such as a continent) and jurisdictions (where data must stay).\n\n" +
			"This is the picker for the `location` of `infrawrench_hosting_project`, " +
			"`infrawrench_hosting_environment` and `infrawrench_hosting_service`.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "The organization id. A plural data source has no identity of its own; " +
					"this is the conventional placeholder.",
			},
			"metros": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "Every metro, what `location.metro` takes.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id":      computedString("Metro id."),
						"name":    computedString("Its name."),
						"country": computedString("ISO country code."),
						"lat":     computedFloat("Latitude."),
						"lon":     computedFloat("Longitude."),
					},
				},
			},
			"areas": schema.ListNestedAttribute{
				Computed:            true,
				MarkdownDescription: "Every area, what `location.area` takes.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id":   computedString("Area id."),
						"name": computedString("Its name."),
						"metros": schema.ListAttribute{
							Computed:            true,
							ElementType:         types.StringType,
							MarkdownDescription: "The metros it covers.",
						},
						"default_anchor":         computedString("The metro it is measured from by default."),
						"suggested_jurisdiction": computedString("The jurisdiction it suggests, or null."),
					},
				},
			},
			"jurisdictions": schema.ListAttribute{
				Computed:            true,
				ElementType:         types.StringType,
				MarkdownDescription: "Every jurisdiction, what `location.jurisdiction` takes.",
			},
		},
	}
}

func (d *hostingLocationsDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = clientFromDataSourceConfigure(req, resp)
}

func (d *hostingLocationsDataSource) Read(ctx context.Context, _ datasource.ReadRequest, resp *datasource.ReadResponse) {
	locations, err := d.client.GetHostingLocations(ctx)
	if err != nil {
		resp.Diagnostics.AddError("Unable to read hosting locations", err.Error())
		return
	}

	metros := make([]hostingMetroItem, 0, len(locations.Metros))
	for _, metro := range locations.Metros {
		metros = append(metros, hostingMetroItem{
			ID:      types.StringValue(metro.ID),
			Name:    types.StringValue(metro.Name),
			Country: types.StringValue(metro.Country),
			Lat:     types.Float64Value(metro.Lat),
			Lon:     types.Float64Value(metro.Lon),
		})
	}
	areas := make([]hostingAreaItem, 0, len(locations.Areas))
	for _, area := range locations.Areas {
		members, diags := stringList(ctx, area.Metros)
		resp.Diagnostics.Append(diags...)
		areas = append(areas, hostingAreaItem{
			ID:                    types.StringValue(area.ID),
			Name:                  types.StringValue(area.Name),
			Metros:                members,
			DefaultAnchor:         types.StringValue(area.DefaultAnchor),
			SuggestedJurisdiction: stringValue(area.SuggestedJurisdiction),
		})
	}

	metroList, diags := types.ListValueFrom(ctx, hostingMetroItemType, metros)
	resp.Diagnostics.Append(diags...)
	areaList, diags := types.ListValueFrom(ctx, hostingAreaItemType, areas)
	resp.Diagnostics.Append(diags...)
	jurisdictions, diags := stringList(ctx, locations.Jurisdictions)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}

	state := hostingLocationsDataSourceModel{
		ID:            types.StringValue(d.client.OrgID()),
		Metros:        metroList,
		Areas:         areaList,
		Jurisdictions: jurisdictions,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

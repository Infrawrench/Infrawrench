package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*hostingDomainResource)(nil)
	_ resource.ResourceWithConfigure   = (*hostingDomainResource)(nil)
	_ resource.ResourceWithImportState = (*hostingDomainResource)(nil)
)

// NewHostingDomainResource constructs the infrawrench_hosting_domain resource.
func NewHostingDomainResource() resource.Resource { return &hostingDomainResource{} }

type hostingDomainResource struct{ client *iw.Client }

type hostingDomainResourceModel struct {
	ID            types.String `tfsdk:"id"`
	ProjectID     types.String `tfsdk:"project_id"`
	EnvironmentID types.String `tfsdk:"environment_id"`
	Hostname      types.String `tfsdk:"hostname"`
	Status        types.String `tfsdk:"status"`
	DNSRecords    types.List   `tfsdk:"dns_records"`
}

var hostingDNSRecordAttrTypes = map[string]attr.Type{
	"type":  types.StringType,
	"name":  types.StringType,
	"value": types.StringType,
}

var hostingDNSRecordObjectType = types.ObjectType{AttrTypes: hostingDNSRecordAttrTypes}

// hostingCustomHostnamePattern is a full lowercase hostname with at least two
// labels and no trailing dot, the form the server stores. Wildcards are not
// supported.
var hostingCustomHostnamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`)

func (r *hostingDomainResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_hosting_domain"
}

func (r *hostingDomainResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A custom hostname for an Infrawrench Hosting environment, such as " +
			"`app.example.com`.\n\n" +
			"Adding one asks for its certificate and answers with the DNS records to create at your DNS " +
			"provider, in `dns_records`: a CNAME to the platform, and TXT records that prove ownership and " +
			"validate the certificate. Create them from this resource with your DNS provider's own " +
			"Terraform resource (see the example). The hostname serves once those resolve and `status` " +
			"reads `active`; Infrawrench checks every minute at first, then less often, and refreshing " +
			"this resource reads where that has got to.\n\n" +
			"Every attribute replaces the domain. Hostnames under the platform's own domains are refused, " +
			"and the plan limits custom domains per project (1 on the free plan, 50 on a paid one).",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned domain id. Import with `<project_id>/<domain_id>`."),
			"project_id": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "The `infrawrench_hosting_project`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"environment_id": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "The environment the hostname serves: the project's " +
					"`production_environment_id`, or an `infrawrench_hosting_environment`'s `id`.",
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"hostname": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "The full hostname, lowercase and without a trailing dot, up to 253 " +
					"characters. A route can match it with `host`.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 253),
					stringvalidator.RegexMatches(hostingCustomHostnamePattern,
						"must be a full lowercase hostname, like app.example.com, without a trailing dot"),
				},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"status": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "`pending` until the records resolve and the certificate is issued, then " +
					"`active`; `failed` if the certificate was not issued (check the records; the next check " +
					"retries).",
			},
			"dns_records": schema.ListNestedAttribute{
				Computed: true,
				MarkdownDescription: "The records to create at your DNS provider, in order. Empty for a moment " +
					"if the certificate request had not been made yet when the domain was added; the next " +
					"refresh reads them.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"type": schema.StringAttribute{
							Computed:            true,
							MarkdownDescription: "`CNAME` or `TXT`.",
						},
						"name": schema.StringAttribute{
							Computed:            true,
							MarkdownDescription: "The record's full name.",
						},
						"value": schema.StringAttribute{
							Computed:            true,
							MarkdownDescription: "The record's content.",
						},
					},
				},
			},
		},
	}
}

func (r *hostingDomainResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *hostingDomainResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan hostingDomainResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.AddHostingDomain(ctx, plan.ProjectID.ValueString(), plan.EnvironmentID.ValueString(),
		iw.HostingDomainCreate{Hostname: plan.Hostname.ValueString()})
	if err != nil {
		resp.Diagnostics.AddError("Unable to add hosting domain", err.Error())
		return
	}

	state, diags := hostingDomainStateFrom(plan.ProjectID.ValueString(), created)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *hostingDomainResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state hostingDomainResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetHostingDomain(ctx, state.ProjectID.ValueString(), state.ID.ValueString())
	if err == nil && remote.Kind != "custom" {
		resp.Diagnostics.AddError("Not a custom domain",
			"This is an environment's platform hostname, which goes with its environment. Only custom "+
				"domains are managed by infrawrench_hosting_domain.")
		return
	}
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read hosting domain", err.Error())
		return
	}

	refreshed, diags := hostingDomainStateFrom(state.ProjectID.ValueString(), remote)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

// Update has nothing to send: every configurable attribute replaces the domain.
// It only carries the plan into state.
func (r *hostingDomainResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan hostingDomainResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *hostingDomainResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state hostingDomainResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RemoveHostingDomain(ctx, state.ProjectID.ValueString(), state.EnvironmentID.ValueString(),
		state.ID.ValueString())
	if err != nil && !iw.IsNotFound(err) {
		resp.Diagnostics.AddError("Unable to remove hosting domain", err.Error())
	}
}

func (r *hostingDomainResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	hostingImportID(ctx, req, resp, "id", "<project_id>/<domain_id>")
}

/* -------------------------------- mapping --------------------------------- */

func hostingDomainStateFrom(projectID string, remote *iw.HostingDomain) (hostingDomainResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics
	records := make([]attr.Value, 0, len(remote.Verification))
	for _, record := range remote.Verification {
		value, d := types.ObjectValue(hostingDNSRecordAttrTypes, map[string]attr.Value{
			"type":  types.StringValue(record.Type),
			"name":  types.StringValue(record.Name),
			"value": types.StringValue(record.Value),
		})
		diags.Append(d...)
		records = append(records, value)
	}
	list, d := types.ListValue(hostingDNSRecordObjectType, records)
	diags.Append(d...)
	return hostingDomainResourceModel{
		ID:            types.StringValue(remote.ID),
		ProjectID:     types.StringValue(projectID),
		EnvironmentID: types.StringValue(remote.EnvironmentID),
		Hostname:      types.StringValue(remote.Hostname),
		Status:        types.StringValue(remote.Status),
		DNSRecords:    list,
	}, diags
}

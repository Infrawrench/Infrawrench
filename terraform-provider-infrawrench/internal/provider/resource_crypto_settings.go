package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*cryptoSettingsResource)(nil)
	_ resource.ResourceWithConfigure   = (*cryptoSettingsResource)(nil)
	_ resource.ResourceWithImportState = (*cryptoSettingsResource)(nil)
)

// NewCryptoSettingsResource constructs the infrawrench_crypto_settings
// resource.
func NewCryptoSettingsResource() resource.Resource { return &cryptoSettingsResource{} }

type cryptoSettingsResource struct{ client *iw.Client }

type cryptoSettingsResourceModel struct {
	ID                          types.String `tfsdk:"id"`
	ProbingEnabled              types.Bool   `tfsdk:"probing_enabled"`
	DefaultNewClassicalSeverity types.String `tfsdk:"default_new_classical_severity"`
}

// cryptoNewClassicalSeverities mirrors CRYPTO_NEW_CLASSICAL_SEVERITIES in
// client-core's crypto/api.ts.
var cryptoNewClassicalSeverities = []string{"note", "should-fix", "must-fix"}

func (r *cryptoSettingsResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_crypto_settings"
}

func (r *cryptoSettingsResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "The organization's quantum readiness settings: whether its TLS and SSH endpoints " +
			"are probed, and how severe newly introduced RSA or elliptic-curve cryptography is in a " +
			"review.\n\n" +
			"Probing is the one part of the cryptography inventory that opens connections: Infrawrench " +
			"completes a handshake with each listed endpoint, about once a day, to read what it " +
			"negotiates. Turning it off here stops scheduled probes and \"probe now\" alike, and the " +
			"inventory keeps what earlier probes saw. Which endpoints are probed is " +
			"`infrawrench_crypto_endpoint`.\n\n" +
			"An organization **singleton**, with no DELETE on the route: `terraform destroy` leaves the " +
			"stored settings alone.",
		Attributes: map[string]schema.Attribute{
			"id": singletonIDAttribute("Quantum readiness"),
			"probing_enabled": schema.BoolAttribute{
				Optional: true,
				Computed: true,
				Default:  booldefault.StaticBool(true),
				MarkdownDescription: "Whether endpoints are probed at all, on schedule or by hand. " +
					"Defaults to `true`, which is also what an organization that never saved these settings has.",
			},
			"default_new_classical_severity": schema.StringAttribute{
				Optional: true,
				Computed: true,
				Default:  stringdefault.StaticString("should-fix"),
				MarkdownDescription: "How severe quantum-vulnerable cryptography that a change introduces is " +
					"in a review, unless a repository says otherwise: one of `" +
					joinBackticked(cryptoNewClassicalSeverities) + "`. `must-fix` blocks the merge. " +
					"Defaults to `should-fix`.",
				Validators: []validatorString{oneOfValidator(cryptoNewClassicalSeverities...)},
			},
		},
	}
}

func (r *cryptoSettingsResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

func (r *cryptoSettingsResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan cryptoSettingsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.write(ctx, plan, &resp.Diagnostics, &resp.State)
}

func (r *cryptoSettingsResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state cryptoSettingsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetCryptoSettings(ctx)
	if err != nil {
		resp.Diagnostics.AddError("Unable to read quantum readiness settings", err.Error())
		return
	}

	refreshed := cryptoSettingsStateFrom(r.client.OrgID(), remote)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *cryptoSettingsResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan cryptoSettingsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.write(ctx, plan, &resp.Diagnostics, &resp.State)
}

// Delete is a no-op: the route has no DELETE, and a removed resource block is
// not a reason to start or stop connecting to somebody's endpoints.
func (r *cryptoSettingsResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
}

func (r *cryptoSettingsResource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	importOrgSingleton(ctx, r.client.OrgID(), resp)
}

// write sends both settings. The route leaves an omitted key alone, and the
// schema's defaults have already filled in whatever the configuration left
// out, so a removed attribute goes back to its default rather than lingering.
func (r *cryptoSettingsResource) write(ctx context.Context, plan cryptoSettingsResourceModel, diags *diagnostics, state *tfState) {
	saved, err := r.client.PutCryptoSettings(ctx, iw.CryptoSettingsUpdate{
		ProbingEnabled:              boolPtr(plan.ProbingEnabled),
		DefaultNewClassicalSeverity: stringPtr(plan.DefaultNewClassicalSeverity),
	})
	if err != nil {
		diags.AddError("Unable to write quantum readiness settings", err.Error())
		return
	}
	next := cryptoSettingsStateFrom(r.client.OrgID(), saved)
	diags.Append(state.Set(ctx, &next)...)
}

func cryptoSettingsStateFrom(orgID string, remote *iw.CryptoSettings) cryptoSettingsResourceModel {
	return cryptoSettingsResourceModel{
		ID:                          types.StringValue(orgID),
		ProbingEnabled:              types.BoolValue(remote.ProbingEnabled),
		DefaultNewClassicalSeverity: types.StringValue(remote.DefaultNewClassicalSeverity),
	}
}

package provider

import (
	"context"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

var (
	_ resource.Resource                = (*cryptoEndpointResource)(nil)
	_ resource.ResourceWithConfigure   = (*cryptoEndpointResource)(nil)
	_ resource.ResourceWithImportState = (*cryptoEndpointResource)(nil)
	_ resource.ResourceWithModifyPlan  = (*cryptoEndpointResource)(nil)
)

// NewCryptoEndpointResource constructs the infrawrench_crypto_endpoint
// resource.
func NewCryptoEndpointResource() resource.Resource { return &cryptoEndpointResource{} }

type cryptoEndpointResource struct{ client *iw.Client }

type cryptoEndpointResourceModel struct {
	ID       types.String `tfsdk:"id"`
	Host     types.String `tfsdk:"host"`
	Port     types.Int64  `tfsdk:"port"`
	Protocol types.String `tfsdk:"protocol"`
	Enabled  types.Bool   `tfsdk:"enabled"`

	Origin types.String `tfsdk:"origin"`
	Status types.String `tfsdk:"status"`
}

var cryptoEndpointProtocols = []string{"tls", "ssh"}

// cryptoEndpointHostPattern is a host in the form the server stores one:
// lower case, no scheme, no port, no path, no trailing dot. Either a DNS name
// (labels of letters, digits, `_` and `-`, not starting or ending with `-`),
// which also covers an IPv4 address, or an IPv6 address without brackets.
//
// The route itself accepts more (`host:port`, an `https://` URL, upper case)
// and normalises it, which is exactly what must not happen under Terraform:
// the stored host would differ from the configured one and every plan would
// show a diff that applying cannot fix.
var cryptoEndpointHostPattern = regexp.MustCompile(
	`^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*|[0-9a-f.]*:[0-9a-f.]*:[0-9a-f:.]*)$`)

// cryptoEndpointDefaultPort is the port the server gives a protocol when none
// is sent.
func cryptoEndpointDefaultPort(protocol string) int64 {
	if protocol == "ssh" {
		return 22
	}
	return 443
}

func (r *cryptoEndpointResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_crypto_endpoint"
}

func (r *cryptoEndpointResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A TLS or SSH endpoint the organization probes for quantum readiness: about once " +
			"a day Infrawrench completes a handshake with it and records the TLS version, the key " +
			"exchange it negotiates, whether it accepts a hybrid post-quantum key exchange, and the " +
			"key of its certificate or SSH host key. Nothing is sent over the connection.\n\n" +
			"Most endpoints need no resource: they are **discovered** from synced resources (a load " +
			"balancer's hostname, a custom domain) and from the SSH hosts the organization connects " +
			"to. This resource is for the ones that are not, an API behind a CDN or a host no plugin " +
			"lists, and an organization can add 100 of them. Creating one for a host that was already " +
			"discovered adopts it, so it stays listed whatever its resource does.\n\n" +
			"Probes come from Infrawrench Cloud and reach public addresses only. An endpoint on a " +
			"private address is listed and reads as `unreachable`; `infrawrench crypto probe` checks " +
			"such a host from your own machine instead.\n\n" +
			"A discovered endpoint can be imported, but it can only be turned off with `enabled`: " +
			"changing its host, port or protocol, or destroying it, is refused, because discovery " +
			"would find it again. Whether probing runs at all is `infrawrench_crypto_settings`.",
		Attributes: map[string]schema.Attribute{
			"id": computedIDAttribute("Server-assigned endpoint id. Use it with `terraform import`."),
			"host": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "The hostname or IP address to probe, 1–253 characters, in lower case and " +
					"with nothing else: no scheme, no port (use `port`), no path, no trailing dot, and no " +
					"brackets around an IPv6 address.",
				Validators: []validatorString{
					stringvalidator.LengthBetween(1, 253),
					stringvalidator.RegexMatches(cryptoEndpointHostPattern,
						"must be a lower-case hostname or IP address with no scheme, port, path or trailing dot"),
				},
			},
			"port": schema.Int64Attribute{
				Optional: true,
				Computed: true,
				MarkdownDescription: "The port, 1–65535. Defaults to 443 for `tls` and 22 for `ssh`, and " +
					"follows `protocol` when left out.",
				Validators: []validatorInt64{between(1, 65535)},
			},
			"protocol": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("tls"),
				MarkdownDescription: "One of `" + joinBackticked(cryptoEndpointProtocols) + "`. Defaults to `tls`.",
				Validators:          []validatorString{oneOfValidator(cryptoEndpointProtocols...)},
			},
			"enabled": schema.BoolAttribute{
				Optional:            true,
				Computed:            true,
				Default:             booldefault.StaticBool(true),
				MarkdownDescription: "A disabled endpoint stays listed, keeps what was last seen, and is never probed.",
			},

			"origin": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "`manual` for an endpoint added by hand, which is what this resource " +
					"creates; `discovered` for an imported endpoint that a synced resource names.",
			},
			"status": schema.StringAttribute{
				Computed: true,
				MarkdownDescription: "How the endpoint reads from its latest probe: `vulnerable`, `hybrid`, " +
					"`pq`, `unknown`, `unreachable` (the probe did not get through, which says nothing " +
					"about the endpoint) or `not-probed`.",
			},
		},
	}
}

func (r *cryptoEndpointResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = clientFromResourceConfigure(req, resp)
}

// ModifyPlan fills in the port when the configuration leaves it out.
//
// The default depends on another attribute (443 for tls, 22 for ssh), which a
// static schema default cannot express. Leaving the port unknown instead would
// have two costs: every plan of a new endpoint would say "known after apply"
// about a value that is known, and switching protocol with UseStateForUnknown
// would carry 443 over to an SSH endpoint.
func (r *cryptoEndpointResource) ModifyPlan(ctx context.Context, req resource.ModifyPlanRequest, resp *resource.ModifyPlanResponse) {
	if req.Plan.Raw.IsNull() {
		return // destroy
	}
	var configPort types.Int64
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("port"), &configPort)...)
	var protocol types.String
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("protocol"), &protocol)...)
	if resp.Diagnostics.HasError() {
		return
	}
	// A port set from another resource's unknown output stays unknown.
	if !configPort.IsNull() || protocol.IsUnknown() || protocol.IsNull() {
		return
	}
	resp.Diagnostics.Append(resp.Plan.SetAttribute(ctx, path.Root("port"),
		types.Int64Value(cryptoEndpointDefaultPort(protocol.ValueString())))...)
}

func (r *cryptoEndpointResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan cryptoEndpointResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateCryptoEndpoint(ctx, iw.CryptoEndpointCreate{
		Host:     plan.Host.ValueString(),
		Port:     int64Ptr(plan.Port),
		Protocol: stringPtr(plan.Protocol),
	})
	if err != nil {
		resp.Diagnostics.AddError("Unable to add cryptography endpoint", err.Error())
		return
	}

	// The create route has no `enabled`: a new endpoint is always on. One
	// configured off is turned off straight away, and is in state first so a
	// failure here does not orphan it.
	state := cryptoEndpointStateFrom(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() || plan.Enabled.IsNull() || plan.Enabled.ValueBool() {
		return
	}
	disabled, err := r.client.UpdateCryptoEndpoint(ctx, created.ID, iw.CryptoEndpointUpdate{
		Enabled: boolPtr(plan.Enabled),
	})
	if err != nil {
		resp.Diagnostics.AddError("Unable to disable cryptography endpoint", err.Error())
		return
	}
	state = cryptoEndpointStateFrom(disabled)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *cryptoEndpointResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state cryptoEndpointResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	remote, err := r.client.GetCryptoEndpoint(ctx, state.ID.ValueString())
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Unable to read cryptography endpoint", err.Error())
		return
	}

	refreshed := cryptoEndpointStateFrom(remote)
	resp.Diagnostics.Append(resp.State.Set(ctx, &refreshed)...)
}

func (r *cryptoEndpointResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan cryptoEndpointResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	var state cryptoEndpointResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateCryptoEndpoint(ctx, state.ID.ValueString(), cryptoEndpointUpdateFrom(plan, state))
	if err != nil {
		if iw.IsNotFound(err) {
			resp.State.RemoveResource(ctx)
			resp.Diagnostics.AddWarning(
				"Cryptography endpoint no longer exists",
				"The endpoint was removed outside Terraform. It has been removed from state and will be recreated on the next apply.")
			return
		}
		resp.Diagnostics.AddError("Unable to update cryptography endpoint", err.Error())
		return
	}

	next := cryptoEndpointStateFrom(updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

// Delete removes the endpoint and its stored probes. The route refuses a
// discovered endpoint (409: it would only be found again), which reaches the
// practitioner as the server's own sentence: turn it off instead.
func (r *cryptoEndpointResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state cryptoEndpointResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if err := r.client.DeleteCryptoEndpoint(ctx, state.ID.ValueString()); err != nil {
		if iw.IsNotFound(err) {
			return
		}
		resp.Diagnostics.AddError("Unable to remove cryptography endpoint", err.Error())
	}
}

func (r *cryptoEndpointResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

/* -------------------------------- mapping --------------------------------- */

// cryptoEndpointUpdateFrom builds the PUT body: `enabled` always, and the
// target only when it moved.
//
// Two rules of the route shape it. Any of host, port or protocol in the body
// counts as a retarget, which is refused for a discovered endpoint even when
// the values are the ones it already has, so an unchanged target is left out
// and an imported discovered endpoint can still be turned off. And a host sent
// without a port resets the port to the protocol's default, so a retarget
// always carries all three.
func cryptoEndpointUpdateFrom(plan, state cryptoEndpointResourceModel) iw.CryptoEndpointUpdate {
	update := iw.CryptoEndpointUpdate{Enabled: boolPtr(plan.Enabled)}
	if !plan.Host.Equal(state.Host) || !plan.Port.Equal(state.Port) || !plan.Protocol.Equal(state.Protocol) {
		update.Host = stringPtr(plan.Host)
		update.Port = int64Ptr(plan.Port)
		update.Protocol = stringPtr(plan.Protocol)
	}
	return update
}

func cryptoEndpointStateFrom(remote *iw.CryptoEndpoint) cryptoEndpointResourceModel {
	return cryptoEndpointResourceModel{
		ID:       types.StringValue(remote.ID),
		Host:     types.StringValue(remote.Host),
		Port:     types.Int64Value(remote.Port),
		Protocol: types.StringValue(remote.Protocol),
		Enabled:  types.BoolValue(remote.Enabled),
		Origin:   types.StringValue(remote.Origin),
		Status:   types.StringValue(remote.Status),
	}
}

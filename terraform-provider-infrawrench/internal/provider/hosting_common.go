package provider

import (
	"context"
	"fmt"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/objectplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-framework/types/basetypes"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

// Shared pieces of the Infrawrench Hosting resources: the location and
// placement objects every one of them names, the name rules client-core's
// `hosting/names.ts` holds the server to, and the composite import address.
//
// Hosting ids are nested under their project: every route takes the project id
// in its path, and only the project has a single-GET route. So every hosting
// resource but the project carries `project_id`, imports as
// `<project_id>/<id>`, and reads by fetching the project and picking itself
// out (internal/iw/endpoints_hosting.go synthesises the 404).

// hostingJurisdictions is the contract's `HostingJurisdiction` literal set.
var hostingJurisdictions = []string{"EU", "UK", "CH", "US", "CA", "AU", "JP", "SG", "IN", "BR"}

// hostingSlugPattern is a project slug or a service name: lowercase letters,
// digits and single dashes, starting and ending with a letter or digit
// (`validateHostingSlug`). Length is checked separately, so the message can
// state the range.
var hostingSlugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// hostingSlugMaxLength is client-core's HOSTING_SLUG_MAX_LENGTH.
const hostingSlugMaxLength = 40

// trimmedValidator refuses leading and trailing whitespace (trimmedPattern,
// resource_anomaly_suppression.go). The server trims these values before
// storing them, so an untrimmed one would read back different from
// configuration and fail Terraform's consistency check.
func trimmedValidator(what string) validatorString {
	return stringvalidator.RegexMatches(trimmedPattern, what+" must not start or end with whitespace")
}

// hostingImportID parts `<project_id>/<id>` and writes both attributes.
func hostingImportID(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse, idAttr, form string) {
	parts, err := splitImportID(req.ID, 2, form)
	if err != nil {
		resp.Diagnostics.AddError("Invalid import id", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("project_id"), parts[0])...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root(idAttr), parts[1])...)
}

// objectAsOptions reads an object into a model strictly: every attribute must
// be known, which a planned or stored object always is.
var objectAsOptions = basetypes.ObjectAsOptions{}

/* --------------------------------- location -------------------------------- */

type hostingLocationModel struct {
	Metro        types.String `tfsdk:"metro"`
	Area         types.String `tfsdk:"area"`
	Jurisdiction types.String `tfsdk:"jurisdiction"`
}

var hostingLocationAttrTypes = map[string]attr.Type{
	"metro":        types.StringType,
	"area":         types.StringType,
	"jurisdiction": types.StringType,
}

var hostingLocationObjectType = types.ObjectType{AttrTypes: hostingLocationAttrTypes}

// hostingLocationAttributes are the three keys of a location object. Exactly
// one of `metro` and `area` is set.
func hostingLocationAttributes() map[string]schema.Attribute {
	return map[string]schema.Attribute{
		"metro": schema.StringAttribute{
			Optional: true,
			MarkdownDescription: "A metro id, such as the ones the `infrawrench_hosting_locations` data source " +
				"lists. Exactly one of `metro` and `area`.",
			Validators: []validatorString{
				stringvalidator.ExactlyOneOf(path.MatchRelative().AtParent().AtName("area")),
				stringvalidator.LengthAtLeast(1),
			},
		},
		"area": schema.StringAttribute{
			Optional: true,
			MarkdownDescription: "An area id from the `infrawrench_hosting_locations` data source: a group of " +
				"metros, anchored on the area's default metro unless a stateful resource already sits " +
				"elsewhere in it.",
			Validators: []validatorString{stringvalidator.LengthAtLeast(1)},
		},
		"jurisdiction": schema.StringAttribute{
			Optional: true,
			MarkdownDescription: "A legal limit resolution never crosses, one of `" +
				joinBackticked(hostingJurisdictions) + "`. Omit it for none.",
			Validators: []validatorString{oneOfValidator(hostingJurisdictions...)},
		},
	}
}

// hostingLocationFrom reads a location object. ok is false for a null or
// unknown object.
func hostingLocationFrom(ctx context.Context, obj types.Object) (*iw.HostingLocation, diag.Diagnostics) {
	if obj.IsNull() || obj.IsUnknown() {
		return nil, nil
	}
	var model hostingLocationModel
	diags := obj.As(ctx, &model, objectAsOptions)
	if diags.HasError() {
		return nil, diags
	}
	out := &iw.HostingLocation{Jurisdiction: stringPtr(model.Jurisdiction)}
	if metro := stringPtr(model.Metro); metro != nil {
		out.Kind = "metro"
		out.Metro = metro
	} else {
		out.Kind = "area"
		out.Area = stringPtr(model.Area)
	}
	return out, diags
}

// hostingLocationTo renders a location object; nil is a null object.
func hostingLocationTo(location *iw.HostingLocation) (types.Object, diag.Diagnostics) {
	if location == nil {
		return types.ObjectNull(hostingLocationAttrTypes), nil
	}
	values := map[string]attr.Value{
		"metro":        types.StringNull(),
		"area":         types.StringNull(),
		"jurisdiction": stringValue(location.Jurisdiction),
	}
	if location.Kind == "metro" {
		values["metro"] = stringValue(location.Metro)
	} else {
		values["area"] = stringValue(location.Area)
	}
	return types.ObjectValue(hostingLocationAttrTypes, values)
}

/* --------------------------------- placement ------------------------------- */

var hostingPlacementKinds = []string{"infrawrench", "account"}

type hostingPlacementModel struct {
	Kind      types.String `tfsdk:"kind"`
	AccountID types.String `tfsdk:"account_id"`
	PluginID  types.String `tfsdk:"plugin_id"`
	Target    types.String `tfsdk:"target"`
	Region    types.String `tfsdk:"region"`
}

var hostingPlacementAttrTypes = map[string]attr.Type{
	"kind":       types.StringType,
	"account_id": types.StringType,
	"plugin_id":  types.StringType,
	"target":     types.StringType,
	"region":     types.StringType,
}

var hostingPlacementObjectType = types.ObjectType{AttrTypes: hostingPlacementAttrTypes}

// hostingPlacementAttributes are the keys of a placement object.
func hostingPlacementAttributes() map[string]schema.Attribute {
	return map[string]schema.Attribute{
		"kind": schema.StringAttribute{
			Required: true,
			MarkdownDescription: "`infrawrench` runs on Infrawrench's own compute (Workers, a VM, or static " +
				"assets, chosen from what the build produces). `account` runs on a deploy target of one of " +
				"your connected accounts, on your bill there; set `account_id`, `plugin_id` and `target` " +
				"from the `infrawrench_hosting_placements` data source.",
			Validators: []validatorString{oneOfValidator(hostingPlacementKinds...)},
		},
		"account_id": schema.StringAttribute{
			Optional:            true,
			MarkdownDescription: "For `kind = \"account\"`: the connected account's id.",
		},
		"plugin_id": schema.StringAttribute{
			Optional:            true,
			MarkdownDescription: "For `kind = \"account\"`: the account's plugin id, such as `aws`.",
		},
		"target": schema.StringAttribute{
			Optional: true,
			MarkdownDescription: "For `kind = \"account\"`: the plugin's deploy target id, such as `lambda`. " +
				"The placements data source lists each account's targets.",
		},
		"region": schema.StringAttribute{
			Optional: true,
			MarkdownDescription: "A region id from the placement's `regions`, overriding the region the " +
				"environment's location resolves to. Omit it to follow the location.",
		},
	}
}

func hostingPlacementFrom(ctx context.Context, obj types.Object) (*iw.HostingPlacement, diag.Diagnostics) {
	if obj.IsNull() || obj.IsUnknown() {
		return nil, nil
	}
	var model hostingPlacementModel
	diags := obj.As(ctx, &model, objectAsOptions)
	if diags.HasError() {
		return nil, diags
	}
	out := &iw.HostingPlacement{Kind: model.Kind.ValueString(), Region: stringPtr(model.Region)}
	if out.Kind == "account" {
		out.AccountID = stringPtr(model.AccountID)
		out.PluginID = stringPtr(model.PluginID)
		out.Target = stringPtr(model.Target)
		if out.AccountID == nil || out.PluginID == nil || out.Target == nil {
			diags.AddError("Incomplete placement",
				"A placement with kind = \"account\" needs account_id, plugin_id and target. The "+
					"infrawrench_hosting_placements data source lists all three for each deploy target.")
		}
	}
	return out, diags
}

func hostingPlacementTo(placement *iw.HostingPlacement) (types.Object, diag.Diagnostics) {
	if placement == nil {
		return types.ObjectNull(hostingPlacementAttrTypes), nil
	}
	return types.ObjectValue(hostingPlacementAttrTypes, map[string]attr.Value{
		"kind":       types.StringValue(placement.Kind),
		"account_id": stringValue(placement.AccountID),
		"plugin_id":  stringValue(placement.PluginID),
		"target":     stringValue(placement.Target),
		"region":     stringValue(placement.Region),
	})
}

// infrawrenchPlacement is the default placement: our own compute, following
// the environment's location.
func infrawrenchPlacement() types.Object {
	return types.ObjectValueMust(hostingPlacementAttrTypes, map[string]attr.Value{
		"kind":       types.StringValue("infrawrench"),
		"account_id": types.StringNull(),
		"plugin_id":  types.StringNull(),
		"target":     types.StringNull(),
		"region":     types.StringNull(),
	})
}

/* ---------------------------------- limits --------------------------------- */

type hostingLimitsModel struct {
	Websockets          types.Bool  `tfsdk:"websockets"`
	Streaming           types.Bool  `tfsdk:"streaming"`
	MaxRequestBodyBytes types.Int64 `tfsdk:"max_request_body_bytes"`
	MaxDurationSeconds  types.Int64 `tfsdk:"max_duration_seconds"`
}

var hostingLimitsAttrTypes = map[string]attr.Type{
	"websockets":             types.BoolType,
	"streaming":              types.BoolType,
	"max_request_body_bytes": types.Int64Type,
	"max_duration_seconds":   types.Int64Type,
}

func hostingLimitsTo(limits *iw.HostingTargetLimits) (types.Object, diag.Diagnostics) {
	if limits == nil {
		return types.ObjectNull(hostingLimitsAttrTypes), nil
	}
	return types.ObjectValue(hostingLimitsAttrTypes, map[string]attr.Value{
		"websockets":             types.BoolValue(limits.Websockets),
		"streaming":              types.BoolValue(limits.Streaming),
		"max_request_body_bytes": int64Value(limits.MaxRequestBodyBytes),
		"max_duration_seconds":   int64Value(limits.MaxDurationSeconds),
	})
}

func hostingLimitsFrom(ctx context.Context, obj types.Object) (*iw.HostingTargetLimits, diag.Diagnostics) {
	if obj.IsNull() || obj.IsUnknown() {
		return nil, nil
	}
	var model hostingLimitsModel
	diags := obj.As(ctx, &model, objectAsOptions)
	if diags.HasError() {
		return nil, diags
	}
	return &iw.HostingTargetLimits{
		Websockets:          model.Websockets.ValueBool(),
		Streaming:           model.Streaming.ValueBool(),
		MaxRequestBodyBytes: int64Ptr(model.MaxRequestBodyBytes),
		MaxDurationSeconds:  int64Ptr(model.MaxDurationSeconds),
	}, diags
}

/* ---------------------------------- misc ----------------------------------- */

// useStateForUnknownObject keeps an Optional+Computed object's prior value when
// configuration leaves it out, instead of planning "known after apply".
func useStateForUnknownObject() []planmodifier.Object {
	return []planmodifier.Object{objectplanmodifier.UseStateForUnknown()}
}

// hostingNotFoundWarning is the warning an Update gives when the object was
// deleted outside Terraform between the refresh and the write.
func hostingNotFoundWarning(diags *diag.Diagnostics, what string) {
	diags.AddWarning(
		fmt.Sprintf("Hosting %s no longer exists", what),
		fmt.Sprintf("The %s was deleted outside Terraform. It has been removed from state and will be "+
			"recreated on the next apply.", what))
}

package provider

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/Infrawrench/terraform-provider-infrawrench/internal/iw"
)

// Mapping tests for Infrawrench Hosting. Each pins a decision that keeps a plan
// from diffing forever against what the server returns.

func hostingSecret(set bool) *iw.HostingVariable {
	return &iw.HostingVariable{
		ID:        "var-1",
		ProjectID: "prj-1",
		Name:      "STRIPE_SECRET_KEY",
		Value:     iw.HostingVariableValue{Kind: "secret", Set: &set},
	}
}

func TestHostingSecretValueIsKeptFromState(t *testing.T) {
	prior := hostingVariableResourceModel{Value: types.StringValue("sk_example_value")}

	got := hostingVariableStateFrom(hostingSecret(true), prior)
	if got.Value.ValueString() != "sk_example_value" {
		t.Errorf("a set secret must keep the configured value, got %s", got.Value)
	}
	if !got.Secret.ValueBool() || got.Kind.ValueString() != "secret" {
		t.Errorf("secret flags wrong: secret=%s kind=%s", got.Secret, got.Kind)
	}

	// Imported (no prior value) or cleared on the server: nothing to keep, so
	// the next plan sets it again from configuration.
	if got := hostingVariableStateFrom(hostingSecret(true), hostingVariableResourceModel{Value: types.StringNull()}); !got.Value.IsNull() {
		t.Errorf("an imported secret must read back null, got %s", got.Value)
	}
	if got := hostingVariableStateFrom(hostingSecret(false), prior); !got.Value.IsNull() {
		t.Errorf("an unset secret must read back null so the plan restores it, got %s", got.Value)
	}
}

func TestHostingPlainAndDatabaseVariablesReadBack(t *testing.T) {
	value := "info"
	plain := hostingVariableStateFrom(&iw.HostingVariable{
		ID: "v", ProjectID: "p", Name: "LOG_LEVEL",
		Value: iw.HostingVariableValue{Kind: "plain", Value: &value},
	}, hostingVariableResourceModel{Value: types.StringValue("stale")})
	if plain.Value.ValueString() != "info" || plain.Secret.ValueBool() {
		t.Errorf("plain values are read back from the server: %s secret=%s", plain.Value, plain.Secret)
	}

	database, output := "db-1", "host"
	ref := hostingVariableStateFrom(&iw.HostingVariable{
		ID: "v", ProjectID: "p", Name: "DATABASE_HOST",
		Value: iw.HostingVariableValue{Kind: "database", DatabaseID: &database, Output: &output},
	}, hostingVariableResourceModel{})
	if !ref.Value.IsNull() || ref.DatabaseID.ValueString() != "db-1" || ref.DatabaseOutput.ValueString() != "host" {
		t.Errorf("database reference mapped wrong: %+v", ref)
	}
}

// The server answers routes in table order with fresh ids; state holds the
// table without ids, so a route list that round-trips must equal itself.
func TestHostingRoutesRoundTrip(t *testing.T) {
	var detail iw.HostingProjectDetail
	body := `{
	  "project": {"id": "prj-1"},
	  "routes": [
	    {"id": "r2", "environmentId": "env-1", "order": 1, "host": null, "path": "/",
	     "methods": null, "targets": [{"serviceId": "svc-web", "placement": {"kind": "infrawrench"}, "weight": 100}],
	     "fallback": null, "requirements": {"websockets": true, "streaming": false, "maxRequestBodyBytes": null, "maxDurationSeconds": null}},
	    {"id": "r9", "environmentId": "env-2", "order": 0, "path": "/other", "targets": []},
	    {"id": "r1", "environmentId": "env-1", "order": 0, "host": "api.example.com", "path": "/api",
	     "methods": ["GET", "POST"],
	     "targets": [
	       {"serviceId": "svc-api", "placement": {"kind": "infrawrench"}, "weight": 90},
	       {"serviceId": "svc-api", "placement": {"kind": "account", "accountId": "acc-1", "pluginId": "aws", "target": "lambda", "region": "eu-west-2"}, "weight": 10}
	     ],
	     "fallback": {"kind": "infrawrench"}, "requirements": null}
	  ]
	}`
	if err := json.Unmarshal([]byte(body), &detail); err != nil {
		t.Fatal(err)
	}

	routes := detail.RoutesOf("env-1")
	if len(routes) != 2 || routes[0].Path != "/api" || routes[1].Path != "/" {
		t.Fatalf("RoutesOf must keep one environment's routes in table order, got %+v", routes)
	}

	state, diags := hostingRoutesStateFrom("prj-1", "env-1", routes)
	if diags.HasError() {
		t.Fatal(diags)
	}
	inputs, diags := hostingRoutesInputFrom(context.Background(), state.Route)
	if diags.HasError() {
		t.Fatal(diags)
	}
	if len(inputs) != 2 {
		t.Fatalf("want 2 route inputs, got %d", len(inputs))
	}
	api := inputs[0]
	if api.Host == nil || *api.Host != "api.example.com" || len(api.Methods) != 2 {
		t.Errorf("host or methods lost: %+v", api)
	}
	if len(api.Targets) != 2 || api.Targets[1].Placement.Kind != "account" ||
		api.Targets[1].Placement.Region == nil || *api.Targets[1].Placement.Region != "eu-west-2" ||
		api.Targets[1].Weight != 10 {
		t.Errorf("account target lost: %+v", api.Targets)
	}
	if api.Fallback == nil || api.Fallback.Kind != "infrawrench" || api.Requirements != nil {
		t.Errorf("fallback or requirements wrong: %+v %+v", api.Fallback, api.Requirements)
	}
	if web := inputs[1]; web.Host != nil || web.Methods != nil || web.Requirements == nil || !web.Requirements.Websockets {
		t.Errorf("catch-all route wrong: %+v", web)
	}

	again, diags := hostingRoutesStateFrom("prj-1", "env-1", routes)
	if diags.HasError() || !again.Route.Equal(state.Route) {
		t.Errorf("mapping the same answer twice must give the same state")
	}
}

func TestHostingCustomHostnamePattern(t *testing.T) {
	for _, ok := range []string{"app.example.com", "a.b.c.example.co.uk", "x1.example.com"} {
		if !hostingCustomHostnamePattern.MatchString(ok) {
			t.Errorf("%q should be accepted", ok)
		}
	}
	for _, bad := range []string{"localhost", "App.example.com", "app.example.com.", "*.example.com", "-a.example.com"} {
		if hostingCustomHostnamePattern.MatchString(bad) {
			t.Errorf("%q should be refused", bad)
		}
	}
}

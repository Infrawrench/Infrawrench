package iw

import "encoding/json"

// Wire shapes for Infrawrench Hosting, `/api/org/:orgId/hosting`. The source of
// truth is `app/packages/api-contract/src/domains/hosting.ts` (the endpoint
// definitions) and client-core's hosting model, which the contract follows one
// for one.
//
// The conventions from wire.go hold: an omitempty pointer is a key the provider
// may leave out, and a pointer without omitempty marshals nil as an explicit
// null because the route reads null as "clear it". The hosting routes add one
// shape of their own: several fields are `optionalKey(NullOr(...))`, where an
// absent key on a PATCH leaves the stored value alone and null clears it. The
// provider always sends those, so a value removed from configuration is
// removed on the server too.

/* -------------------------------- locations ------------------------------- */

// HostingLocation is where an environment (or a service overriding it) runs:
// a metro or an area from `GET /hosting/locations`, and an optional
// jurisdiction resolution never crosses. A tagged union on `kind`; exactly one
// of Metro and Area is set. Jurisdiction is a required key that may be null.
type HostingLocation struct {
	Kind         string  `json:"kind"`
	Metro        *string `json:"metro,omitempty"`
	Area         *string `json:"area,omitempty"`
	Jurisdiction *string `json:"jurisdiction"`
}

// HostingPlacement is where code runs: our compute (`infrawrench`) or a
// connected account's deploy target (`account`, with all three of AccountID,
// PluginID and Target). Region overrides the region the environment's
// location resolves to.
type HostingPlacement struct {
	Kind      string  `json:"kind"`
	AccountID *string `json:"accountId,omitempty"`
	PluginID  *string `json:"pluginId,omitempty"`
	Target    *string `json:"target,omitempty"`
	Region    *string `json:"region,omitempty"`
}

/* --------------------------------- projects ------------------------------- */

// HostingProject is a project row.
type HostingProject struct {
	ID               string                     `json:"id"`
	OrganizationID   string                     `json:"organizationId"`
	Name             string                     `json:"name"`
	Slug             string                     `json:"slug"`
	Repository       *string                    `json:"repository"`
	ProductionBranch string                     `json:"productionBranch"`
	Canvas           map[string]json.RawMessage `json:"canvas"`
	CreatedAt        string                     `json:"createdAt"`
	UpdatedAt        string                     `json:"updatedAt"`
}

// HostingProjectCreate is the POST /hosting/projects body. The location is the
// production environment's, which the route creates with the project.
type HostingProjectCreate struct {
	Name             string          `json:"name"`
	Slug             *string         `json:"slug,omitempty"`
	Repository       *string         `json:"repository"`
	ProductionBranch *string         `json:"productionBranch,omitempty"`
	Location         HostingLocation `json:"location"`
}

// HostingProjectUpdate is the PATCH body. Repository is always sent, so null
// unlinks it; the canvas layout is the app's and never sent.
type HostingProjectUpdate struct {
	Name             *string `json:"name,omitempty"`
	Repository       *string `json:"repository"`
	ProductionBranch *string `json:"productionBranch,omitempty"`
}

// HostingProjectDetail is GET /hosting/projects/:id: everything the canvas
// draws. It is the only read route for services, environments, routes,
// variables and domains, none of which has a single-GET route of its own.
type HostingProjectDetail struct {
	Project      HostingProject       `json:"project"`
	Services     []HostingService     `json:"services"`
	Environments []HostingEnvironment `json:"environments"`
	Routes       []HostingRoute       `json:"routes"`
	Variables    []HostingVariable    `json:"variables"`
	Domains      []HostingDomain      `json:"domains"`
	// Databases and releases are read whole and not modelled: no resource
	// manages them (databases are created in the app; releases are runtime).
	Databases      []json.RawMessage `json:"databases"`
	LatestReleases []json.RawMessage `json:"latestReleases"`
}

// HostingProjectSummary is one row of GET /hosting/projects.
type HostingProjectSummary struct {
	Project          HostingProject `json:"project"`
	ServiceCount     int64          `json:"serviceCount"`
	EnvironmentCount int64          `json:"environmentCount"`
	Production       *struct {
		EnvironmentID string  `json:"environmentId"`
		URL           string  `json:"url"`
		ReleaseStatus *string `json:"releaseStatus"`
		ReleaseNumber *int64  `json:"releaseNumber"`
		LiveAt        *string `json:"liveAt"`
	} `json:"production"`
}

// HostingProjectList is the GET /hosting/projects envelope.
type HostingProjectList struct {
	Projects []HostingProjectSummary `json:"projects"`
}

/* --------------------------------- services ------------------------------- */

// HostingScaling is a service's scaling: `fluid` (from zero, on concurrency)
// or `persistent` (always at least MinInstances).
type HostingScaling struct {
	Policy            string  `json:"policy"`
	MinInstances      int64   `json:"minInstances"`
	MaxInstances      int64   `json:"maxInstances"`
	TargetConcurrency int64   `json:"targetConcurrency"`
	MemoryMb          int64   `json:"memoryMb"`
	Cpus              float64 `json:"cpus"`
}

// HostingBuildConfig is how a service builds. The optional keys accept null,
// so the provider always sends them and an unset one is cleared.
type HostingBuildConfig struct {
	Path       string  `json:"path"`
	Command    *string `json:"command"`
	OutputDir  *string `json:"outputDir"`
	Dockerfile *string `json:"dockerfile"`
	Start      *string `json:"start"`
}

// HostingHealthCheck is the path a release must answer before it serves.
type HostingHealthCheck struct {
	Path           string `json:"path"`
	TimeoutSeconds int64  `json:"timeoutSeconds"`
}

// HostingService is a service row.
type HostingService struct {
	ID          string              `json:"id"`
	ProjectID   string              `json:"projectId"`
	Name        string              `json:"name"`
	Shape       string              `json:"shape"`
	Build       HostingBuildConfig  `json:"build"`
	Scaling     HostingScaling      `json:"scaling"`
	Port        *int64              `json:"port"`
	HealthCheck *HostingHealthCheck `json:"healthCheck"`
	Schedule    *string             `json:"schedule"`
	Placement   HostingPlacement    `json:"placement"`
	Location    *HostingLocation    `json:"location"`
	CreatedAt   string              `json:"createdAt"`
	UpdatedAt   string              `json:"updatedAt"`
}

// HostingServiceInput is the body of both POST and PATCH. Every key is
// optional on the wire. Build, scaling and placement are left out when
// configuration does not set them (the route keeps the stored value, or the
// shape's default on create); port, health check, schedule and location are
// always sent, null clearing them.
type HostingServiceInput struct {
	Name        *string             `json:"name,omitempty"`
	Shape       *string             `json:"shape,omitempty"`
	Build       *HostingBuildConfig `json:"build,omitempty"`
	Scaling     *HostingScaling     `json:"scaling,omitempty"`
	Port        *int64              `json:"port"`
	HealthCheck *HostingHealthCheck `json:"healthCheck"`
	Schedule    *string             `json:"schedule"`
	Placement   *HostingPlacement   `json:"placement,omitempty"`
	Location    *HostingLocation    `json:"location"`
}

/* ------------------------------- environments ----------------------------- */

// HostingEnvironment is an environment row: production (one per project,
// created with it) or a preview.
type HostingEnvironment struct {
	ID               string          `json:"id"`
	ProjectID        string          `json:"projectId"`
	Name             string          `json:"name"`
	Branch           *string         `json:"branch"`
	Kind             string          `json:"kind"`
	Location         HostingLocation `json:"location"`
	CurrentReleaseID *string         `json:"currentReleaseId"`
	URL              string          `json:"url"`
	SkewWindowHours  int64           `json:"skewWindowHours"`
	CreatedAt        string          `json:"createdAt"`
	UpdatedAt        string          `json:"updatedAt"`
}

// HostingEnvironmentCreate is the POST body. The route takes no skew window;
// the provider sets one with a PATCH after creating.
type HostingEnvironmentCreate struct {
	Name     string           `json:"name"`
	Branch   *string          `json:"branch"`
	Location *HostingLocation `json:"location,omitempty"`
}

// HostingEnvironmentUpdate is the PATCH body; an absent key is left alone.
type HostingEnvironmentUpdate struct {
	Location        *HostingLocation `json:"location,omitempty"`
	SkewWindowHours *int64           `json:"skewWindowHours,omitempty"`
}

/* ---------------------------------- routes -------------------------------- */

// HostingTargetLimits is what a route needs from its targets (or what a
// placement declares it can carry). Nil byte and duration limits mean none.
type HostingTargetLimits struct {
	Websockets          bool   `json:"websockets"`
	Streaming           bool   `json:"streaming"`
	MaxRequestBodyBytes *int64 `json:"maxRequestBodyBytes"`
	MaxDurationSeconds  *int64 `json:"maxDurationSeconds"`
}

// HostingRouteTarget is one weighted target of a route.
type HostingRouteTarget struct {
	ServiceID string           `json:"serviceId"`
	Placement HostingPlacement `json:"placement"`
	Weight    int64            `json:"weight"`
}

// HostingRoute is a stored route. Its id is fresh on every replace, so it is
// not stable enough to put in Terraform state.
type HostingRoute struct {
	ID            string               `json:"id"`
	EnvironmentID string               `json:"environmentId"`
	Host          *string              `json:"host"`
	Path          string               `json:"path"`
	Methods       []string             `json:"methods"`
	Targets       []HostingRouteTarget `json:"targets"`
	Fallback      *HostingPlacement    `json:"fallback"`
	Order         int64                `json:"order"`
	Requirements  *HostingTargetLimits `json:"requirements"`
}

// HostingRouteInput is one route of a replace. Methods nil marshals as null,
// meaning every method.
type HostingRouteInput struct {
	Host         *string              `json:"host"`
	Path         string               `json:"path"`
	Methods      []string             `json:"methods"`
	Targets      []HostingRouteTarget `json:"targets"`
	Fallback     *HostingPlacement    `json:"fallback"`
	Requirements *HostingTargetLimits `json:"requirements"`
}

// HostingRoutesReplace is the PUT body: the environment's whole table, in
// order. The route refuses the whole table, naming every problem, or takes it.
type HostingRoutesReplace struct {
	Routes []HostingRouteInput `json:"routes"`
}

// HostingRoutes is the PUT answer.
type HostingRoutes struct {
	Routes []HostingRoute `json:"routes"`
}

/* -------------------------------- variables ------------------------------- */

// HostingVariableValue is a variable's value as read (`plain` with Value,
// `secret` with Set only, `database` with DatabaseID and Output) and as
// written (`secret` then carries Value, which is never returned).
type HostingVariableValue struct {
	Kind       string  `json:"kind"`
	Value      *string `json:"value,omitempty"`
	Set        *bool   `json:"set,omitempty"`
	DatabaseID *string `json:"databaseId,omitempty"`
	Output     *string `json:"output,omitempty"`
}

// HostingVariable is a variable row, scoped to the project, an environment, a
// service, or an environment and a service.
type HostingVariable struct {
	ID            string               `json:"id"`
	ProjectID     string               `json:"projectId"`
	EnvironmentID *string              `json:"environmentId"`
	ServiceID     *string              `json:"serviceId"`
	Name          string               `json:"name"`
	Value         HostingVariableValue `json:"value"`
	UpdatedAt     string               `json:"updatedAt"`
}

// HostingVariableUpsert is the POST body: create or replace by (environment,
// service, name). The scope keys are always sent; null is project-wide.
type HostingVariableUpsert struct {
	Name          string               `json:"name"`
	EnvironmentID *string              `json:"environmentId"`
	ServiceID     *string              `json:"serviceId"`
	Value         HostingVariableValue `json:"value"`
}

/* --------------------------------- domains -------------------------------- */

// HostingDNSRecord is one record the team adds at their DNS provider.
type HostingDNSRecord struct {
	Type  string `json:"type"`
	Name  string `json:"name"`
	Value string `json:"value"`
}

// HostingDomain is a hostname of an environment: its platform hostname
// (`platform`) or a custom one (`custom`).
type HostingDomain struct {
	ID            string             `json:"id"`
	EnvironmentID string             `json:"environmentId"`
	Hostname      string             `json:"hostname"`
	Kind          string             `json:"kind"`
	Status        string             `json:"status"`
	Verification  []HostingDNSRecord `json:"verification"`
	CreatedAt     string             `json:"createdAt"`
}

// HostingDomainCreate is the POST body.
type HostingDomainCreate struct {
	Hostname string `json:"hostname"`
}

/* ------------------------------- placements ------------------------------- */

// HostingRegion is one region a placement can run in.
type HostingRegion struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Country    *string  `json:"country"`
	Lat        *float64 `json:"lat"`
	Lon        *float64 `json:"lon"`
	DistanceKm *float64 `json:"distanceKm"`
}

// HostingPlacementOption is one place a service can run, with its limits.
type HostingPlacementOption struct {
	Placement       HostingPlacement    `json:"placement"`
	Key             string              `json:"key"`
	Label           string              `json:"label"`
	PluginID        *string             `json:"pluginId"`
	AccountName     *string             `json:"accountName"`
	TargetLabel     *string             `json:"targetLabel"`
	Accepts         []string            `json:"accepts"`
	Limits          HostingTargetLimits `json:"limits"`
	Regions         []HostingRegion     `json:"regions"`
	MemoryOptionsMb []int64             `json:"memoryOptionsMb"`
}

// HostingPlacementOptions is GET /hosting/placements.
type HostingPlacementOptions struct {
	Placements []HostingPlacementOption `json:"placements"`
}

/* -------------------------------- locations ------------------------------- */

// HostingMetro is a metro a location can name.
type HostingMetro struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Country string  `json:"country"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
}

// HostingArea is an area a location can name: a set of metros with a default
// anchor and the jurisdiction it suggests.
type HostingArea struct {
	ID                    string   `json:"id"`
	Name                  string   `json:"name"`
	Metros                []string `json:"metros"`
	DefaultAnchor         string   `json:"defaultAnchor"`
	SuggestedJurisdiction *string  `json:"suggestedJurisdiction"`
}

// HostingLocations is GET /hosting/locations.
type HostingLocations struct {
	Metros        []HostingMetro `json:"metros"`
	Areas         []HostingArea  `json:"areas"`
	Jurisdictions []string       `json:"jurisdictions"`
}

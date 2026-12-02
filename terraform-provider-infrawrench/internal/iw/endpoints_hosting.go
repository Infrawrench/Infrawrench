package iw

import (
	"context"
	"net/http"
	"net/url"
	"sort"
)

// Typed endpoint wrappers for Infrawrench Hosting. Same contract as
// endpoints.go: resources call these and never assemble a path.
//
// Only a project has a single-GET route. Services, environments, routes,
// variables and domains are read from the project's detail and filtered, and
// each wrapper synthesises its own 404 when the object is not there, so an
// out-of-band delete (or a deleted project) still reaches the caller as
// IsNotFound and plans as "needs recreating".

const hostingRoot = "/hosting"

func hostingProjectPath(projectID string) string {
	return hostingRoot + "/projects/" + seg(projectID)
}

/* --------------------------------- projects ------------------------------- */

// ListHostingProjects unwraps the {"projects": […]} envelope.
func (c *Client) ListHostingProjects(ctx context.Context) ([]HostingProjectSummary, error) {
	var out HostingProjectList
	if err := c.Get(ctx, hostingRoot+"/projects", &out); err != nil {
		return nil, err
	}
	return out.Projects, nil
}

// GetHostingProject reads a project whole: services, environments, routes,
// variables (secrets masked) and domains.
func (c *Client) GetHostingProject(ctx context.Context, projectID string) (*HostingProjectDetail, error) {
	var out HostingProjectDetail
	if err := c.Get(ctx, hostingProjectPath(projectID), &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// CreateHostingProject creates the project and its production environment.
func (c *Client) CreateHostingProject(ctx context.Context, in HostingProjectCreate) (*HostingProjectDetail, error) {
	var out HostingProjectDetail
	if err := c.Post(ctx, hostingRoot+"/projects", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) UpdateHostingProject(ctx context.Context, projectID string, in HostingProjectUpdate) (*HostingProject, error) {
	var out HostingProject
	if err := c.Patch(ctx, hostingProjectPath(projectID), in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteHostingProject stops every environment and tears down what the project
// deployed. The teardown finishes in the background; the project reads as
// missing from the moment this returns.
func (c *Client) DeleteHostingProject(ctx context.Context, projectID string) error {
	return c.Delete(ctx, hostingProjectPath(projectID))
}

/* --------------------------------- services ------------------------------- */

// GetHostingService reads the project and picks the service out of it.
func (c *Client) GetHostingService(ctx context.Context, projectID, serviceID string) (*HostingService, error) {
	detail, err := c.GetHostingProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	for i := range detail.Services {
		if detail.Services[i].ID == serviceID {
			return &detail.Services[i], nil
		}
	}
	return nil, notFound(http.MethodGet, hostingProjectPath(projectID), serviceID)
}

func (c *Client) CreateHostingService(ctx context.Context, projectID string, in HostingServiceInput) (*HostingService, error) {
	var out HostingService
	if err := c.Post(ctx, hostingProjectPath(projectID)+"/services", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) UpdateHostingService(ctx context.Context, projectID, serviceID string, in HostingServiceInput) (*HostingService, error) {
	var out HostingService
	if err := c.Patch(ctx, hostingProjectPath(projectID)+"/services/"+seg(serviceID), in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteHostingService is refused (409) while a route still points at it.
func (c *Client) DeleteHostingService(ctx context.Context, projectID, serviceID string) error {
	return c.Delete(ctx, hostingProjectPath(projectID)+"/services/"+seg(serviceID))
}

/* ------------------------------- environments ----------------------------- */

// GetHostingEnvironment reads the project and picks the environment out of it.
func (c *Client) GetHostingEnvironment(ctx context.Context, projectID, environmentID string) (*HostingEnvironment, error) {
	detail, err := c.GetHostingProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	if env := detail.Environment(environmentID); env != nil {
		return env, nil
	}
	return nil, notFound(http.MethodGet, hostingProjectPath(projectID), environmentID)
}

func (c *Client) CreateHostingEnvironment(ctx context.Context, projectID string, in HostingEnvironmentCreate) (*HostingEnvironment, error) {
	var out HostingEnvironment
	if err := c.Post(ctx, hostingProjectPath(projectID)+"/environments", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) UpdateHostingEnvironment(ctx context.Context, projectID, environmentID string, in HostingEnvironmentUpdate) (*HostingEnvironment, error) {
	var out HostingEnvironment
	if err := c.Patch(ctx, hostingProjectPath(projectID)+"/environments/"+seg(environmentID), in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteHostingEnvironment tears a preview environment down. Production is
// refused: it goes with its project.
func (c *Client) DeleteHostingEnvironment(ctx context.Context, projectID, environmentID string) error {
	return c.Delete(ctx, hostingProjectPath(projectID)+"/environments/"+seg(environmentID))
}

/* ---------------------------------- routes -------------------------------- */

// GetHostingRoutes is an environment's route table, in order. A missing
// environment (or project) is a 404, so the resource holding the table plans
// as gone; an environment with no routes is an empty table.
func (c *Client) GetHostingRoutes(ctx context.Context, projectID, environmentID string) ([]HostingRoute, error) {
	detail, err := c.GetHostingProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	if detail.Environment(environmentID) == nil {
		return nil, notFound(http.MethodGet, hostingProjectPath(projectID), environmentID)
	}
	return detail.RoutesOf(environmentID), nil
}

// ReplaceHostingRoutes writes an environment's whole route table.
func (c *Client) ReplaceHostingRoutes(ctx context.Context, projectID, environmentID string, routes []HostingRouteInput) ([]HostingRoute, error) {
	if routes == nil {
		routes = []HostingRouteInput{}
	}
	var out HostingRoutes
	path := hostingProjectPath(projectID) + "/environments/" + seg(environmentID) + "/routes"
	if err := c.Put(ctx, path, HostingRoutesReplace{Routes: routes}, &out); err != nil {
		return nil, err
	}
	return out.Routes, nil
}

/* -------------------------------- variables ------------------------------- */

// GetHostingVariable reads the project and picks the variable out of it. A
// secret's value is never in the answer.
func (c *Client) GetHostingVariable(ctx context.Context, projectID, variableID string) (*HostingVariable, error) {
	detail, err := c.GetHostingProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	for i := range detail.Variables {
		if detail.Variables[i].ID == variableID {
			return &detail.Variables[i], nil
		}
	}
	return nil, notFound(http.MethodGet, hostingProjectPath(projectID), variableID)
}

// UpsertHostingVariable creates or replaces a variable by its scope and name.
func (c *Client) UpsertHostingVariable(ctx context.Context, projectID string, in HostingVariableUpsert) (*HostingVariable, error) {
	var out HostingVariable
	if err := c.Post(ctx, hostingProjectPath(projectID)+"/variables", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) DeleteHostingVariable(ctx context.Context, projectID, variableID string) error {
	return c.Delete(ctx, hostingProjectPath(projectID)+"/variables/"+seg(variableID))
}

/* --------------------------------- domains -------------------------------- */

// GetHostingDomain reads the project and picks the domain out of it. Domains of
// an environment being torn down are not in the answer.
func (c *Client) GetHostingDomain(ctx context.Context, projectID, domainID string) (*HostingDomain, error) {
	detail, err := c.GetHostingProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	for i := range detail.Domains {
		if detail.Domains[i].ID == domainID {
			return &detail.Domains[i], nil
		}
	}
	return nil, notFound(http.MethodGet, hostingProjectPath(projectID), domainID)
}

func hostingDomainsPath(projectID, environmentID string) string {
	return hostingProjectPath(projectID) + "/environments/" + seg(environmentID) + "/domains"
}

// AddHostingDomain records a custom hostname and asks for its certificate; the
// answer carries the DNS records to add.
func (c *Client) AddHostingDomain(ctx context.Context, projectID, environmentID string, in HostingDomainCreate) (*HostingDomain, error) {
	var out HostingDomain
	if err := c.Post(ctx, hostingDomainsPath(projectID, environmentID), in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// VerifyHostingDomain asks for the hostname's DNS and certificate to be checked
// now rather than at the next scheduled check.
func (c *Client) VerifyHostingDomain(ctx context.Context, projectID, environmentID, domainID string) (*HostingDomain, error) {
	var out HostingDomain
	if err := c.Post(ctx, hostingDomainsPath(projectID, environmentID)+"/"+seg(domainID)+"/verify", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) RemoveHostingDomain(ctx context.Context, projectID, environmentID, domainID string) error {
	return c.Delete(ctx, hostingDomainsPath(projectID, environmentID)+"/"+seg(domainID))
}

/* ----------------------------- pickers ------------------------------------ */

// ListHostingPlacements is everywhere a service can run: our compute and each
// connected account's deploy targets. location (a metro or area id, may be
// empty) measures each region's distance.
func (c *Client) ListHostingPlacements(ctx context.Context, location string) ([]HostingPlacementOption, error) {
	path := hostingRoot + "/placements"
	if location != "" {
		path += "?" + url.Values{"location": {location}}.Encode()
	}
	var out HostingPlacementOptions
	if err := c.Get(ctx, path, &out); err != nil {
		return nil, err
	}
	return out.Placements, nil
}

// GetHostingLocations is the metros, areas and jurisdictions a location can
// name.
func (c *Client) GetHostingLocations(ctx context.Context) (*HostingLocations, error) {
	var out HostingLocations
	if err := c.Get(ctx, hostingRoot+"/locations", &out); err != nil {
		return nil, err
	}
	return &out, nil
}

/* --------------------------------- helpers -------------------------------- */

// Environment is the environment with the given id, or nil.
func (d *HostingProjectDetail) Environment(id string) *HostingEnvironment {
	for i := range d.Environments {
		if d.Environments[i].ID == id {
			return &d.Environments[i]
		}
	}
	return nil
}

// Production is the project's production environment, or nil if the answer
// somehow carries none.
func (d *HostingProjectDetail) Production() *HostingEnvironment {
	for i := range d.Environments {
		if d.Environments[i].Kind == "production" {
			return &d.Environments[i]
		}
	}
	return nil
}

// RoutesOf is an environment's routes in table order (the answer is ordered by
// environment, then order).
func (d *HostingProjectDetail) RoutesOf(environmentID string) []HostingRoute {
	out := []HostingRoute{}
	for _, route := range d.Routes {
		if route.EnvironmentID == environmentID {
			out = append(out, route)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Order < out[j].Order })
	return out
}

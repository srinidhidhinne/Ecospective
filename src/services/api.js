
const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ||
  "http://127.0.0.1:8000";

async function request(path, options = {}) {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    });
  } catch (error) {
    throw new Error(
      "Cannot reach the ECOSPECTIVE API. Make sure FastAPI is running on port 8000."
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    let detail = "The API request failed.";

    if (typeof data.detail === "string") {
      detail = data.detail;
    } else if (Array.isArray(data.detail)) {
      const messages = data.detail
        .map(function (item) {
          if (typeof item === "string") {
            return item;
          }

          return item && item.msg ? item.msg : "";
        })
        .filter(Boolean);

      if (messages.length > 0) {
        detail = messages.join("; ");
      }
    }

    throw new Error(detail);
  }

  return data;
}

export function listProjects() {
  return request("/api/v1/projects");
}

export function createProject(project) {
  return request("/api/v1/projects", {
    method: "POST",
    body: JSON.stringify(project)
  });
}

export function analyzeRoute(
  projectId,
  route,
  slopeThresholdDegrees = 15,
  routeName = "Proposed Route"
) {
  const threshold = encodeURIComponent(
    slopeThresholdDegrees
  );

  return request(
    `/api/v1/projects/${projectId}/route-analysis?slope_threshold_degrees=${threshold}`,
    {
      method: "POST",
      body: JSON.stringify({
        route,
        route_name: routeName
      })
    }
  );
}

export function getSavedRoutes(projectId) {
  return request(`/api/v1/projects/${projectId}/routes`);
}

export function generateRouteRedesign(
  projectId,
  routeId,
  options = {}
) {
  const maxAlternatives =
    options.max_alternatives !== undefined
      ? options.max_alternatives
      : options.maxAlternatives;

  const gridSize =
    options.grid_size_metres !== undefined
      ? options.grid_size_metres
      : options.gridSizeMetres;

  const slopeThreshold =
    options.slope_threshold_degrees !== undefined
      ? options.slope_threshold_degrees
      : options.slopeThresholdDegrees;

  const includeAnalyst =
    options.include_analyst !== undefined
      ? options.include_analyst
      : options.includeAnalyst;

  const payload = {
    include_analyst: Boolean(includeAnalyst)
  };

  if (maxAlternatives !== undefined) {
    payload.max_alternatives = Number(maxAlternatives);
  }

  if (gridSize !== undefined) {
    payload.grid_size_metres = Number(gridSize);
  }

  if (slopeThreshold !== undefined) {
    payload.slope_threshold_degrees = Number(slopeThreshold);
  }

  return request(
    `/api/v1/projects/${encodeURIComponent(
      projectId
    )}/routes/${encodeURIComponent(routeId)}/redesign`,
    {
      method: "POST",
      body: JSON.stringify(payload)
    }
  );
}

export function getEnvironmentalImpact(
  projectId,
  slopeThresholdDegrees = 15
) {
  const threshold = encodeURIComponent(
    slopeThresholdDegrees
  );

  return request(
    `/api/v1/projects/${projectId}/environmental-impact?slope_threshold_degrees=${threshold}`
  );
}

export function getNdviChange(projectId) {
  return request(`/api/v1/projects/${projectId}/ndvi-change`);
}

export function getEnvironmentalAnalyst(
  projectId,
  slopeThresholdDegrees = 15
) {
  const threshold = encodeURIComponent(slopeThresholdDegrees);

  return request(
    `/api/v1/projects/${projectId}/environmental-analyst?slope_threshold_degrees=${threshold}`
  );
}

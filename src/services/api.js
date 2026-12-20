const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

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
    throw new Error("Cannot reach the ECOSPECTIVE API. Make sure FastAPI is running on port 8000.");
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = typeof data.detail === "string" ? data.detail : "The API request failed.";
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

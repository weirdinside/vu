import { SupabaseClient } from "@supabase/supabase-js";

export type ProjectRole = "owner" | "editor" | "viewer";

export interface ProjectAccess {
  project: {
    id: string;
    user_id: string;
    title: string;
    description: string | null;
    share_hash: string | null;
    artwork_key: string | null;
    created_at: string;
    updated_at: string;
  };
  role: ProjectRole;
}

const ROLE_RANK: Record<ProjectRole, number> = {
  owner: 3,
  editor: 2,
  viewer: 1,
};

export function hasRole(actual: ProjectRole, required: ProjectRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export async function checkProjectAccess(
  supabase: SupabaseClient,
  projectId: string,
  userId?: string | null,
  shareHash?: string | null
): Promise<ProjectAccess | null> {
  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .single();

  if (!project) return null;

  if (userId) {
    // Check membership
    const { data: member } = await supabase
      .from("project_members")
      .select("role")
      .eq("project_id", projectId)
      .eq("user_id", userId)
      .single();

    if (member) {
      return { project, role: member.role as ProjectRole };
    }

    // Backward compat: project owner without project_members row
    if (project.user_id === userId) {
      return { project, role: "owner" };
    }

    // Check share hash
    if (shareHash && project.share_hash && project.share_hash === shareHash) {
      return { project, role: "viewer" };
    }

    return null;
  }

  // No user — only share hash grants access
  if (shareHash && project.share_hash && project.share_hash === shareHash) {
    return { project, role: "viewer" };
  }

  return null;
}

export async function checkProjectAccessByHash(
  supabase: SupabaseClient,
  shareHash: string
): Promise<ProjectAccess | null> {
  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("share_hash", shareHash)
    .single();

  if (!project) return null;
  return { project, role: "viewer" };
}

export async function checkFolderInProject(
  supabase: SupabaseClient,
  folderId: string,
  projectId: string
): Promise<boolean> {
  const { data } = await supabase
    .from("folders")
    .select("id")
    .eq("id", folderId)
    .eq("project_id", projectId)
    .single();

  return !!data;
}
